"""
Histórico de chuva dos últimos 5 dias, sem armazenar nada.

A APAC (/precipitacao_acumulada) informa, para cada estação, a chuva acumulada nas últimas
24, 48, 72, 96 e 120 horas. Subtraindo um acumulado do anterior obtemos a chuva de cada
"janela" de 24 h:

    janela 0 = 0 a 24 h atrás      (o "dia atual": últimas 24 h)
    janela 1 = 24 a 48 h atrás
    janela 2 = 48 a 72 h atrás
    janela 3 = 72 a 96 h atrás
    janela 4 = 96 a 120 h atrás

São janelas móveis de 24 h (não dias de calendário) e, no máximo, 120 h de histórico.
Este módulo só usa a biblioteca padrão para poder ser testado isoladamente.
"""
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Sequence

N_JANELAS = 5


def calcular_janelas_24h(acumulados: Sequence[Optional[float]]) -> List[Optional[float]]:
    """
    acumulados = [24h, 48h, 72h, 96h, 120h] (None quando a estação não informou).
    Retorna a chuva de cada janela de 24 h. Uma janela vira None se algum dos dois
    acumulados usados na subtração faltar, ou se o resultado for negativo (dado inconsistente).
    """
    janelas: List[Optional[float]] = []
    for k in range(N_JANELAS):
        atual = acumulados[k] if k < len(acumulados) else None
        if k == 0:
            janelas.append(atual)
            continue
        anterior = acumulados[k - 1] if k - 1 < len(acumulados) else None
        if atual is None or anterior is None:
            janelas.append(None)
            continue
        dif = round(atual - anterior, 2)
        if dif < -0.05:
            janelas.append(None)      # o acumulado maior não pode ser menor que o menor
        else:
            janelas.append(max(dif, 0.0))
    return janelas


def _rotulo(k: int) -> str:
    return "Hoje (ultimas 24 h)" if k == 0 else f"{24 * k} a {24 * (k + 1)} h atras"


def resumir_janelas(
    bairros: List[Dict[str, Any]],
    limiar_moderado: float,
    limiar_alto: float,
    agora: datetime,
) -> List[Dict[str, Any]]:
    """
    Resume, para cada janela, a chuva entre os bairros: média, máximo (e qual bairro),
    quantos ficaram acima dos limiares de 24 h e quantos bairros tiveram dado.
    """
    resumo: List[Dict[str, Any]] = []
    for k in range(N_JANELAS):
        valores = []
        for b in bairros:
            hist = b.get("historico_chuva") or []
            v = hist[k] if k < len(hist) else None
            if v is not None:
                valores.append((v, b.get("nome", "")))

        if valores:
            soma = sum(v for v, _ in valores)
            maior_v, maior_nome = max(valores, key=lambda x: x[0])
            media = round(soma / len(valores), 1)
            maximo = round(maior_v, 1)
            n_mod = sum(1 for v, _ in valores if v >= limiar_moderado)
            n_alto = sum(1 for v, _ in valores if v >= limiar_alto)
        else:
            media = maximo = maior_nome = None
            n_mod = n_alto = None

        resumo.append({
            "indice": k,
            "rotulo": _rotulo(k),
            "inicio": (agora - timedelta(hours=24 * (k + 1))).isoformat(),
            "fim": (agora - timedelta(hours=24 * k)).isoformat(),
            "chuva_media_mm": media,
            "chuva_max_mm": maximo,
            "bairro_chuva_max": maior_nome,
            "bairros_moderado": n_mod,
            "bairros_alto": n_alto,
            "bairros_com_dado": len(valores),
            "total_bairros": len(bairros),
        })
    return resumo
