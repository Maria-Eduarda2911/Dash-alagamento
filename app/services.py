import logging
import asyncio
from typing import Dict, Any, Optional, List
from dataclasses import dataclass
from pydantic import BaseModel, Field
import random
import httpx
from bs4 import BeautifulSoup
import json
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

# Dados fictícios dos radares da APAC em Recife
RADARES_APAC = [
    # Lista original
    {"id": "RAD001", "nome": "Radar Boa Viagem", "latitude": -8.1198, "longitude": -34.9010},
    {"id": "RAD002", "nome": "Radar Casa Forte", "latitude": -8.0310, "longitude": -34.9010},
    {"id": "RAD003", "nome": "Radar Derby", "latitude": -8.0510, "longitude": -34.8970},
    {"id": "RAD004", "nome": "Radar Santo Amaro", "latitude": -8.0410, "longitude": -34.8810},
    {"id": "RAD005", "nome": "Radar Engenho do Meio", "latitude": -8.0610, "longitude": -34.9310},
    # Novas estações adicionadas para maior cobertura
    {"id": "RAD006", "nome": "Estação Imbiribeira", "latitude": -8.1019, "longitude": -34.9094},
    {"id": "RAD007", "nome": "Estação Jiquia", "latitude": -8.0783, "longitude": -34.9211},
    {"id": "RAD008", "nome": "Estação Afogados", "latitude": -8.0753, "longitude": -34.9069},
    {"id": "RAD009", "nome": "Estação Apipucos", "latitude": -8.0250, "longitude": -34.9283},
    {"id": "RAD010", "nome": "Estação Guabiraba", "latitude": -7.9831, "longitude": -34.9339},
    {"id": "RAD011", "nome": "Estação Corrego do Jenipapo", "latitude": -8.0108, "longitude": -34.9219},
    {"id": "RAD012", "nome": "Estação Cidade Universitaria", "latitude": -8.0553, "longitude": -34.9511},
    {"id": "RAD013", "nome": "Estação Soledade", "latitude": -8.0578, "longitude": -34.8894},
]

async def fetch_all_dados_chuva_apac() -> Dict[str, DadosChuva]:
    """
    Obtém dados de chuva de TODAS as estações da APAC em uma única requisição.

    Returns:
        Um dicionário onde a chave é o nome da estação (em minúsculas) e o
        valor é o objeto DadosChuva correspondente.
    """
    logger.info("Buscando todos os dados de chuva da APAC em uma única requisição...")
    dados_por_estacao: Dict[str, DadosChuva] = {}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(settings.APAC_API_URL)
            response.raise_for_status()  # Lança uma exceção para respostas de erro (4xx ou 5xx)
        
        estacoes_json = response.json()
        if not estacoes_json:
            logger.warning("API da APAC retornou uma lista vazia de estações.")
            return dados_por_estacao
        
        features = estacoes_json.get("features", [])
        if not features:
            logger.warning("API da APAC não retornou 'features' com dados das estações.")
            return dados_por_estacao

        for feature in features:
            try:
                attributes = feature.get("attributes", {})
                station_name = (attributes.get("nome_estacao") or "desconhecida").lower()
                
                # A nova API fornece chuva de 1h (60min) e 24h (1440min)
                precip_1h = float(attributes.get("chuva_60_min", 0.0) or 0.0)
                precip_24h = float(attributes.get("chuva_1440_min", 0.0) or 0.0)
                latitude = attributes.get("latitude")
                longitude = attributes.get("longitude")

                if latitude is None or longitude is None:
                    logger.warning(f"Estação '{station_name}' sem coordenadas. Pulando.")
                    continue

                dados_por_estacao[station_name] = DadosChuva(
                    precipitacao_1h=precip_1h,
                    precipitacao_24h=precip_24h,
                    # Adicionando coordenadas para uso posterior
                    latitude=latitude,
                    longitude=longitude
                )
            except (TypeError, KeyError) as e:
                logger.warning(f"Erro ao processar dados da estação: {feature}. Erro: {e}")

        logger.info(f"✅ Dados de {len(dados_por_estacao)} estações da APAC processados com sucesso.")
        return dados_por_estacao

    except (httpx.RequestError, ValueError) as e:
        logger.error(f"❌ Erro ao buscar ou processar dados da APAC: {e}")
        return dados_por_estacao # Retorna dicionário vazio em caso de erro

