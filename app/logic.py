import math
from typing import Any, Dict, Optional

from pydantic import BaseModel, Field

from .services import DadosChuva, DadosNivelMar


class RiskConfig(BaseModel):
    """Configuração única para os parâmetros de severidade operacional do S.M.A.R."""

    # 1. Limiares heurísticos provisórios (escala de referência do protótipo)
    chuva_1h_moderado: float = Field(
        default=2.5, description="Limiar de chuva (1h) para nível moderado (mm)."
    )
    chuva_1h_alto: float = Field(
        default=10.0, description="Limiar de chuva (1h) para nível alto (mm)."
    )
    chuva_24h_moderado: float = Field(
        default=15.0, description="Limiar de chuva (24h) para nível moderado (mm)."
    )
    chuva_24h_alto: float = Field(
        default=30.0, description="Limiar de chuva (24h) para nível alto (mm)."
    )
    nivel_mar_moderado: float = Field(
        default=1.9, description="Limiar do nível do mar para nível moderado (m)."
    )
    nivel_mar_alto: float = Field(
        default=2.3, description="Limiar do nível do mar para nível alto (m)."
    )

    # 2. Pesos de importância para cada fator
    peso_chuva_1h: float = Field(
        default=0.50, description="Peso do fator de chuva na última hora."
    )
    peso_chuva_24h: float = Field(
        default=0.35, description="Peso do fator de chuva acumulada em 24h."
    )
    peso_nivel_mar: float = Field(
        default=0.15, description="Peso do fator do nível do mar."
    )

    # 3. Limiares de pontuação final para classificação operacional
    score_risco_alto: float = Field(
        default=70.0, description="Pontuação mínima para nível alto."
    )
    score_risco_moderado: float = Field(
        default=40.0, description="Pontuação mínima para nível moderado."
    )

    # 4. Regra de escalonamento pela maré (maré isolada não eleva o nível sem chuva)
    mare_eleva_risco_sozinha: bool = Field(
        default=False,
        description=(
            "Se False, a maré só entra no escalonamento quando há chuva "
            "ao menos moderada."
        ),
    )


# Instância global única da configuração de risco
current_risk_config = RiskConfig()
_estado_preset = {"nome": "oficial"}

# Dicionário mantido para compatibilidade com rotas da API (/api/config/presets)
PRESETS: Dict[str, Dict[str, Any]] = {
    "oficial": current_risk_config.model_dump()
}
PRESET_PADRAO = "oficial"


def aplicar_preset(nome: str) -> RiskConfig:
    """Mantido por compatibilidade com rotas da API."""
    return current_risk_config


def marcar_preset_personalizado() -> None:
    """Chamar quando a configuração for alterada manualmente."""
    _estado_preset["nome"] = "personalizado"


def nome_preset_ativo() -> str:
    return _estado_preset["nome"]


# ---------------------------------------------------------------------------
# Cálculo (modelo heurístico multicritério aditivo ponderado do S.M.A.R.)
# ---------------------------------------------------------------------------
def _calcular_pontuacao_fator(
    valor: float,
    limiar_moderado: float,
    limiar_alto: float,
    config: RiskConfig,
) -> float:
    """Calcula uma pontuação de 0 a 100 para um fator por trechos lineares."""
    if valor <= 0.0 or limiar_moderado <= 0.0:
        return 0.0
    if valor < limiar_moderado:
        return (valor / limiar_moderado) * config.score_risco_moderado
    if valor < limiar_alto:
        return config.score_risco_moderado + (
            (valor - limiar_moderado) / (limiar_alto - limiar_moderado)
        ) * (config.score_risco_alto - config.score_risco_moderado)
    if limiar_alto <= 0.0:
        return 100.0
    return min(
        config.score_risco_alto
        + ((valor - limiar_alto) / limiar_alto) * (100.0 - config.score_risco_alto),
        100.0,
    )


