import unicodedata
import re
from math import radians, sin, cos, sqrt, atan2

def normalize_text(text: str) -> str:
    """Remove acentos, converte para minúsculas e remove caracteres não alfanuméricos."""
    s = unicodedata.normalize('NFKD', text.lower()).encode('ascii', 'ignore').decode('utf-8')
    s = re.sub(r'[^a-z0-9\s]', '', s)
    return s.strip()

def haversine_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Calcula a distância em km entre dois pontos (lat/lon) usando a fórmula de Haversine."""
    R = 6371.0  # Raio da Terra em km
    dlat, dlon = radians(lat2 - lat1), radians(lon2 - lon1)
    a = sin(dlat / 2)**2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlon / 2)**2
    return R * 2 * atan2(sqrt(a), sqrt(1 - a))