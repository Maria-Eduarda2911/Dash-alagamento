import logging
import asyncio
import unicodedata
from datetime import datetime
from typing import Dict, Any, Optional, List, Sequence, Tuple
from pydantic import BaseModel, Field
import httpx
from .settings import settings

# Configurar logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

APAC_BASE = "https://api.apac.pe.gov.br/api.php"

# Filtro geográfico usado apenas para a lista de estações/radares mostrada no mapa
BBOX_RECIFE: Tuple[float, float, float, float] = (-8.15, -7.90, -35.00, -34.85)

# Leituras mais antigas que isso são descartadas (as datas da APAC não trazem fuso horário;
# se estiverem em UTC, a idade real pode ser até 3h maior que a calculada).
MAX_IDADE_HORAS = 6


# ----------------------------------------------------------------------------
# Modelos
# ----------------------------------------------------------------------------
class DadosChuva(BaseModel):
    """Dados de chuva de um bairro (já interpolados) usados no cálculo de risco"""
    precipitacao_24h: float = Field(default=0.0, description="Precipitação acumulada nas últimas 24 horas em mm.")
    precipitacao_1h: float = Field(default=0.0, description="Precipitação na última hora em mm.")
    probabilidade_chuva: float = Field(default=0.0, description="Probabilidade de chuva nas próximas horas (0 a 1).")
    latitude: Optional[float] = Field(default=None, description="Latitude da estação.")
    longitude: Optional[float] = Field(default=None, description="Longitude da estação.")
    estacao_fonte: Optional[str] = Field(default=None, description="Nome da estação de onde os dados foram coletados.")


class EstacaoChuva(BaseModel):
    """Uma estação pluviométrica da APAC (endpoint /precipitacao_acumulada). None = sem leitura."""
    codigo: str
    nome: str
    municipio: Optional[str] = None
    latitude: float
    longitude: float
    ultima_leitura: Optional[str] = None
    precipitacao_1h: Optional[float] = None
    precipitacao_3h: Optional[float] = None
    precipitacao_6h: Optional[float] = None
    precipitacao_24h: Optional[float] = None


class EstacaoAtmosfera(BaseModel):
    """Uma estação com variáveis atmosféricas (endpoint /variaveis_atmosfericas). None = sem leitura."""
    nome: str
    municipio: Optional[str] = None
    latitude: float
    longitude: float
    ultima_leitura: Optional[str] = None
    temperatura: Optional[float] = None
    sensacao_termica: Optional[float] = None
    umidade: Optional[float] = None
    vento_velocidade: Optional[float] = None
    vento_direcao: Optional[float] = None  # graus (0-360), convertido do texto da APAC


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
    severidade: str  # Ex: 'MODERADO', 'GRAVE'
    timestamp: str


# ----------------------------------------------------------------------------
# Utilitários
# ----------------------------------------------------------------------------
CHAVES_NOME = ["estacao", "nome_estacao", "nome", "local"]
CHAVES_ID = ["codigo_estacao", "codigo_gmmc", "id_estacao", "id", "codigo"]

# Campos do JSON de /precipitacao_acumulada -> campos do modelo EstacaoChuva
CAMPOS_CHUVA = {
    "precipitacao_1h": "1_hora",
    "precipitacao_3h": "3_horas",
    "precipitacao_6h": "6_horas",
    "precipitacao_24h": "24_horas",
}

# A APAC devolve a direção do vento como texto ("Sudeste"); convertemos para graus.
DIRECOES_GRAUS = {
    "norte": 0.0, "n": 0.0,
    "nortenordeste": 22.5,
    "nordeste": 45.0, "ne": 45.0,
    "lestenordeste": 67.5,
    "leste": 90.0, "l": 90.0, "e": 90.0,
    "lestesudeste": 112.5,
    "sudeste": 135.0, "se": 135.0,
    "sulsudeste": 157.5,
    "sul": 180.0, "s": 180.0,
    "sulsudoeste": 202.5,
    "sudoeste": 225.0, "so": 225.0, "sw": 225.0,
    "oestesudoeste": 247.5,
    "oeste": 270.0, "o": 270.0, "w": 270.0,
    "oestenoroeste": 292.5,
    "noroeste": 315.0, "no": 315.0, "nw": 315.0,
    "nortenoroeste": 337.5,
}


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


def extrair_numero(registro: Dict[str, Any], chaves: Sequence[str]) -> Optional[float]:
    """
    Procura o primeiro campo existente e numérico entre as chaves candidatas.
    Valores como "-" ou vazios viram None (não confunde 'ausente' com 0).
    """
    for chave in chaves:
        valor = registro.get(chave)
        if valor is None or str(valor).strip() == "":
            continue
        try:
            return float(str(valor).strip().replace(',', '.'))
        except ValueError:
            continue
    return None


