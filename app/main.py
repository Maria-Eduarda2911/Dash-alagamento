from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
import logging
from datetime import datetime, timedelta, timezone
import asyncio
import math
import os
import hashlib
from contextlib import asynccontextmanager
from collections import OrderedDict
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = PROJECT_ROOT / "static"

# Importações da estrutura do S.M.A.R.
from .settings import settings
from .cache_dados import safe_cache, garantir_cache, limpar_cache_dados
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
from .geo_utils import get_bairros_geojson
from .utils import haversine_distance

# Em ambientes serverless (ex.: Vercel) o disco é somente leitura; o log em arquivo é opcional.
log_handlers: list[logging.Handler] = [logging.StreamHandler()]

if not os.getenv("VERCEL"):
    try:
        log_directory = "logs"
        os.makedirs(log_directory, exist_ok=True)
        file_handler = logging.FileHandler(
            os.path.join(log_directory, "app.log"),
            encoding="utf-8",
        )
        log_handlers.append(file_handler)
    except OSError:
        pass

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(name)s - %(message)s",
    handlers=log_handlers,
)

logger = logging.getLogger(__name__)

# Horário de Recife (UTC-3, sem horário de verão).
FUSO_RECIFE = timezone(timedelta(hours=-3))


def agora_recife() -> datetime:
    return datetime.now(FUSO_RECIFE)


# Cada bairro usa sempre as N estações mais próximas (entre as que têm coordenadas válidas).
# Acima de DISTANCIA_CONFIAVEL_KM, a estimativa é sinalizada como distante/menos confiável.
N_ESTACOES = 3
DISTANCIA_CONFIAVEL_KM = 30.0

CAMPOS_CHUVA = ["precipitacao_1h", "precipitacao_3h", "precipitacao_6h", "precipitacao_24h"]
CAMPOS_ATMOS = ["temperatura", "sensacao_termica", "umidade", "vento_velocidade"]

_CACHE_INTERPOLACAO_BAIRROS = OrderedDict()
_CACHE_INTERPOLACAO_MAX = 3


def _serializar_estacoes(estacoes_por_chave) -> tuple:
    """Cria uma representação estável para um conjunto de estações, independente da ordem."""
    if isinstance(estacoes_por_chave, dict):
        itens = list(estacoes_por_chave.values())
    elif isinstance(estacoes_por_chave, (list, tuple)):
        itens = list(estacoes_por_chave)
    else:
        return ()

    registros = []
    for est in itens:
        if est is None:
            continue

        if isinstance(est, dict):
            dados = est.get("dados")
            nome = est.get("nome") or (getattr(dados, "nome", "") if dados is not None else "")
            lat = est.get("lat")
            lon = est.get("lon")
            payload = dados if dados is not None else est
        else:
            dados = getattr(est, "dados", est)
            nome = getattr(est, "nome", getattr(dados, "nome", ""))
            lat = getattr(est, "lat", getattr(dados, "latitude", None))
            lon = getattr(est, "lon", getattr(dados, "longitude", None))
            payload = dados

        try:
            valores = payload.model_dump()
        except AttributeError:
            valores = getattr(payload, "__dict__", {}) if payload is not None else {}

        registros.append(
            (
                str(nome),
                float(lat or 0.0),
                float(lon or 0.0),
                float(valores.get("precipitacao_1h", getattr(payload, "precipitacao_1h", 0.0)) or 0.0),
                float(valores.get("precipitacao_24h", getattr(payload, "precipitacao_24h", 0.0)) or 0.0),
                float(valores.get("temperatura", getattr(payload, "temperatura", 0.0)) or 0.0),
                float(valores.get("umidade", getattr(payload, "umidade", 0.0)) or 0.0),
                float(valores.get("vento_velocidade", getattr(payload, "vento_velocidade", 0.0)) or 0.0),
                float(valores.get("vento_direcao", getattr(payload, "vento_direcao", 0.0)) or 0.0),
            )
        )

    return tuple(sorted(registros))


