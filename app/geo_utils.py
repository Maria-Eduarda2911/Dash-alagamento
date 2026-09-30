import os
import json
import pandas as pd
from typing import List, Dict, Any

def _load_static_data():
    base_dir = os.path.dirname(__file__)
    root_dir = os.path.abspath(os.path.join(base_dir, ".."))
    
    possible_paths = [
        os.path.join(root_dir, "bairro.geojson"),
        os.path.join(root_dir, "bairros.geojson"),
        os.path.join(base_dir, "bairro.geojson"),
        os.path.join(base_dir, "bairros.geojson"),
    ]
    
    geojson_path = None
    for path in possible_paths:
        if os.path.exists(path):
            geojson_path = path
            break

    if not geojson_path:
        raise FileNotFoundError("GeoJSON não encontrado.")

    with open(geojson_path, "r", encoding="utf-8") as f:
        geojson_data = json.load(f)

    csv_path = os.path.join(root_dir, "bairros.csv")
    if not os.path.exists(csv_path):
        csv_path = os.path.join(base_dir, "bairros.csv")

    bairros_csv = pd.DataFrame()
    if os.path.exists(csv_path):
        bairros_csv = pd.read_csv(csv_path)

    bairros_data = []
    
    for idx, feature in enumerate(geojson_data.get("features", [])):
        props = feature.setdefault("properties", {})
        geom = feature.get("geometry", {})
        coords = geom.get("coordinates", [])
        
        # --- CÁLCULO DO CENTROIDE REAL DO POLÍGONO ---
        centroide = [-8.0476, -34.8770]
        try:
            tipo = geom.get("type")
            ring = []
            if tipo == "Polygon" and coords:
                ring = coords[0]
            elif tipo == "MultiPolygon" and coords and coords[0]:
                ring = coords[0][0]
                
            if ring:
                lats = [c[1] for c in ring]
                lons = [c[0] for c in ring]
                centroide = [sum(lats) / len(lats), sum(lons) / len(lons)]
        except Exception:
            pass
        # --------------------------------------------
        
        bairro_cod = int(
            props.get('CBAIRRCODI') or 
            props.get('OBJECTID') or 
            props.get('bairro_cod') or 
            idx + 1
        )
        
        bairro_nom = (
            props.get('EBAIRRNOME') or 
            props.get('EBAIRRNOMEOF') or 
            props.get('nome') or 
            props.get('NOME') or 
            f"Bairro {bairro_cod}"
        )

        nome_formatado = str(bairro_nom).strip().title()
        
        props['bairro_cod'] = bairro_cod
        props['bairro_nom'] = nome_formatado
        props['nome'] = nome_formatado
        props['id'] = bairro_cod

        rpa = int(props.get('CRPAAACODI') or props.get('rpa') or 1)
        props['rpa'] = rpa

        vulnerabilidade = 1.0
        if not bairros_csv.empty:
            match = bairros_csv[bairros_csv.get('bairro_cod', bairros_csv.get('id')) == bairro_cod]
            if not match.empty:
                vulnerabilidade = float(match.iloc[0].get('vulnerabilidade', 1.0))

        area_shape = props.get('DB2GSE.ST_Area(SHAPE)') or props.get('area_km2') or 2000000
        if isinstance(area_shape, (int, float)) and area_shape > 1000:
            area_km2 = round(float(area_shape) / 1_000_000, 2)
        else:
            area_km2 = float(area_shape)

        bairro_info = {
            'id': bairro_cod,
            'nome': nome_formatado,
            'rpa': rpa,
            'microrregiao': int(props.get('CMICROCODI') or props.get('microrregi', 1)),
            'nome_normalizado': nome_formatado.lower(),
            'vulnerabilidade': vulnerabilidade,
            'area_km2': area_km2,
            'centro': centroide  # <-- Usa o centroide calculado individualmente
        }
        bairros_data.append(bairro_info)
    
    return bairros_data, geojson_data

_BAIRROS_DATA, _GEOJSON_DATA = _load_static_data()

def load_bairros_data() -> List[Dict[str, Any]]:
    return _BAIRROS_DATA

def get_bairros_geojson() -> Dict[str, Any]:
    return _GEOJSON_DATA