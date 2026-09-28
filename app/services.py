import logging
import asyncio
from typing import Dict, Any, Optional, List
from pydantic import BaseModel, Field
import httpx
from .settings import settings

# Configurar logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

class DadosChuva(BaseModel):
    """Dados de chuva para um bairro"""
    precipitacao_24h: float = Field(default=0.0, description="Precipitação acumulada nas últimas 24 horas em mm.")
    precipitacao_1h: float = Field(default=0.0, description="Precipitação na última hora em mm.")
    probabilidade_chuva: float = Field(default=0.0, description="Probabilidade de chuva nas próximas horas (0 a 1).")
    latitude: Optional[float] = Field(default=None, description="Latitude da estação.")
    longitude: Optional[float] = Field(default=None, description="Longitude da estação.")
    estacao_fonte: Optional[str] = Field(default=None, description="Nome da estação de onde os dados foram coletados.")

class DadosNivelMar(BaseModel):
    """Dados do nível do mar"""
    nivel: float = Field(default=0.0, description="Nível atual do mar em metros.")
    tendencia: str = Field(default="estável", description="Tendência do nível do mar (subindo, descendo, estável).")
    proximas_horas: List[Dict[str, Any]] = Field(default_factory=list, description="Previsão do nível do mar para as próximas horas.")

class DadosRadar(BaseModel):
    """Dados de um radar da APAC"""
    id: str
    nome: str
    latitude: float
    longitude: float
    precipitacao: float = 0.0
    probabilidade_chuva: float = 0.0

class PontoAlagamento(BaseModel):
    """Dados de um ponto de alagamento, simulando Waze/COP"""
    id: str
    latitude: float
    longitude: float
    rua: str
    severidade: str # Ex: 'MODERADO', 'GRAVE'
    timestamp: str


def higienizar_input_mare(valor_mare: Any) -> float:
    """
    Higieniza o input de maré.
    """
    if not valor_mare:
        return 0.0
    try:
        valor_limpo = str(valor_mare).strip().replace(',', '.')
        return float(valor_limpo)
    except ValueError:
        return 0.0


def higienizar_coordenada(valor: Any) -> Optional[float]:
    """
    Corrige strings com vírgulas e garante que coordenadas no Brasil 
    sejam negativas (Sul/Oeste), evitando erros de APIs que enviam dados positivos.
    """
    if valor is None or str(valor).strip() == "":
        return None
    try:
        coord = float(str(valor).strip().replace(',', '.'))
        return -abs(coord) if coord != 0 else 0.0
    except ValueError:
        return None


async def fetch_all_dados_chuva_apac() -> Dict[str, DadosChuva]:
    """
    Obtém dados de chuva 100% reais da API REST da APAC.
    Filtra estritamente para a região do Recife.
    """
    logger.info("Buscando dados reais de chuva da nova API da APAC...")
    dados_por_estacao: Dict[str, DadosChuva] = {}
    
    try:
        endpoint = "https://api.apac.pe.gov.br/api.php/variaveis_meteorologicas"
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(endpoint)
            response.raise_for_status() 
        
        dados_json = response.json()
        
        estacoes = []
        if isinstance(dados_json, list):
            estacoes = dados_json
        elif isinstance(dados_json, dict):
            estacoes = dados_json.get("data", dados_json.get("features", dados_json.get("estacoes", [])))
        
        if not estacoes:
            logger.warning("Nova API da APAC retornou uma resposta vazia.")
            return dados_por_estacao

        for idx, item in enumerate(estacoes):
            estacao = item.get("attributes", item) if isinstance(item, dict) else item
            
            # Higienização blindada de Coordenadas
            lat = higienizar_coordenada(estacao.get("latitude") or estacao.get("lat"))
            lon = higienizar_coordenada(estacao.get("longitude") or estacao.get("lon") or estacao.get("lng"))

            if lat is None or lon is None:
                continue

            # Filtro Geográfico Estrito (Apenas Recife e vizinhança imediata)
            if not (-8.15 <= lat <= -7.90 and -35.00 <= lon <= -34.85):
                continue

            # Nomes e IDs flexíveis
            nome_bruto = str(estacao.get("nome_estacao") or estacao.get("nome") or estacao.get("local") or "").strip()
            estacao_id = str(estacao.get("id_estacao") or estacao.get("id") or estacao.get("codigo") or str(idx))
            
            station_key = f"{nome_bruto.lower()}_{estacao_id}" if nome_bruto else f"estacao_{estacao_id}"
            
            # Tratamento numérico para chuvas
            try:
                p_1h = str(estacao.get("chuva_60_min") or estacao.get("chuva_1h") or estacao.get("precipitacao") or "0").replace(',', '.')
                p_24h = str(estacao.get("chuva_1440_min") or estacao.get("chuva_24h") or "0").replace(',', '.')
                precip_1h = float(p_1h)
                precip_24h = float(p_24h)
            except ValueError:
                precip_1h, precip_24h = 0.0, 0.0

            dados_por_estacao[station_key] = DadosChuva(
                precipitacao_1h=precip_1h,
                precipitacao_24h=precip_24h,
                latitude=lat,
                longitude=lon,
                estacao_fonte=nome_bruto.title() if nome_bruto else f"Estação {estacao_id} (APAC)"
            )

        logger.info(f"✅ Dados reais de {len(dados_por_estacao)} estações na região de Recife processados com sucesso.")
        return dados_por_estacao

    except httpx.RequestError as e:
        logger.error(f"❌ Erro de rede ao conectar com a API da APAC (Chuvas): {e}")
        return dados_por_estacao 
    except Exception as e:
        logger.error(f"❌ Erro estrutural inesperado: {e}")
        return dados_por_estacao