async def fetch_dados_nivel_mar() -> DadosNivelMar:
    """
    Obtém os dados do nível do mar do site Tábua de Marés via web scraping.
    
    Returns:
        DadosNivelMar: Dados do nível do mar extraídos ou dados padrão em caso de falha.
    """
    logger.info("Buscando dados do nível do mar do Tábua de Marés...")
    try:
        # Alguns sites bloqueiam requisições sem um User-Agent de navegador.
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36"
        }
        async with httpx.AsyncClient(timeout=10.0, headers=headers) as client:
            response = await client.get(settings.NIVEL_MAR_API_URL)
            response.raise_for_status()

        soup = BeautifulSoup(response.text, 'html.parser')

        # Encontrar o container principal da informação da maré atual
        tide_now_container = soup.find('div', class_='estado_mareas_texto')
        if not tide_now_container:
            logger.warning("Container de dados da maré atual não encontrado no Tábua de Marés.")
            return DadosNivelMar()

        # Extrair o nível da maré do elemento <strong>
        level_tag = tide_now_container.find('strong')
        nivel = float(level_tag.get_text(strip=True).replace('m', '').replace(',', '.')) if level_tag else 0.0

        # Extrair a tendência (subindo/descendo)
        tendencia = "estável"
        if tide_now_container.find('span', class_='estado_mareas_subiendo'):
            tendencia = "subindo"
        elif tide_now_container.find('span', class_='estado_mareas_bajando'):
            tendencia = "descendo"

        # Extrair dados da tabela de marés para o gráfico de tendência
        proximas_horas = []
        tide_table = soup.find('table', class_='tabla_mareas')
        if tide_table:
            rows = tide_table.find_all('tr')
            # Pular o cabeçalho e pegar as próximas 6-8 linhas
            for row in rows[1:9]: 
                cells = row.find_all('td')
                if len(cells) > 1:
                    hora = cells[0].get_text(strip=True)
                    altura_str = cells[1].get_text(strip=True).replace(' m', '')

                    # Verifica se é maré alta (pleamar) ou baixa (bajamar)
                    tipo_mare = None
                    if len(cells) > 2 and cells[2].find('img'):
                        img_src = cells[2].find('img').get('src', '')
                        if 'pleamar' in img_src:
                            tipo_mare = 'alta'
                        elif 'bajamar' in img_src:
                            tipo_mare = 'baixa'
                    if hora and altura_str:
                        proximas_horas.append({"hora": hora, "altura": float(altura_str), "tipo": tipo_mare})


        logger.info(f"✅ Dados do nível do mar obtidos: {nivel}m, tendência: {tendencia}")
        return DadosNivelMar(nivel=nivel, tendencia=tendencia, proximas_horas=proximas_horas)

    except httpx.RequestError as e:
        logger.error(f"❌ Erro de rede ao buscar dados do Tábua de Marés: {e}")
        return DadosNivelMar() # Retorna dados padrão em caso de erro de rede
    except (AttributeError, ValueError) as e:
        logger.error(f"❌ Erro ao processar o HTML do Tábua de Marés: {e}")
        return DadosNivelMar() # Retorna dados padrão se a estrutura da página mudou

async def fetch_pontos_alagamento_waze() -> List[PontoAlagamento]:
    """
    Obtém os pontos de alagamento em tempo real da API do COP Recife (que usa dados do Waze).
    
    Returns:
        List[PontoAlagamento]: Lista de pontos de alagamento reais.
    """
    logger.info("Buscando pontos de alagamento do Waze/COP")
    # Esta é a API real que o dashboard do COP Recife usa para buscar os dados do Waze.
    url = "https://services3.arcgis.com/0Iu2K457Q2vYgT53/arcgis/rest/services/waze_view/FeatureServer/0/query?f=json&where=1%3D1&outFields=*"
    pontos_alagamento = []
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(url)
            response.raise_for_status()
        
        data = response.json()
        features = data.get("features", [])

        for feature in features:
            attributes = feature.get("attributes", {})
            geometry = feature.get("geometry", {})

            # A severidade é baseada no 'subtype'
            severidade = "GRAVE" if attributes.get("subtype") == "MAJOR" else "MODERADO"

            ponto = PontoAlagamento(
                id=str(attributes.get("OBJECTID")),
                latitude=geometry.get("y"),
                longitude=geometry.get("x"),
                rua=attributes.get("street", "Rua não informada"),
                severidade=severidade,
                timestamp=str(attributes.get("pub_utc_date"))
            )
            pontos_alagamento.append(ponto)

        logger.info(f"✅ {len(pontos_alagamento)} pontos de alagamento reais encontrados.")
        return pontos_alagamento

    except httpx.RequestError as e:
        logger.error(f"❌ Erro de rede ao buscar dados do Waze/COP: {e}")
        return []
    except (KeyError, TypeError) as e:
        logger.error(f"❌ Erro ao processar o JSON do Waze/COP: {e}")
        return []

async def fetch_dados_radares_apac() -> List[DadosRadar]:
    """
    Obtém os dados dos radares da APAC a partir da lista estática e
    enriquece com dados de chuva simulados, já que a APAC não fornece
    dados por radar em sua página pública.
    
    Returns:
        List[DadosRadar]: Lista de dados dos radares
    """
    logger.info("Buscando dados dos radares da APAC")
    radares = []
    for radar_info in RADARES_APAC:
        radar = DadosRadar(
            id=radar_info["id"],
            nome=radar_info["nome"],
            latitude=radar_info["latitude"],
            longitude=radar_info["longitude"],
            precipitacao=random.uniform(0, 5), # Simulação, pois não há dado real por radar
            probabilidade_chuva=random.uniform(0, 1) # Simulação
        )
        radares.append(radar)
    
    return radares