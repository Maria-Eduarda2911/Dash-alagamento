from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
import logging
from datetime import datetime, timedelta, timezone
import asyncio
import functools
import math
import os
import time
import sys
from contextlib import asynccontextmanager

import redis.asyncio as redis
from fastapi_cache import FastAPICache
from fastapi_cache.backends.redis import RedisBackend
from fastapi_cache.decorator import cache

# Importações da nova estrutura
from .settings import settings
from .core import BAIRROS_BASE
from .services import (
    fetch_all_dados_chuva_apac,
    fetch_dados_atmosfericos_apac,
    fetch_dados_nivel_mar,
    fetch_pontos_alagamento_waze,
    fetch_dados_radares_apac,
    obter_status_fontes,
    diagnosticar_apac,
    DadosChuva,
    DadosNivelMar,
    DadosRadar,
    PontoAlagamento,
)
from .historico import resumir_janelas, N_JANELAS
from .logic import (
    calcular_risco_bairro,
    RiskConfig,
    current_risk_config,
    PRESETS,
    aplicar_preset,
    marcar_preset_personalizado,
    nome_preset_ativo,
)
from .geo_utils import get_bairros_geojson, load_bairros_data
from .utils import haversine_distance

# Configurar logging
# Em ambientes serverless (ex.: Vercel) o disco é somente leitura, então o log em arquivo é opcional:
# se não der para criar a pasta/arquivo, usa só o console.
# Configuração de logging 100% segura para Vercel (apenas consola)
log_handlers = [logging.StreamHandler(sys.stdout)]

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(name)s - %(message)s",
    handlers=log_handlers
)
logger = logging.getLogger(__name__)

# Horário de Recife (UTC-3, sem horário de verão). Servidores como a Vercel rodam em UTC,
# então datetime.now() puro sairia 3 horas adiantado.
FUSO_RECIFE = timezone(timedelta(hours=-3))


def agora_recife() -> datetime:
    return datetime.now(FUSO_RECIFE)

# Quantas estações entram na interpolação de cada bairro e a que distância máxima (km).
# Estações além do raio são ignoradas: melhor "sem dados" do que dado de uma estação a 60 km.
N_ESTACOES = 3
RAIO_MAX_KM = 30.0

CAMPOS_CHUVA = ["precipitacao_1h", "precipitacao_3h", "precipitacao_6h", "precipitacao_24h"]
CAMPOS_ATMOS = ["temperatura", "sensacao_termica", "umidade", "vento_velocidade"]


def calcular_peso(dist: float) -> float:
    """Peso IDW: 1/d². Distância zero recebe um peso alto fixo."""
    return 1 / (dist ** 2) if dist > 0 else 1000


def interpolar_idw(estacoes: list, campo: str):
    """Média ponderada por 1/d². Ignora estações sem o campo (None). Retorna None se nenhuma tiver."""
    total_peso, acumulado = 0.0, 0.0
    for est in estacoes:
        valor = getattr(est["dados"], campo, None)
        if valor is None:
            continue
        peso = calcular_peso(est["dist"])
        total_peso += peso
        acumulado += valor * peso
    return round(acumulado / total_peso, 2) if total_peso > 0 else None


def interpolar_direcao_vento(estacoes: list):
    """Direção é circular (359° e 1° são vizinhos), então usa média vetorial."""
    x = y = total_peso = 0.0
    for est in estacoes:
        graus = getattr(est["dados"], "vento_direcao", None)
        if graus is None:
            continue
        peso = calcular_peso(est["dist"])
        x += math.cos(math.radians(graus)) * peso
        y += math.sin(math.radians(graus)) * peso
        total_peso += peso
    if total_peso == 0:
        return None
    return round(math.degrees(math.atan2(y, x)) % 360, 1)


def preparar_estacoes(estacoes_por_chave) -> list:
    """Converte o dict de estações dos services em uma lista pronta para calcular distâncias."""
    if not isinstance(estacoes_por_chave, dict):
        return []
    return [
        {"nome": est.nome, "lat": est.latitude, "lon": est.longitude, "dados": est}
        for est in estacoes_por_chave.values()
        if est.latitude is not None and est.longitude is not None
    ]


