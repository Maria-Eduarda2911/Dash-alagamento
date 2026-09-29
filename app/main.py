from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
import logging
from datetime import datetime
import asyncio
import functools
import math
import os
from contextlib import asynccontextmanager
import sys

import redis.asyncio as redis
from fastapi_cache import FastAPICache
from fastapi_cache.backends.redis import RedisBackend
from fastapi_cache.decorator import cache

# Importações limpas e absolutas
from app.settings import settings
from app.core import BAIRROS_BASE
from app.services import (
    fetch_all_dados_chuva_apac,
    fetch_dados_atmosfericos_apac,
    fetch_dados_nivel_mar,
    fetch_pontos_alagamento_waze,
    fetch_dados_radares_apac,
    DadosChuva,
    DadosNivelMar,
    DadosRadar,
    PontoAlagamento,
)
from app.logic import calcular_risco_bairro, RiskConfig, current_risk_config
from app.geo_utils import get_bairros_geojson, load_bairros_data
from app.utils import haversine_distance

# Configuração de logging 100% segura para o Vercel (apenas StreamHandler na consola)
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(name)s - %(message)s",
    stream=sys.stdout
)
logger = logging.getLogger(__name__)

# Quantas estações entram na interpolação de cada bairro e a que distância máxima (km).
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


def safe_cache(expire: int, namespace: str):
    def decorator(func):
        @functools.wraps(func)
        async def wrapper(*args, **kwargs):
            if FastAPICache._backend:
                cached_func = cache(expire=expire, namespace=namespace)(func)
                return await cached_func(*args, **kwargs)

            logger.warning("Cache desativado. Executando função sem cache.")
            return await func(*args, **kwargs)
        return wrapper
    return decorator


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        logger.info("🚀 Tentando conectar ao Redis...")
        redis_client = redis.from_url(settings.REDIS_URL, encoding="utf-8", decode_responses=True)
        await redis_client.ping()
        FastAPICache.init(RedisBackend(redis_client), prefix="fastapi-cache")
        logger.info("✅ Cache Redis inicializado com sucesso.")
    except Exception as e:
        logger.warning(f"⚠️ Não foi possível conectar ao Redis: {e}. O cache estará desativado.")
    yield
    if FastAPICache._backend:
        logger.info("🔌 Fechando conexão com o Redis...")
        await FastAPICache.clear()


app = FastAPI(title="Previsão de Alagamentos - Recife", lifespan=lifespan)

# Servir arquivos estáticos
app.mount("/static", StaticFiles(directory="static"), name="static")

@app.get("/")
async def root():
    return FileResponse("static/index.html")