def extrair_texto(registro: Dict[str, Any], chaves: Sequence[str]) -> str:
    """Primeiro campo de texto não vazio entre as chaves candidatas."""
    for chave in chaves:
        valor = registro.get(chave)
        if valor is not None and str(valor).strip() != "":
            return str(valor).strip()
    return ""


def dentro_bbox(lat: float, lon: float, bbox: Tuple[float, float, float, float]) -> bool:
    lat_min, lat_max, lon_min, lon_max = bbox
    return lat_min <= lat <= lat_max and lon_min <= lon <= lon_max


def parse_data_leitura(valor: Any) -> Optional[datetime]:
    """Aceita '2025-06-08 00:00:00' e o formato colado da APAC '2026-09-2820:00:00'."""
    if not valor:
        return None
    texto = str(valor).strip()
    for formato in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d%H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return datetime.strptime(texto, formato)
        except ValueError:
            continue
    return None


def leitura_recente(valor: Any, max_horas: float = MAX_IDADE_HORAS) -> bool:
    dt = parse_data_leitura(valor)
    if dt is None:
        return False
    idade_horas = (datetime.now() - dt).total_seconds() / 3600
    return idade_horas <= max_horas  # idade negativa (leitura "no futuro" por fuso) conta como recente


def direcao_para_graus(valor: Any) -> Optional[float]:
    """Converte 'Sudeste' (ou um número) em graus. Retorna None se não reconhecer."""
    if valor is None or str(valor).strip() == "":
        return None
    try:
        return float(str(valor).strip().replace(',', '.')) % 360
    except ValueError:
        pass
    texto = unicodedata.normalize("NFKD", str(valor)).encode("ascii", "ignore").decode().lower()
    texto = "".join(ch for ch in texto if ch.isalpha())
    return DIRECOES_GRAUS.get(texto)


def extrair_lista(dados_json: Any) -> List[Any]:
    if isinstance(dados_json, list):
        return dados_json
    if isinstance(dados_json, dict):
        for chave in ("data", "dados", "features", "estacoes", "items", "results"):
            if isinstance(dados_json.get(chave), list):
                return dados_json[chave]
    return []


async def get_json_apac(endpoint: str) -> Any:
    async with httpx.AsyncClient(timeout=20.0) as client:
        response = await client.get(f"{APAC_BASE}/{endpoint}")
        response.raise_for_status()
    return response.json()

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
}


# ----------------------------------------------------------------------------
# Chuva: /precipitacao_acumulada
# ----------------------------------------------------------------------------
async def fetch_all_dados_chuva_apac() -> Dict[str, EstacaoChuva]:
    """
    Estações pluviométricas da APAC com chuva acumulada (1h, 3h, 6h, 24h).
    Descarta estações sem coordenadas, com leitura antiga ou sem nenhum valor de chuva.
    """
    logger.info("Buscando chuva acumulada da APAC (/precipitacao_acumulada)...")
    estacoes: Dict[str, EstacaoChuva] = {}

    try:
        registros = extrair_lista(await get_json_apac("precipitacao_acumulada"))
        if not registros:
            logger.warning("APAC /precipitacao_acumulada retornou uma resposta vazia.")
            return estacoes

        sem_coord = desatualizadas = sem_valor = 0

        for idx, item in enumerate(registros):
            if not isinstance(item, dict):
                continue

            lat = higienizar_coordenada(item.get("latitude"))
            lon = higienizar_coordenada(item.get("longitude"))
            if lat is None or lon is None:
                sem_coord += 1
                continue

            ultima = item.get("data_hora_ultima_leitura")
            if not leitura_recente(ultima):
                desatualizadas += 1
                continue

            valores = {campo: extrair_numero(item, [chave]) for campo, chave in CAMPOS_CHUVA.items()}
            if all(v is None for v in valores.values()):
                sem_valor += 1
                continue

            codigo = extrair_texto(item, CHAVES_ID) or str(idx)
            nome = extrair_texto(item, CHAVES_NOME) or f"Estação {codigo}"

            estacoes[codigo] = EstacaoChuva(
                codigo=codigo,
                nome=nome,
                municipio=item.get("municipio"),
                latitude=lat,
                longitude=lon,
                ultima_leitura=str(ultima),
                **valores,
            )

        logger.info(
            f"🌧️ APAC chuva: {len(registros)} registros | {sem_coord} sem coordenadas | "
            f"{desatualizadas} com leitura antiga (> {MAX_IDADE_HORAS}h) | {sem_valor} sem valores | "
            f"{len(estacoes)} utilizáveis."
        )
        if not estacoes:
            logger.warning("⚠️ Nenhuma estação pluviométrica utilizável. Sem chuva real, o risco depende só da maré.")
        return estacoes

    except httpx.RequestError as e:
        logger.error(f"❌ Erro de rede ao buscar chuva acumulada da APAC: {e}")
        return estacoes
    except Exception as e:
        logger.error(f"❌ Erro inesperado ao processar chuva acumulada: {e}", exc_info=True)
        return estacoes