def selecionar_proximas(estacoes: list, lat: float, lon: float) -> list:
    """As N estações mais próximas dentro do raio máximo, cada uma com sua distância (km)."""
    com_distancia = [
        {**est, "dist": haversine_distance(lat, lon, est["lat"], est["lon"])}
        for est in estacoes
    ]
    com_distancia.sort(key=lambda e: e["dist"])
    return [e for e in com_distancia if e["dist"] <= RAIO_MAX_KM][:N_ESTACOES]


# --- Cache Redis (Upstash) ---------------------------------------------------------------
# Em ambientes serverless (Vercel) o evento "lifespan" nem sempre roda, então o cache também é
# inicializado sob demanda, na primeira requisição. Se falhar, tenta de novo depois de 60 s.
_cache_ultima_tentativa = 0.0


async def garantir_cache() -> bool:
    """Inicializa o cache Redis se ainda não estiver ativo. Retorna True se o cache está disponível."""
    global _cache_ultima_tentativa
    if FastAPICache._backend:
        return True
    if not getattr(settings, "REDIS_URL", None):
        return False
    agora = time.monotonic()
    if _cache_ultima_tentativa and agora - _cache_ultima_tentativa < 60:
        return False
    _cache_ultima_tentativa = agora
    try:
        logger.info("🚀 Tentando conectar ao Redis...")
        redis_client = redis.from_url(settings.REDIS_URL, encoding="utf-8", decode_responses=True)
        await redis_client.ping()
        FastAPICache.init(RedisBackend(redis_client), prefix="fastapi-cache")
        logger.info("✅ Cache Redis inicializado com sucesso.")
        return True
    except Exception as e:
        logger.warning(f"⚠️ Não foi possível conectar ao Redis: {type(e).__name__}: {e}. O cache estará desativado.")
        return False


async def limpar_cache_dados() -> None:
    """Invalida o cache de /api/dados (não faz nada se o cache não estiver disponível)."""
    if await garantir_cache():
        await FastAPICache.clear(namespace="dados_bairros")


def safe_cache(expire: int, namespace: str):
    """
    Decorador de cache que só é aplicado se o backend do cache estiver inicializado.
    A verificação é feita em tempo de execução da requisição.
    """
    def decorator(func):
        @functools.wraps(func)
        async def wrapper(*args, **kwargs):
            if await garantir_cache():
                cached_func = cache(expire=expire, namespace=namespace)(func)
                return await cached_func(*args, **kwargs)

            logger.warning("Cache desativado. Executando função sem cache.")
            return await func(*args, **kwargs)
        return wrapper
    return decorator


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Lógica de inicialização (startup)
    await garantir_cache()
    yield
    # Lógica de finalização (shutdown)
    # Na Vercel várias instâncias compartilham o mesmo Redis: limpar tudo no shutdown apagaria o cache das outras.
    if FastAPICache._backend and not os.getenv("VERCEL"):
        logger.info("🔌 Fechando conexão com o Redis...")
        await FastAPICache.clear()


app = FastAPI(title="Previsão de Alagamentos - Recife", lifespan=lifespan)

# Servir arquivos estáticos
app.mount("/static", StaticFiles(directory="static"), name="static")


@app.get("/")
async def root():
    """Serve a página principal"""
    return FileResponse("static/index.html")