def gerar_chave_cache_dados(estacoes_chuva, estacoes_atmos) -> str:
    """Gera uma chave estável para o conjunto de estações."""
    payload = (
        _serializar_estacoes(estacoes_chuva),
        _serializar_estacoes(estacoes_atmos),
    )
    return hashlib.sha256(repr(payload).encode("utf-8")).hexdigest()


def obter_dados_por_bairro_cacheado(estacoes_chuva: list, estacoes_atmos: list):
    """Reaproveita a interpolação IDW quando o conjunto de estações não mudou."""
    chave = gerar_chave_cache_dados(estacoes_chuva, estacoes_atmos)
    cache = _CACHE_INTERPOLACAO_BAIRROS.get(chave)
    if cache is not None:
        _CACHE_INTERPOLACAO_BAIRROS.move_to_end(chave)
        return cache

    dados_por_bairro = {}
    for bairro in BAIRROS_BASE:
        resultado = interpolar_bairro(bairro, estacoes_chuva, estacoes_atmos)
        if resultado is not None:
            dados_por_bairro[bairro["id"]] = resultado

    _CACHE_INTERPOLACAO_BAIRROS[chave] = dados_por_bairro
    _CACHE_INTERPOLACAO_BAIRROS.move_to_end(chave)
    while len(_CACHE_INTERPOLACAO_BAIRROS) > _CACHE_INTERPOLACAO_MAX:
        _CACHE_INTERPOLACAO_BAIRROS.popitem(last=False)

    return dados_por_bairro


def calcular_peso(dist: float) -> float:
    """Peso IDW: 1/d². Distância zero recebe peso fixo alto para evitar divisão por zero."""
    return 1 / (dist ** 2) if dist > 0 else 1000


def interpolar_idw(estacoes: list, campo: str):
    """Média ponderada por 1/d². Ignora estações sem o campo (None)."""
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
    if not isinstance(estacoes_por_chave, dict):
        return []
    return [
        {"nome": est.nome, "lat": est.latitude, "lon": est.longitude, "dados": est}
        for est in estacoes_por_chave.values()
        if est.latitude is not None
        and est.longitude is not None
        and "APAC" in est.nome.upper()
    ]


def selecionar_proximas(estacoes: list, lat: float, lon: float) -> list:
    """Seleciona as N estações mais próximas de (lat, lon) por distância de Haversine."""
    com_distancia = [
        {**est, "dist": haversine_distance(lat, lon, est["lat"], est["lon"])}
        for est in estacoes
    ]
    com_distancia.sort(key=lambda e: e["dist"])
    return com_distancia[:N_ESTACOES]


def interpolar_bairro(bairro: dict, estacoes_chuva: list, estacoes_atmos: list):
    """Interpola chuva, janelas de 24 h e atmosfera para um bairro a partir do centroide."""
    centro = bairro.get("centro")
    if not centro:
        return None
    lat, lon = centro[0], centro[1]

    chuva_proximas = selecionar_proximas(estacoes_chuva, lat, lon)
    atmos_proximas = selecionar_proximas(estacoes_atmos, lat, lon)

    chuva_1h = interpolar_idw(chuva_proximas, "precipitacao_1h")
    chuva_24h = interpolar_idw(chuva_proximas, "precipitacao_24h")

    dados_chuva = DadosChuva(
        precipitacao_1h=chuva_1h or 0.0,
        precipitacao_24h=chuva_24h or 0.0,
        estacao_fonte=(
            f"Interpolado ({len(chuva_proximas)} estações)" if chuva_proximas else "Sem estações disponíveis"
        ),
    )

    historico_chuva = [interpolar_idw(chuva_proximas, f"chuva_d{k}") for k in range(N_JANELAS)]

    meteo = {
        "chuva_1h": chuva_1h,
        "chuva_24h": chuva_24h,
        **{campo: interpolar_idw(atmos_proximas, campo) for campo in CAMPOS_ATMOS},
        "vento_direcao": interpolar_direcao_vento(atmos_proximas),
    }

    fontes_chuva = [
        {
            "nome": est["nome"],
            "distancia_km": round(est["dist"], 2),
            "distante": est["dist"] > DISTANCIA_CONFIAVEL_KM,
            **{c: getattr(est["dados"], c, None) for c in CAMPOS_CHUVA},
        }
        for est in chuva_proximas
    ]
    fontes_atmos = [
        {
            "nome": est["nome"],
            "distancia_km": round(est["dist"], 2),
            "distante": est["dist"] > DISTANCIA_CONFIAVEL_KM,
            **{c: getattr(est["dados"], c, None) for c in CAMPOS_ATMOS + ["vento_direcao"]},
        }
        for est in atmos_proximas
    ]

    return {
        "dados": dados_chuva,
        "fontes": fontes_chuva,
        "fontes_atmos": fontes_atmos,
        "meteo": meteo,
        "historico": historico_chuva,
        "sem_chuva": chuva_1h is None and chuva_24h is None,
        "estacao_distante": any(f["distante"] for f in fontes_chuva),
    }


