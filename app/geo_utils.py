import geopandas as gpd
import pandas as pd
from typing import Dict, List, Any
import os

def _load_static_data():
    """
    Função interna para carregar e processar dados estáticos (CSV e Shapefile) uma única vez.
    """
    # Define a variável de ambiente para o GDAL recriar o .shx se estiver faltando.
    os.environ['SHAPE_RESTORE_SHX'] = 'YES'

    csv_path = os.path.join(os.path.dirname(__file__), '..', 'bairros.csv')
    bairros_csv = pd.read_csv(csv_path)
    
    shp_path = os.path.join(os.path.dirname(__file__), '..', 'bairros-polygon.shp')
    bairros_shp = gpd.read_file(shp_path)
    
    bairros_shp_utm = bairros_shp.to_crs(epsg=32725)
    
    bairros_data = []
    for _, row in bairros_csv.iterrows():
        bairro_info = {
            'id': int(row['bairro_cod']),
            'nome': row['bairro_nom'],
            'rpa': int(row['rpa']),
            'microrregiao': int(row['microrregi']),
            'nome_normalizado': row['bairro_n_1'],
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