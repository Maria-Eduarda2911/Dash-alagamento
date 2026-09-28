from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
import logging
from datetime import datetime
import asyncio
import functools
import os
from contextlib import asynccontextmanager

import redis.asyncio as redis
from fastapi_cache import FastAPICache
from fastapi_cache.backends.redis import RedisBackend 
from fastapi_cache.decorator import cache

# Importações da nova estrutura
from .settings import settings
from .core import BAIRROS_BASE
from .services import fetch_all_dados_chuva_apac, fetch_dados_nivel_mar, fetch_pontos_alagamento_waze, DadosChuva, DadosNivelMar, fetch_dados_radares_apac, DadosRadar, PontoAlagamento
from .logic import calcular_risco_bairro, RiskConfig, current_risk_config
from .geo_utils import get_bairros_geojson, load_bairros_data
from .utils import haversine_distance

# Configurar logging
log_directory = "logs"
if not os.path.exists(log_directory):
    os.makedirs(log_directory)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(name)s - %(message)s",
    handlers=[
        logging.FileHandler(f"{log_directory}/app.log"),
        logging.StreamHandler()
    ])
logger = logging.getLogger(__name__)

def safe_cache(expire: int, namespace: str):
    """
    Decorador de cache que só é aplicado se o backend do cache estiver inicializado.
    A verificação é feita em tempo de execução da requisição.
    """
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
    # Lógica de inicialização (startup)
    try:
        logger.info("🚀 Tentando conectar ao Redis...")
        redis_client = redis.from_url(settings.REDIS_URL, encoding="utf-8", decode_responses=True)
        await redis_client.ping()
        FastAPICache.init(RedisBackend(redis_client), prefix="fastapi-cache")
        logger.info("✅ Cache Redis inicializado com sucesso.")
    except Exception as e:
        logger.warning(f"⚠️ Não foi possível conectar ao Redis: {e}. O cache estará desativado.")
    yield
    # Lógica de finalização (shutdown)
    if FastAPICache._backend:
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
@safe_cache(expire=300, namespace="dados_bairros") # Cache de 5 minutos com namespace
async def get_dados_dinamicos():
    """API que retorna dados dinâmicos dos bairros, consumindo serviços externos."""
    try:
        # 1. Buscar dados externos em paralelo para otimizar o tempo
        logger.info("CACHE MISS: Buscando dados externos em tempo real das APIs oficiais...")
        
        tasks = [
            fetch_dados_nivel_mar(), 
            fetch_pontos_alagamento_waze(), 
            fetch_all_dados_chuva_apac(),
            fetch_dados_radares_apac() 
        ]
        
        results = await asyncio.gather(*tasks, return_exceptions=True)

        # Processar resultados e tratar possíveis erros
        dados_mar_result, pontos_alagamento_result, todos_dados_chuva, radares_result = results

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

        # Processar dados de chuva para cada bairro
        dados_chuva_por_bairro = {}
        
        if isinstance(todos_dados_chuva, dict) and todos_dados_chuva:
            estacoes_com_coords = [
                {
                    "nome": nome.title(), "lat": dados.latitude, "lon": dados.longitude, "dados": dados
                } 
                for nome, dados in todos_dados_chuva.items() 
                if dados.latitude is not None and dados.longitude is not None
            ]
            
            for bairro in BAIRROS_BASE:
                if estacoes_com_coords and bairro.get("centro"):
                    estacoes_ordenadas = sorted(
                        estacoes_com_coords,
                        key=lambda est: haversine_distance(bairro["centro"][0], bairro["centro"][1], est["lat"], est["lon"])
                    )

                    n_estacoes_proximas = estacoes_ordenadas[:3]

                    total_peso = 0
                    chuva_1h_ponderada = 0
                    chuva_24h_ponderada = 0
                    
                    for estacao in n_estacoes_proximas:
                        dist = haversine_distance(bairro["centro"][0], bairro["centro"][1], estacao["lat"], estacao["lon"])
                        peso = 1 / (dist ** 2) if dist > 0 else 1000

                        total_peso += peso
                        chuva_1h_ponderada += estacao["dados"].precipitacao_1h * peso
                        chuva_24h_ponderada += estacao["dados"].precipitacao_24h * peso
                    
                    if total_peso > 0:
                        chuva_1h_final = chuva_1h_ponderada / total_peso
                        chuva_24h_final = chuva_24h_ponderada / total_peso
                        
                        estacoes_usadas_info = [
                            {"nome": est["nome"]} for est in n_estacoes_proximas
                        ]

                        dados_chuva = DadosChuva(
                            precipitacao_1h=chuva_1h_final,
                            precipitacao_24h=chuva_24h_final,
                            estacao_fonte=f"Interpolado ({len(n_estacoes_proximas)} estações)"
                        )
                        dados_chuva_por_bairro[bairro["id"]] = {
                            "dados": dados_chuva,
                            "fontes": estacoes_usadas_info
                        }
                elif bairro.get("centro"):
                    logger.warning(f"Nenhuma estação da APAC encontrada para o bairro '{bairro['nome']}'. Usando dados de fallback.")
                    dados_chuva_por_bairro[bairro["id"]] = {"dados": DadosChuva(), "fontes": []}
        else:
            logger.warning("Nenhum dado de chuva foi retornado pela API da APAC. Assumindo precipitação zero.")
                
        # 2. Processar e calcular o risco para cada bairro
        bairros_processados = []
        for bairro_base in BAIRROS_BASE:
            dados_chuva_info = dados_chuva_por_bairro.get(bairro_base["id"], {"dados": DadosChuva(), "fontes": []})
            dados_chuva = dados_chuva_info["dados"]
            
            bairro_com_risco = calcular_risco_bairro(bairro_base, dados_chuva, dados_mar)
            bairro_com_risco["rpa"] = bairro_base.get("rpa") 
            bairro_com_risco["estacoes_proximas"] = dados_chuva_info["fontes"]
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
        logger.info(f"✅ Dados dinâmicos enviados. Risco: {alto} Alto, {moderado} Moderado, {baixo} Baixo.")
        return JSONResponse(content=response)
        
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

@app.get("/health")
async def health_check():
    """Health check simples"""
    return {"status": "online", "timestamp": datetime.now().isoformat()}

@app.post("/api/clear-cache")
async def clear_dados_cache():
    """
    Invalida manualmente o cache do endpoint /api/dados.
    Permite forçar a busca de novos dados das APIs externas.
    """
    logger.info("🚨 Recebida solicitação para invalidar o cache 'dados_bairros'.")
    await FastAPICache.clear(namespace="dados_bairros")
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

    await FastAPICache.clear(namespace="dados_bairros")
    
    logger.info("✅ Configuração de risco atualizada e cache invalidado.")
    return current_risk_config