VERSAO_CODIGO = "2026-09-30-cache-v2"


def fontes_saudaveis(resposta: dict) -> bool:
    """Garante TTL cheio apenas quando chuva e maré vieram da APAC nesta coleta."""
    fontes = (resposta.get("metadados") or {}).get("fontes") or {}
    return all(
        (fontes.get(nome) or {}).get("ok") and (fontes.get(nome) or {}).get("origem") == "apac"
        for nome in ("chuva", "mare")
    )


@asynccontextmanager
async def lifespan(app: FastAPI):
    await garantir_cache()
    yield


app = FastAPI(title="Previsão de Alagamentos - Recife", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/")
async def root():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/dados")
@safe_cache(expire=300, namespace="dados_bairros", cachear_se=fontes_saudaveis)
async def get_dados_dinamicos():
    """Retorna os indicadores dinâmicos por bairro com contingência por cache."""
    try:
        logger.info("CACHE MISS: Buscando dados externos em tempo real das APIs oficiais...")

        tasks = [
            fetch_dados_nivel_mar(),
            fetch_pontos_alagamento_waze(),
            fetch_all_dados_chuva_apac(),
            fetch_dados_radares_apac(),
            fetch_dados_atmosfericos_apac(),
        ]

        results = await asyncio.gather(*tasks, return_exceptions=True)
        dados_mar_result, pontos_alagamento_result, todos_dados_chuva, radares_result, todos_dados_atmos = results

        if isinstance(dados_mar_result, Exception):
            logger.error(f"Falha ao buscar dados do nível do mar: {dados_mar_result}")
            raise HTTPException(status_code=503, detail="Serviço de dados do nível do mar indisponível.")

        dados_mar = dados_mar_result if isinstance(dados_mar_result, DadosNivelMar) else DadosNivelMar()

        if isinstance(pontos_alagamento_result, Exception):
            logger.warning(f"Falha ao buscar pontos de alagamento: {pontos_alagamento_result}")
            pontos_alagamento = []
        elif isinstance(pontos_alagamento_result, list):
            pontos_alagamento = [ponto.model_dump() for ponto in pontos_alagamento_result]
        else:
            pontos_alagamento = []

        if isinstance(radares_result, Exception):
            logger.warning(f"Falha ao buscar dados dos radares: {radares_result}")
            radares = []
        elif isinstance(radares_result, list):
            radares = [radar.model_dump() for radar in radares_result]
        else:
            radares = []

        if isinstance(todos_dados_chuva, Exception):
            logger.warning(f"Falha ao buscar dados de chuva: {todos_dados_chuva}")
        if isinstance(todos_dados_atmos, Exception):
            logger.warning(f"Falha ao buscar dados atmosféricos: {todos_dados_atmos}")

        estacoes_chuva = preparar_estacoes(todos_dados_chuva)
        estacoes_atmos = preparar_estacoes(todos_dados_atmos)

        if not estacoes_chuva:
            logger.warning("Nenhum dado de chuva utilizável da APAC. Assumindo precipitação zero.")

        dados_por_bairro = obter_dados_por_bairro_cacheado(estacoes_chuva, estacoes_atmos)

        bairros_sem_chuva = sum(1 for r in dados_por_bairro.values() if r["sem_chuva"])
        bairros_distantes = sum(1 for r in dados_por_bairro.values() if r["estacao_distante"])
        if bairros_sem_chuva:
            logger.warning(f"{bairros_sem_chuva} bairros sem dado de chuva (assumido zero).")
        if bairros_distantes:
            logger.warning(
                f"{bairros_distantes} bairros usam estação a mais de {DISTANCIA_CONFIAVEL_KM:.0f} km."
            )

        valores_24h = {r["meteo"]["chuva_24h"] for r in dados_por_bairro.values() if r["meteo"]["chuva_24h"] is not None}
        if len(dados_por_bairro) > 1 and len(valores_24h) == 1:
            logger.warning(
                f"Todos os bairros receberam a mesma chuva 24h ({next(iter(valores_24h))} mm)."
            )

        bairros_processados = []
        padrao = {
            "dados": DadosChuva(),
            "fontes": [],
            "fontes_atmos": [],
            "meteo": {},
            "historico": [None] * N_JANELAS,
        }
        for bairro_base in BAIRROS_BASE:
            info = dados_por_bairro.get(bairro_base["id"], padrao)
            bairro_com_risco = calcular_risco_bairro(bairro_base, info["dados"], dados_mar)
            bairro_com_risco["rpa"] = bairro_base.get("rpa")
            bairro_com_risco["estacoes_proximas"] = info["fontes"]
            bairro_com_risco["estacoes_atmosfericas"] = info["fontes_atmos"]
            bairro_com_risco["meteo"] = info["meteo"]
            bairro_com_risco["historico_chuva"] = info["historico"]
            bairros_processados.append(bairro_com_risco)

        alto = sum(1 for b in bairros_processados if b["nivel_risco"] == "ALTO")
        moderado = sum(1 for b in bairros_processados if b["nivel_risco"] == "MODERADO")
        baixo = sum(1 for b in bairros_processados if b["nivel_risco"] == "BAIXO")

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

        return {
            "alerta_geral": alerta_geral,
            "cor_alerta": cor_alerta,
            "previsao_gerada_em": agora.isoformat(),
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
                "area_total_km2": round(sum(b["area_km2"] for b in bairros_processados), 2),
            },
            "metadados": {
                "fonte_dados": "APAC (API Oficial), Waze/COP",
                "preset_risco": nome_preset_ativo(),
                "fontes": obter_status_fontes(),
                "ultima_atualizacao": agora.strftime("%d/%m/%Y %H:%M:%S"),
            },
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Erro inesperado na API /api/dados: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Erro interno do servidor: {e}")


@app.get("/api/geo/bairros")
async def get_bairros_geojson_endpoint():
    try:
        return JSONResponse(content=get_bairros_geojson())
    except Exception as e:
        logger.error(f"Erro ao carregar dados geográficos: {e}")
        raise HTTPException(status_code=500, detail=f"Erro ao carregar dados geográficos: {e}")


@app.get("/api/radares")
@safe_cache(expire=300, namespace="dados_radares")
async def get_dados_radares():
    try:
        radares = await fetch_dados_radares_apac()
        return [radar.model_dump() for radar in radares]
    except Exception as e:
        logger.error(f"Erro ao carregar dados dos radares: {e}")
        raise HTTPException(status_code=500, detail=f"Erro ao carregar dados dos radares: {e}")


@app.get("/api/diagnostico")
async def diagnostico_apac():
    return JSONResponse(content=await diagnosticar_apac())


@app.get("/api/diagnostico/interpolacao")
async def diagnostico_interpolacao(limite: int = 6):
    limite = max(1, min(limite, 30))
    resultado_chuva, resultado_atmos = await asyncio.gather(
        fetch_all_dados_chuva_apac(), fetch_dados_atmosfericos_apac(), return_exceptions=True
    )
    estacoes_chuva = preparar_estacoes(resultado_chuva)
    estacoes_atmos = preparar_estacoes(resultado_atmos)

    por_bairro = [
        (bairro, r)
        for bairro in BAIRROS_BASE
        if (r := interpolar_bairro(bairro, estacoes_chuva, estacoes_atmos)) is not None
    ]

    valores_24h = {r["meteo"]["chuva_24h"] for _, r in por_bairro if r["meteo"]["chuva_24h"] is not None}
    valores_1h = {r["meteo"]["chuva_1h"] for _, r in por_bairro if r["meteo"]["chuva_1h"] is not None}
    mais_proximas = {r["fontes"][0]["nome"] for _, r in por_bairro if r["fontes"]}

    passo = max(1, len(por_bairro) // limite)
    amostra = [
        {
            "bairro": b.get("nome"),
            "centro": b.get("centro"),
            "estacoes_chuva": [
                {"nome": f["nome"], "km": f["distancia_km"], "24h": f["precipitacao_24h"]}
                for f in r["fontes"]
            ],
            "chuva_1h": r["meteo"]["chuva_1h"],
            "chuva_24h": r["meteo"]["chuva_24h"],
            "temperatura": r["meteo"]["temperatura"],
        }
        for b, r in por_bairro[::passo][:limite]
    ]

    centros = {tuple(b["centro"]) for b in BAIRROS_BASE if b.get("centro")}
    return {
        "versao_codigo": VERSAO_CODIGO,
        "cache_ativo": await garantir_cache(),
        "bairros_total": len(BAIRROS_BASE),
        "centros_distintos": len(centros),
        "estacoes_chuva_utilizaveis": len(estacoes_chuva),
        "estacoes_atmosfera_utilizaveis": len(estacoes_atmos),
        "distancia_confiavel_km": DISTANCIA_CONFIAVEL_KM,
        "bairros_com_estacao_distante": sum(1 for _, r in por_bairro if r["estacao_distante"]),
        "estacoes_por_bairro": N_ESTACOES,
        "bairros_avaliados": len(por_bairro),
        "valores_distintos_chuva_1h": len(valores_1h),
        "valores_distintos_chuva_24h": len(valores_24h),
        "estacoes_mais_proximas_distintas": len(mais_proximas),
        "fontes": obter_status_fontes(),
        "amostra": amostra,
        "estacoes_chuva": [
            {"nome": e["nome"], "lat": e["lat"], "lon": e["lon"], "24h": e["dados"].precipitacao_24h}
            for e in estacoes_chuva[:80]
        ],
    }


@app.get("/health")
async def health_check():
    return {"status": "online", "timestamp": agora_recife().isoformat()}


@app.post("/api/clear-cache")
async def clear_dados_cache():
    logger.info("Solicitação para invalidar o cache 'dados_bairros'.")
    await limpar_cache_dados()
    return {"status": "success", "message": "Cache para /api/dados foi invalidado."}


@app.get("/api/config/risk", response_model=RiskConfig, tags=["Configuração"])
async def get_risk_config():
    return current_risk_config


@app.put("/api/config/risk", response_model=RiskConfig, tags=["Configuração"])
async def update_risk_config(new_config: RiskConfig):
    logger.info("Solicitação para atualizar a configuração de risco.")
    for field, value in new_config.model_dump().items():
        setattr(current_risk_config, field, value)
    marcar_preset_personalizado()
    await limpar_cache_dados()
    return current_risk_config


@app.get("/api/config/presets", tags=["Configuração"])
async def listar_presets():
    """Lista os presets de risco disponíveis e o preset ativo."""
    return {"ativo": nome_preset_ativo(), "disponiveis": PRESETS}


@app.post("/api/config/risk/preset/{nome}", response_model=RiskConfig, tags=["Configuração"])
async def ativar_preset(nome: str):
    """Ativa um preset de risco registrado em PRESETS e invalida o cache."""
    try:
        aplicar_preset(nome)
    except KeyError:
        raise HTTPException(
            status_code=404,
            detail=f"Preset '{nome}' não existe. Use: {', '.join(PRESETS)}.",
        )
    await limpar_cache_dados()
    logger.info(f"Preset de risco '{nome}' ativado e cache invalidado.")
    return current_risk_config
