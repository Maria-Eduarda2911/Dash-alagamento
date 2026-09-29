import os
import json
import pandas as pd
from typing import List, Dict, Any

def _load_static_data():
    base_dir = os.path.dirname(__file__)
    geojson_path = os.path.join(base_dir, "..", "bairros.geojson")
    
    if not os.path.exists(geojson_path):
        geojson_path = os.path.join(base_dir, "bairros.geojson")

    with open(geojson_path, "r", encoding="utf-8") as f:
        geojson_data = json.load(f)

    bairros_data = []
    
    for idx, feature in enumerate(geojson_data.get("features", [])):
        props = feature.setdefault("properties", {})
        
        # Pega o ID correto do GeoJSON (CBAIRRCODI ou OBJECTID)
        bairro_cod = int(props.get('CBAIRRCODI') or props.get('OBJECTID') or idx + 1)
        
        # O NOME REAL DO BAIRRO está nesta chave exata no seu GeoJSON fornecido:
        bairro_nom = props.get('EBAIRRNOME') or props.get('EBAIRRNOMEOF') or f"Bairro {bairro_cod}"
        
        # Normaliza as chaves para que tanto o Python quanto o JavaScript encontrem sem erro
        props['bairro_cod'] = bairro_cod
        props['bairro_nom'] = str(bairro_nom).title()  # Deixa com Inicial Maiúscula (ex: "Curado")
        props['nome'] = str(bairro_nom).title()
        props['id'] = bairro_cod

        bairro_info = {
            'id': bairro_cod,
            'nome': str(bairro_nom).title(),
            'rpa': int(props.get('CRPAAACODI', 1)),
            'microrregiao': int(props.get('CMICROCODI', 1)),
            'vulnerabilidade': 1.0,
            'area_km2': round(float(props.get('DB2GSE.ST_Area(SHAPE)', 1000000)) / 1_000_000, 2),
            'centro': [-8.0476, -34.8770]
        }
        bairros_data.append(bairro_info)
    
    return bairros_data, geojson_data

_BAIRROS_DATA, _GEOJSON_DATA = _load_static_data()

def load_bairros_data() -> List[Dict[str, Any]]:
    return _BAIRROS_DATA

def get_bairros_geojson() -> Dict[str, Any]:
    return _GEOJSON_DATA