@app.get("/api/dados")
@safe_cache(expire=300, namespace="dados_bairros")  # Cache de 5 minutos com namespace
async def get_dados_dinamicos():
    """API que retorna dados dinâmicos dos bairros, consumindo serviços externos."""
    try:
        # 1. Buscar dados externos em paralelo para otimizar o tempo
        logger.info("CACHE MISS: Buscando dados externos em tempo real das APIs oficiais...")

        tasks = [
            fetch_dados_nivel_mar(),
            fetch_pontos_alagamento_waze(),
            fetch_all_dados_chuva_apac(),
            fetch_dados_radares_apac(),
            fetch_dados_atmosfericos_apac(),
        ]

        results = await asyncio.gather(*tasks, return_exceptions=True)

        # Processar resultados e tratar possíveis erros
        dados_mar_result, pontos_alagamento_result, todos_dados_chuva, radares_result, todos_dados_atmos = results

        # Verificar se houve erro ao buscar dados do nível do mar
        if isinstance(dados_mar_result, Exception):
            logger.error(f"Falha ao buscar dados do nível do mar: {dados_mar_result}")
            raise HTTPException(status_code=503, detail="Serviço de dados do nível do mar indisponível.")

        if isinstance(dados_mar_result, DadosNivelMar):
            dados_mar = dados_mar_result
        else:
            dados_mar = DadosNivelMar()

        # Processar dados de pontos de alagamento
        if isinstance(pontos_alagamento_result, Exception):
            logger.warning(f"Falha ao buscar pontos de alagamento: {pontos_alagamento_result}")
            pontos_alagamento = []
        elif isinstance(pontos_alagamento_result, list):
            pontos_alagamento = [ponto.model_dump() for ponto in pontos_alagamento_result]
        else:
            pontos_alagamento = []

        # Processar dados dos radares
        if isinstance(radares_result, Exception):
            logger.warning(f"Falha ao buscar dados dos radares: {radares_result}")
            radares = []
        elif isinstance(radares_result, list):
            radares = [radar.model_dump() for radar in radares_result]
        else:
            radares = []

        # Falhas nas fontes de chuva/atmosfera não derrubam a API: viram listas vazias
        if isinstance(todos_dados_chuva, Exception):
            logger.warning(f"Falha ao buscar dados de chuva: {todos_dados_chuva}")
        if isinstance(todos_dados_atmos, Exception):
            logger.warning(f"Falha ao buscar dados atmosféricos: {todos_dados_atmos}")

        estacoes_chuva = preparar_estacoes(todos_dados_chuva)
        estacoes_atmos = preparar_estacoes(todos_dados_atmos)

        if not estacoes_chuva:
            logger.warning("Nenhum dado de chuva utilizável da APAC. Assumindo precipitação zero.")

        # Interpolar chuva e atmosfera para cada bairro (cada uma com suas próprias estações)
        dados_por_bairro = {}
        bairros_sem_chuva = 0

        for bairro in BAIRROS_BASE:
            centro = bairro.get("centro")
            if not centro:
                continue

            chuva_proximas = selecionar_proximas(estacoes_chuva, centro[0], centro[1])
            atmos_proximas = selecionar_proximas(estacoes_atmos, centro[0], centro[1])

            chuva_1h = interpolar_idw(chuva_proximas, "precipitacao_1h")
            chuva_24h = interpolar_idw(chuva_proximas, "precipitacao_24h")
            if chuva_1h is None and chuva_24h is None:
                bairros_sem_chuva += 1

            dados_chuva = DadosChuva(
                precipitacao_1h=chuva_1h or 0.0,
                precipitacao_24h=chuva_24h or 0.0,
                estacao_fonte=(
                    f"Interpolado ({len(chuva_proximas)} estações)" if chuva_proximas else "Sem estações no raio"
                ),
            )

            # Chuva de cada janela de 24 h (0 = últimas 24 h, 1 = 24 a 48 h atrás, ...)
            historico_chuva = [interpolar_idw(chuva_proximas, f"chuva_d{k}") for k in range(N_JANELAS)]

            meteo = {
                "chuva_1h": chuva_1h,
                "chuva_24h": chuva_24h,
                **{campo: interpolar_idw(atmos_proximas, campo) for campo in CAMPOS_ATMOS},
                "vento_direcao": interpolar_direcao_vento(atmos_proximas),
            }

            # Valores reais de cada estação usada, para mostrar no modal
            fontes_chuva = [
                {
                    "nome": est["nome"],
                    "distancia_km": round(est["dist"], 2),
                    **{c: getattr(est["dados"], c, None) for c in CAMPOS_CHUVA},
                }
                for est in chuva_proximas
            ]
            fontes_atmos = [
                {
                    "nome": est["nome"],
                    "distancia_km": round(est["dist"], 2),
                    **{c: getattr(est["dados"], c, None) for c in CAMPOS_ATMOS + ["vento_direcao"]},
                }
                for est in atmos_proximas
            ]

            dados_por_bairro[bairro["id"]] = {
                "dados": dados_chuva,
                "fontes": fontes_chuva,
                "fontes_atmos": fontes_atmos,
                "meteo": meteo,
                "historico": historico_chuva,
            }

        if bairros_sem_chuva:
            logger.warning(
                f"⚠️ {bairros_sem_chuva} bairros sem nenhuma estação pluviométrica em {RAIO_MAX_KM:.0f} km "
                f"(chuva assumida como zero para eles)."
            )

        # 2. Processar e calcular o risco para cada bairro
        bairros_processados = []
        padrao = {"dados": DadosChuva(), "fontes": [], "fontes_atmos": [], "meteo": {}, "historico": [None] * N_JANELAS}
        for bairro_base in BAIRROS_BASE:
            info = dados_por_bairro.get(bairro_base["id"], padrao)

            bairro_com_risco = calcular_risco_bairro(bairro_base, info["dados"], dados_mar)
            bairro_com_risco["rpa"] = bairro_base.get("rpa")
            bairro_com_risco["estacoes_proximas"] = info["fontes"]
            bairro_com_risco["estacoes_atmosfericas"] = info["fontes_atmos"]
            bairro_com_risco["meteo"] = info["meteo"]
            bairro_com_risco["historico_chuva"] = info["historico"]
            bairros_processados.append(bairro_com_risco)

        # 3. Montar a resposta final
        alto = len([b for b in bairros_processados if b["nivel_risco"] == "ALTO"])
        moderado = len([b for b in bairros_processados if b["nivel_risco"] == "MODERADO"])
        baixo = len([b for b in bairros_processados if b["nivel_risco"] == "BAIXO"])

        if alto > 0:
            alerta_geral = "ALERTA LARANJA - RISCO ALTO"
            cor_alerta = "#FF4444"
        elif moderado > 0:
            alerta_geral = "ALERTA AMARELO - RISCO MODERADO"
            cor_alerta = "#FFA500"
        else:
            alerta_geral = "SITUAÇÃO NORMAL - BAIXO RISCO"
            cor_alerta = "#4CAF50"

        agora = agora_recife()
        historico = {
            "janelas": resumir_janelas(
                bairros_processados,
                current_risk_config.chuva_24h_moderado,
                current_risk_config.chuva_24h_alto,
                agora,
            ),
            "limiar_moderado_24h": current_risk_config.chuva_24h_moderado,
            "limiar_alto_24h": current_risk_config.chuva_24h_alto,
            "observacao": "Janelas móveis de 24 h (não são dias de calendário), até 120 h de histórico.",
        }

        response = {
            "alerta_geral": alerta_geral,
            "cor_alerta": cor_alerta,
            "previsao_gerada_em": agora_recife().isoformat(),
            "bairros": bairros_processados,
            "radares": radares,
            "tendencia_mar_proximas_horas": dados_mar.proximas_horas,
            "pontos_alagamento": pontos_alagamento,
            "historico": historico,
            "estatisticas": {
                "total_bairros": len(bairros_processados),
                "alto_risco": alto,
                "moderado_risco": moderado,
                "baixo_risco": baixo,
                "area_total_km2": round(sum(b["area_km2"] for b in bairros_processados), 2)
            },
            "metadados": {
                "fonte_dados": "APAC (API Oficial), Waze/COP",
                "preset_risco": nome_preset_ativo(),
                "fontes": obter_status_fontes(),
                "ultima_atualizacao": agora_recife().strftime("%d/%m/%Y %H:%M:%S")
            }
        }
        logger.info(f"✅ Dados dinâmicos enviados. Risco: {alto} Alto, {moderado} Moderado, {baixo} Baixo.")
        return JSONResponse(content=response)

    except HTTPException:
        # Preserva o status original (ex.: 503) em vez de convertê-lo em 500
        raise
    except Exception as e:
        logger.error(f"❌ Erro inesperado na API /api/dados: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Erro interno do servidor: {e}")