# ----------------------------------------------------------------------------
# Atmosfera: /variaveis_atmosfericas
# ----------------------------------------------------------------------------
async def fetch_dados_atmosfericos_apac() -> Dict[str, EstacaoAtmosfera]:
    """
    Temperatura, sensação térmica, umidade e vento (velocidade e direção) por localidade.
    Descarta registros sem coordenadas, com leitura antiga ou sem nenhuma variável.
    """
    logger.info("Buscando variáveis atmosféricas da APAC (/variaveis_atmosfericas)...")
    estacoes: Dict[str, EstacaoAtmosfera] = {}

    try:
        registros = extrair_lista(await get_json_apac("variaveis_atmosfericas"))
        if not registros:
            logger.warning("APAC /variaveis_atmosfericas retornou uma resposta vazia.")
            return estacoes

        sem_coord = desatualizadas = sem_valor = 0

        for idx, item in enumerate(registros):
            if not isinstance(item, dict):
                continue

            lat = higienizar_coordenada(item.get("latitude"))
            lon = higienizar_coordenada(item.get("longitude"))
            if lat is None or lon is None:
                sem_coord += 1
                continue

            leitura = item.get("data_leitura")
            if not leitura_recente(leitura):
                desatualizadas += 1
                continue

            # "temp_instatanea" é assim mesmo na API (com o erro de digitação)
            temperatura = extrair_numero(item, ["temp_instatanea", "temp_instantanea", "temperatura"])
            sensacao = extrair_numero(item, ["sensacao_termica"])
            umidade = extrair_numero(item, ["umidade"])
            vento = extrair_numero(item, ["vento"])
            direcao = direcao_para_graus(item.get("direcao_vento"))

            if all(v is None for v in (temperatura, sensacao, umidade, vento, direcao)):
                sem_valor += 1
                continue

            nome = extrair_texto(item, ["localidade", "municipio"]) or f"Estação {idx}"

            estacoes[f"{idx}_{nome}"] = EstacaoAtmosfera(
                nome=nome,
                municipio=item.get("municipio"),
                latitude=lat,
                longitude=lon,
                ultima_leitura=str(leitura),
                temperatura=temperatura,
                sensacao_termica=sensacao,
                umidade=umidade,
                vento_velocidade=vento,
                vento_direcao=direcao,
            )

        logger.info(
            f"🌡️ APAC atmosfera: {len(registros)} registros | {sem_coord} sem coordenadas | "
            f"{desatualizadas} com leitura antiga (> {MAX_IDADE_HORAS}h) | {sem_valor} sem valores | "
            f"{len(estacoes)} utilizáveis."
        )
        return estacoes

    except httpx.RequestError as e:
        logger.error(f"❌ Erro de rede ao buscar variáveis atmosféricas da APAC: {e}")
        return estacoes
    except Exception as e:
        logger.error(f"❌ Erro inesperado ao processar variáveis atmosféricas: {e}", exc_info=True)
        return estacoes


# ----------------------------------------------------------------------------
# Maré, alagamentos e estações do mapa
# ----------------------------------------------------------------------------
async def fetch_dados_nivel_mar() -> DadosNivelMar:
    """
    Obtém os dados 100% reais do nível do mar do endpoint oficial da APAC.
    """
    logger.info("Buscando dados reais de maré da API oficial da APAC...")
    try:
        endpoint = f"{APAC_BASE}/mare"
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
        registros = extrair_lista(await get_json_apac("estacoes"))

        for idx, item in enumerate(registros):
            if not isinstance(item, dict):
                continue

            lat = higienizar_coordenada(item.get("latitude") or item.get("lat"))
            lon = higienizar_coordenada(item.get("longitude") or item.get("lon") or item.get("lng"))

            if lat is None or lon is None:
                continue

            # Filtro Geográfico Estrito (Apenas Recife e vizinhança imediata)
            if not dentro_bbox(lat, lon, BBOX_RECIFE):
                continue

            nome = extrair_texto(item, CHAVES_NOME).strip("() ").title()
            estacao_id = extrair_texto(item, CHAVES_ID) or str(idx)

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