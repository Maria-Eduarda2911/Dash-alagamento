from pydantic_settings import BaseSettings, SettingsConfigDict
from pathlib import Path

class Settings(BaseSettings):
    """
    Gerencia as configurações da aplicação, lendo de variáveis de ambiente
    e do arquivo .env.
    """
    # URL do Redis para cache (com valor padrão para desenvolvimento)
    REDIS_URL: str = "redis://localhost:6379/0"

    # URLs das APIs externas (valores padrão que serão substituídos pelas variáveis de ambiente)
    APAC_API_URL: str = "https://geoportal.apac.pe.gov.br/arcgis/rest/services/Monitoramento/Monitoramento_Hidrometeorologico_APAC/FeatureServer/0/query?f=json&where=1%3D1&outFields=*"
    NIVEL_MAR_API_URL: str = "https://tabuademares.com/br/pernambuco/recife"

    model_config = SettingsConfigDict(
        env_file=Path(__file__).parent.parent / '.env',
        env_file_encoding='utf-8',
        extra='ignore'
    )

# Instância única para ser usada em toda a aplicação
settings = Settings()