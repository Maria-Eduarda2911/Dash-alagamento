import os
import shutil
import pandas as pd
import geopandas as gpd
from typing import List, Dict, Any

def _load_static_data():
    base_dir = os.path.dirname(__file__)
    
    # Caminhos originais na raiz ou pasta do projeto
    original_shp_path = os.path.join(base_dir, "..", "bairros-polygon.shp")
    original_csv_path = os.path.join(base_dir, "..", "bairros.csv") # Ajuste o nome do CSV se necessário (ex: bairros_dados.csv)
    
    # Copia os arquivos do Shapefile para /tmp (espaço de escrita no Vercel)
    tmp_dir = "/tmp/shapefiles"
    os.makedirs(tmp_dir, exist_ok=True)
    
    tmp_shp_path = os.path.join(tmp_dir, "bairros-polygon.shp")
    
    # Copia todas as extensões possíveis de forma segura (ignorando as que não existirem)
    base_exts = [".shp", ".shx", ".dbf", ".prj", ".cpg", ".qpj"]
    for ext in base_exts:
        src = original_shp_path.replace(".shp", ext)
        dst = tmp_shp_path.replace(".shp", ext)
        if os.path.exists(src):
            shutil.copy(src, dst)

    # Lê o shapefile da pasta temporária /tmp
    bairros_shp = gpd.read_file(tmp_shp_path)
    bairros_shp_utm = bairros_shp.to_crs(epsg=32725)
    
    # Tenta carregar o CSV de apoio (se estiver na raiz ou na pasta app)
    csv_path = original_csv_path if os.path.exists(original_csv_path) else os.path.join(base_dir, "bairros.csv")
    if os.path.exists(csv_path):
        bairros_csv = pd.read_csv(csv_path)
    else:
        # Fallback caso o CSV venha direto das colunas do próprio shapefile se não houver CSV separado
        bairros_csv = pd.DataFrame({
            'bairro_cod': bairros_shp['bairro_cod'],
            'bairro_nom': bairros_shp.get('bairro_nom', bairros_shp.get('nome', '')),
            'rpa': bairros_shp.get('rpa', 1),
            'microrregi': 1,
            'bairro_n_1': bairros_shp.get('bairro_nom', ''),
            'vulnerabilidade': 1.0
        })

    bairros_data = []
    for _, row in bairros_csv.iterrows():
        bairro_info = {
            'id': int(row['bairro_cod']),
            'nome': row['bairro_nom'],
            'rpa': int(row.get('rpa', 1)),
            'microrregiao': int(row.get('microrregi', 1)),
            'nome_normalizado': row.get('bairro_n_1', str(row['bairro_nom'])),
            'vulnerabilidade': float(row.get('vulnerabilidade', 1.0))
        }
        
        shp_row = bairros_shp[bairros_shp['bairro_cod'] == row['bairro_cod']]
        shp_row_utm = bairros_shp_utm[bairros_shp_utm['bairro_cod'] == row['bairro_cod']]
        
        if not shp_row_utm.empty:
            area_m2 = shp_row_utm.iloc[0].geometry.area
            bairro_info['area_km2'] = round(area_m2 / 1_000_000, 2)
            centroid = shp_row.iloc[0].geometry.centroid
            bairro_info['centro'] = [centroid.y, centroid.x] # [latitude, longitude]

        bairros_data.append(bairro_info)
    
    return bairros_data, bairros_shp.__geo_interface__

# Carrega os dados uma vez quando o módulo é importado
_BAIRROS_DATA, _GEOJSON_DATA = _load_static_data()

def load_bairros_data() -> List[Dict[str, Any]]:
    """
    Retorna os dados dos bairros já carregados na memória.
    """
    return _BAIRROS_DATA

def get_bairros_geojson() -> Dict[str, Any]:
    """
    Retorna os dados dos bairros no formato GeoJSON para uso no mapa.
    """
    return _GEOJSON_DATA