async def fetch_dados_nivel_mar() -> DadosNivelMar:
    """
    Obtém os dados 100% reais do nível do mar do endpoint oficial da APAC.
    """
    logger.info("Buscando dados reais de maré da API oficial da APAC...")
    try:
        endpoint = "https://api.apac.pe.gov.br/api.php/mare"
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(endpoint)
            response.raise_for_status()

        dados_json = response.json()
        dados_mare = dados_json if isinstance(dados_json, dict) else (dados_json[0] if isinstance(dados_json, list) and dados_json else {})
        
        nivel_texto = dados_mare.get("nivel") or dados_mare.get("altura") or "0"
        nivel = higienizar_input_mare(nivel_texto)

        tendencia = str(dados_mare.get("tendencia", "estável")).lower()

        proximas_horas = []
        previsao_raw = dados_mare.get("proximas_horas", dados_mare.get("previsao", []))
        
        if isinstance(previsao_raw, list):
            for item in previsao_raw:
                if isinstance(item, dict):
                    hora = item.get("hora", "")
                    altura = item.get("altura", "0")
                    tipo = item.get("tipo", "desconhecido")
                    
                    if hora:
                        proximas_horas.append({
                            "hora": str(hora),
                            "altura": higienizar_input_mare(altura),
                            "tipo": tipo
                        })

        logger.info(f"✅ Dados reais de maré obtidos com sucesso: {nivel}m")
        return DadosNivelMar(nivel=nivel, tendencia=tendencia, proximas_horas=proximas_horas)

    except httpx.RequestError as e:
        logger.error(f"❌ Erro de rede ao buscar dados de maré da APAC: {e}")
        return DadosNivelMar() 
    except Exception as e:
        logger.error(f"❌ Erro ao processar dados de marés: {e}")
        return DadosNivelMar() 


async def fetch_pontos_alagamento_waze() -> List[PontoAlagamento]:
    """
    Integração com ArcGIS/Waze desativada para produção.
    """
    logger.info("Buscando pontos de alagamento: Desativado (ArcGIS removido).")
    return []


async def fetch_dados_radares_apac() -> List[DadosRadar]:
    """
    Obtém os dados geográficos das estações da APAC e envia para o frontend,
    filtrando estritamente para a região do Recife.
    """
    logger.info("Buscando dados das estações/radares da APAC...")
    radares = []
    
    try:
        endpoint = "https://api.apac.pe.gov.br/api.php/estacoes"
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(endpoint)
            response.raise_for_status()
            
        dados_json = response.json()
        estacoes = dados_json if isinstance(dados_json, list) else dados_json.get("data", [])
        
        for idx, item in enumerate(estacoes):
            lat = higienizar_coordenada(item.get("latitude") or item.get("lat"))
            lon = higienizar_coordenada(item.get("longitude") or item.get("lon") or item.get("lng"))
            
            if lat is None or lon is None:
                continue

            # Filtro Geográfico Estrito (Apenas Recife e vizinhança imediata)
            if not (-8.15 <= lat <= -7.90 and -35.00 <= lon <= -34.85):
                continue

            nome = str(item.get("nome_estacao") or item.get("nome") or "").strip().title()
            estacao_id = str(item.get("id_estacao") or item.get("id") or str(idx))

            radares.append(DadosRadar(
                id=estacao_id,
                nome=nome if nome else f"Estação {estacao_id}",
                latitude=lat,
                longitude=lon,
                precipitacao=0.0, 
                probabilidade_chuva=0.0
            ))
                
        return radares
        
    except Exception as e:
        logger.error(f"❌ Erro ao buscar lista de radares oficiais: {e}")
        return radares