def calcular_risco_bairro(
    bairro_base: Dict[str, Any],
    dados_chuva: DadosChuva,
    dados_mar: DadosNivelMar,
    config: Optional[RiskConfig] = None,
) -> Dict[str, Any]:
    """
    Calcula o nível de severidade operacional e o escore para um bairro
    com base nos dados de chuva e nível do mar.
    """
    cfg = config or current_risk_config
    bairro_com_risco = bairro_base.copy()

    p1 = dados_chuva.precipitacao_1h
    p24 = dados_chuva.precipitacao_24h
    mar = dados_mar.nivel

    # 1. Pontuação individual por fator (0 a 100)
    score_chuva_1h = _calcular_pontuacao_fator(
        p1, cfg.chuva_1h_moderado, cfg.chuva_1h_alto, cfg
    )
    score_chuva_24h = _calcular_pontuacao_fator(
        p24, cfg.chuva_24h_moderado, cfg.chuva_24h_alto, cfg
    )
    score_nivel_mar = _calcular_pontuacao_fator(
        mar, cfg.nivel_mar_moderado, cfg.nivel_mar_alto, cfg
    )

    # 2. Pontuação climática ponderada
    score_final = (
        (score_chuva_1h * cfg.peso_chuva_1h)
        + (score_chuva_24h * cfg.peso_chuva_24h)
        + (score_nivel_mar * cfg.peso_nivel_mar)
    )

    # 3. Limiares individuais e salvaguarda de escalonamento
    chuva_alta = p1 >= cfg.chuva_1h_alto or p24 >= cfg.chuva_24h_alto
    chuva_moderada = p1 >= cfg.chuva_1h_moderado or p24 >= cfg.chuva_24h_moderado
    mare_alta = mar >= cfg.nivel_mar_alto
    mare_moderada = mar >= cfg.nivel_mar_moderado

    if not cfg.mare_eleva_risco_sozinha:
        mare_alta = mare_alta and chuva_moderada
        mare_moderada = mare_moderada and chuva_moderada

    nivel_risco_maximo = "BAIXO"
    if chuva_alta or mare_alta:
        nivel_risco_maximo = "ALTO"
    elif chuva_moderada or mare_moderada:
        nivel_risco_maximo = "MODERADO"

    fator_vulnerabilidade = max(float(bairro_base.get("vulnerabilidade", 1.0)), 0.0)
    score_ajustado = min(max(score_final * fator_vulnerabilidade, 0.0), 100.0)
    score_sem_regra = score_ajustado

    if score_ajustado >= cfg.score_risco_alto:
        nivel_risco = "ALTO"
    elif score_ajustado >= cfg.score_risco_moderado:
        nivel_risco = "MODERADO"
    else:
        nivel_risco = "BAIXO"
    nivel_por_score = nivel_risco

    if nivel_risco_maximo == "ALTO" and nivel_risco == "BAIXO":
        nivel_risco = "MODERADO"
        score_ajustado = max(score_ajustado, cfg.score_risco_moderado)
    elif nivel_risco_maximo == "ALTO":
        nivel_risco = "ALTO"
        score_ajustado = max(score_ajustado, cfg.score_risco_alto)
    elif nivel_risco_maximo == "MODERADO" and nivel_risco == "BAIXO":
        nivel_risco = "MODERADO"
        score_ajustado = max(score_ajustado, cfg.score_risco_moderado)

    # 4. Indicador numérico exibido na interface (escore operacional arredondado)
    sem_chuva = p1 == 0 and p24 == 0
    if p1 == 0 and p24 == 0 and mar == 0:
        prob_alagamento = 0
    elif not cfg.mare_eleva_risco_sozinha and sem_chuva:
        prob_alagamento = 0
    elif sem_chuva and 0 < mar < cfg.nivel_mar_moderado:
        prob_alagamento = 0
    else:
        prob_alagamento = math.ceil(score_ajustado)

    bairro_com_risco["nivel_risco"] = nivel_risco
    bairro_com_risco["probabilidade_alagamento"] = round(prob_alagamento, 2)
    bairro_com_risco["precipitacao_1h"] = p1
    bairro_com_risco["precipitacao_24h"] = p24
    bairro_com_risco["nivel_mar"] = mar
    bairro_com_risco["estacao_fonte"] = dados_chuva.estacao_fonte

    bairro_com_risco["detalhe_risco"] = {
        "score_chuva_1h": round(score_chuva_1h, 1),
        "score_chuva_24h": round(score_chuva_24h, 1),
        "score_nivel_mar": round(score_nivel_mar, 1),
        "score_ponderado": round(score_sem_regra, 1),
        "nivel_por_score": nivel_por_score,
        "nivel_final": nivel_risco,
        "elevado_por_regra": nivel_risco != nivel_por_score,
        "preset": nome_preset_ativo(),
    }

    if nivel_risco == "ALTO":
        bairro_com_risco["recomendacoes"] = [
            "Situação: muitas ocorrências em diferentes pontos da cidade, associadas ao agravamento das condições climáticas.",
            "Orientação: siga os avisos oficiais e evite deslocamentos.",
            "Se houver risco de inundação, deslizamento ou desabamento, procure um local seguro ou abrigo e acione a Defesa Civil do Recife pelo 0800 081 3400.",
            "Em área de morro, diante de alerta de chuva intensa, saia do imóvel e procure um local seguro.",
        ]
    elif nivel_risco == "MODERADO":
        bairro_com_risco["recomendacoes"] = [
            "Situação: ocorrências localizadas e alteração perceptível na rotina urbana por fatores climáticos.",
            "Orientação: acompanhe os canais oficiais; as equipes municipais estão atuando.",
            "Se sua área plana costuma alagar e houver alerta de chuva intensa, eleve móveis e pertences, proteja documentos em sacos plásticos fechados e feche os registros de água e gás.",
        ]
    else:
        bairro_com_risco["recomendacoes"] = [
            "Situação: normalidade ou mobilização, sem ocorrências significativas; pode haver previsão de mudança no tempo.",
            "Orientação: siga sua rotina e acompanhe os alertas e canais oficiais.",
            "Ajude a conservar as estruturas de drenagem e proteção; não descarte lixo nas encostas.",
        ]

    return bairro_com_risco