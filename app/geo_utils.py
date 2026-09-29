import os
import json
import pandas as pd
from typing import List, Dict, Any

def _load_static_data():
    base_dir = os.path.dirname(__file__)
    geojson_path = os.path.join(base_dir, "..", "bairros.geojson") # Ou o caminho para o seu geojson na raiz
    csv_path = os.path.join(base_dir, "..", "bairros.csv")
    
    # Se não tiver um .geojson separado, pode gerá-lo uma vez localmente a partir do seu shapefile
    if not os.path.exists(geojson_path):
        geojson_path = os.path.join(base_dir, "bairros.geojson")

    with open(geojson_path, "r", encoding="utf-8") as f:
        geojson_data = json.load(f)

    if os.path.exists(csv_path):
        bairros_csv = pd.read_csv(csv_path)
    else:
        # Extrai propriedades direto do GeoJSON se não houver CSV
        rows = []
        for feature in geojson_data.get("features", []):
            props = feature.get("properties", {})
            rows.append(props)
        bairros_csv = pd.DataFrame(rows)

    bairros_data = []
    for _, row in bairros_csv.iterrows():
        bairro_info = {
            'id': int(row.get('bairro_cod', 0)),
            'nome': row.get('bairro_nom', ''),
            'rpa': int(row.get('rpa', 1)),
            'microrregiao': int(row.get('microrregi', 1)),
            'nome_normalizado': row.get('bairro_n_1', str(row.get('bairro_nom', ''))),
            'vulnerabilidade': float(row.get('vulnerabilidade', 1.0)),
            'area_km2': float(row.get('area_km2', 1.0)),
            'centro': [-8.0476, -34.8770] # Coordenada padrão de fallback para o centro de Recife
        }
        bairros_data.append(bairro_info)
    
    return bairros_data, geojson_data

_BAIRROS_DATA, _GEOJSON_DATA = _load_static_data()

def load_bairros_data() -> List[Dict[str, Any]]:
    return _BAIRROS_DATA

def get_bairros_geojson() -> Dict[str, Any]:
    return _GEOJSON_DATA