from app.geo_utils import load_bairros_data# Carrega os dados dos bairros a partir dos arquivos locais (CSV e Shapefile)
# Esta função já retorna uma lista de dicionários com id, nome, rpa, etc.
ALL_BAIRROS_DATA = load_bairros_data()

# Constrói a lista BAIRROS_BASE no formato esperado pelo resto da aplicação.
BAIRROS_BASE = []
for bairro_data in ALL_BAIRROS_DATA:
    bairro = {
        "id": bairro_data["id"],
        "nome": bairro_data["nome"],
        "regiao": f"RPA {bairro_data['rpa']}",
        "rpa": bairro_data['rpa'], # Adicionado para consistência
        # Adiciona as coordenadas do centro do bairro, que vêm do shapefile
        "centro": bairro_data.get("centro", [-8.0, -34.9]), 
        "area_km2": bairro_data.get("area_km2", 2.0), # Usa área do shapefile se existir,
        "vulnerabilidade": bairro_data.get("vulnerabilidade", 1.0) # Passa o fator para a base
    }
    BAIRROS_BASE.append(bairro)

# A URL do Waze/COP é para análise visual, não uma API, então podemos mantê-la aqui como referência.
WAZE_COP_RECIFE_URL = "https://cop.recife.pe.gov.br/portal/apps/experiencebuilder/experience/?id=816e44228a954f5eb4372c238d33ab63"