@app.get("/api/dados")
@safe_cache(expire=300, namespace="dados_bairros")
async def get_dados_dinamicos():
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

        pontos_alagamento = [ponto.model_dump() for ponto in pontos_alagamento_result] if isinstance(pontos_alagamento_result, list) else []
        radares = [radar.model_dump() for radar in radares_result] if isinstance(radares_result, list) else []

        estacoes_chuva = preparar_estacoes(todos_dados_chuva if not isinstance(todos_dados_chuva, Exception) else {})
        estacoes_atmos = preparar_estacoes(todos_dados_atmos if not isinstance(todos_dados_atmos, Exception) else {})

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
                estacao_fonte=f"Interpolado ({len(chuva_proximas)} estações)" if chuva_proximas else "Sem estações no raio",
            )

            meteo = {
                "chuva_1h": chuva_1h,
                "chuva_24h": chuva_24h,
                **{campo: interpolar_idw(atmos_proximas, campo) for campo in CAMPOS_ATMOS},
                "vento_direcao": interpolar_direcao_vento(atmos_proximas),
            }

            fontes_chuva = [{"nome": est["nome"], "distancia_km": round(est["dist"], 2), **{c: getattr(est["dados"], c, None) for c in CAMPOS_CHUVA}} for est in chuva_proximas]
            fontes_atmos = [{"nome": est["nome"], "distancia_km": round(est["dist"], 2), **{c: getattr(est["dados"], c, None) for c in CAMPOS_ATMOS + ["vento_direcao"]}} for est in atmos_proximas]

            dados_por_bairro[bairro["id"]] = {
                "dados": dados_chuva,
                "fontes": fontes_chuva,
                "fontes_atmos": fontes_atmos,
                "meteo": meteo,
            }

        bairros_processados = []
        padrao = {"dados": DadosChuva(), "fontes": [], "fontes_atmos": [], "meteo": {}}
        for bairro_base in BAIRROS_BASE:
            info = dados_por_bairro.get(bairro_base["id"], padrao)
            bairro_com_risco = calcular_risco_bairro(bairro_base, info["dados"], dados_mar)
            bairro_com_risco["rpa"] = bairro_base.get("rpa")
            bairro_com_risco["estacoes_proximas"] = info["fontes"]
            bairro_com_risco["estacoes_atmosfericas"] = info["fontes_atmos"]
            bairro_com_risco["meteo"] = info["meteo"]
            bairros_processados.append(bairro_com_risco)

        alto = len([b for b in bairros_processados if b["nivel_risco"] == "ALTO"])
        moderado = len([b for b in bairros_processados if b["nivel_risco"] == "MODERADO"])
        baixo = len([b for b in bairros_processados if b["nivel_risco"] == "BAIXO"])

        if alto > 0:
            alerta_geral, cor_alerta = "ALERTA LARANJA - RISCO ALTO", "#FF4444"
        elif moderado > 0:
            alerta_geral, cor_alerta = "ALERTA AMARELO - RISCO MODERADO", "#FFA500"
        else:
            alerta_geral, cor_alerta = "SITUAÇÃO NORMAL - BAIXO RISCO", "#4CAF50"

        response = {
            "alerta_geral": alerta_geral,
            "cor_alerta": cor_alerta,
            "previsao_gerada_em": datetime.now().isoformat(),
            "bairros": bairros_processados,
            "radares": radares,
            "tendencia_mar_proximas_horas": dados_mar.proximas_horas,
            "pontos_alagamento": pontos_alagamento,
            "estatisticas": {
                "total_bairros": len(bairros_processados),
                "alto_risco": alto,
                "moderado_risco": moderado,
                "baixo_risco": baixo,
                "area_total_km2": round(sum(b["area_km2"] for b in bairros_processados), 2)
            },
            "metadados": {
                "fonte_dados": "APAC (API Oficial), Waze/COP",
                "ultima_atualizacao": datetime.now().strftime("%d/%m/%Y %H:%M:%S")
            }
        }
        return JSONResponse(content=response)

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erro inesperado na API /api/dados: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Erro interno do servidor: {e}")


@app.get("/api/geo/bairros")
async def get_bairros_geojson_endpoint():
    try:
        return JSONResponse(content=get_bairros_geojson())
    except Exception as e:
        logger.error(f"❌ Erro ao carregar dados geográficos: {e}")
        raise HTTPException(status_code=500, detail=f"Erro ao carregar dados geográficos: {e}")


@app.get("/api/radares")
@safe_cache(expire=300, namespace="dados_radares")
async def get_dados_radares():
    try:
        radares = await fetch_dados_radares_apac()
        return JSONResponse(content=[r.model_dump() for r in radares])
    except Exception as e:
        logger.error(f"❌ Erro ao carregar dados dos radares: {e}")
        raise HTTPException(status_code=500, detail=f"Erro ao carregar dados dos radares: {e}")


@app.get("/health")
async def health_check():
    return {"status": "online", "timestamp": datetime.now().isoformat()}


@app.post("/api/clear-cache")
async def clear_dados_cache():
    await FastAPICache.clear(namespace="dados_bairros")
    return {"status": "success", "message": "Cache para /api/dados foi invalidado."}


@app.get("/api/config/risk", response_model=RiskConfig, tags=["Configuração"])
async def get_risk_config():
    return current_risk_config


@app.put("/api/config/risk", response_model=RiskConfig, tags=["Configuração"])
async def update_risk_config(new_config: RiskConfig):
    for field, value in new_config.model_dump().items():
        setattr(current_risk_config, field, value)
    await FastAPICache.clear(namespace="dados_bairros")
    return current_risk_config