@app.get("/api/geo/bairros")
async def get_bairros_geojson_endpoint():
    """
    Retorna os dados geográficos dos bairros no formato GeoJSON.
    """
    try:
        geojson_data = get_bairros_geojson()
        return JSONResponse(content=geojson_data)
    except Exception as e:
        logger.error(f"❌ Erro ao carregar dados geográficos: {e}")
        raise HTTPException(status_code=500, detail=f"Erro ao carregar dados geográficos: {e}")


@app.get("/api/radares")
@safe_cache(expire=300, namespace="dados_radares")
async def get_dados_radares():
    """
    Retorna os dados dos radares da APAC.
    """
    try:
        radares = await fetch_dados_radares_apac()
        radares_data = [radar.model_dump() for radar in radares]
        return JSONResponse(content=radares_data)
    except Exception as e:
        logger.error(f"❌ Erro ao carregar dados dos radares: {e}")
        raise HTTPException(status_code=500, detail=f"Erro ao carregar dados dos radares: {e}")


@app.get("/api/diagnostico")
async def diagnostico_apac():
    """
    Testa, a partir deste servidor, se a APAC está acessível (status HTTP, tempo ou tipo de erro).
    Útil para saber se o problema é a rede/região do servidor e não o código.
    """
    return JSONResponse(content=await diagnosticar_apac())


@app.get("/health")
async def health_check():
    """Health check simples"""
    return {"status": "online", "timestamp": agora_recife().isoformat()}


@app.post("/api/clear-cache")
async def clear_dados_cache():
    """
    Invalida manualmente o cache do endpoint /api/dados.
    Permite forçar a busca de novos dados das APIs externas.
    """
    logger.info("🚨 Recebida solicitação para invalidar o cache 'dados_bairros'.")
    await limpar_cache_dados()
    logger.info("✅ Cache 'dados_bairros' invalidado com sucesso.")
    return {"status": "success", "message": "Cache para /api/dados foi invalidado."}


@app.get("/api/config/risk", response_model=RiskConfig, tags=["Configuração"])
async def get_risk_config():
    """
    Retorna a configuração de cálculo de risco atualmente em uso.
    """
    return current_risk_config


@app.put("/api/config/risk", response_model=RiskConfig, tags=["Configuração"])
async def update_risk_config(new_config: RiskConfig):
    """
    Atualiza a configuração de cálculo de risco em tempo real.
    Os novos parâmetros serão usados na próxima vez que os dados forem processados.
    """
    logger.info("🚨 Recebida solicitação para atualizar a configuração de risco.")

    for field, value in new_config.model_dump().items():
        setattr(current_risk_config, field, value)
    marcar_preset_personalizado()

    await limpar_cache_dados()

    logger.info("✅ Configuração de risco atualizada e cache invalidado.")
    return current_risk_config


@app.get("/api/config/presets", tags=["Configuração"])
async def listar_presets():
    """Lista os presets de risco disponíveis ('tcc' e 'calibrado') e qual está ativo."""
    return {"ativo": nome_preset_ativo(), "disponiveis": PRESETS}


@app.post("/api/config/risk/preset/{nome}", response_model=RiskConfig, tags=["Configuração"])
async def ativar_preset(nome: str):
    """Ativa um preset de risco ('tcc' ou 'calibrado') e invalida o cache."""
    try:
        aplicar_preset(nome)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Preset '{nome}' não existe. Use: {', '.join(PRESETS)}.")

    await limpar_cache_dados()
    logger.info(f"✅ Preset de risco '{nome}' ativado e cache invalidado.")
    return current_risk_config