from typing import Dict, Any, Optional
from .services import DadosChuva, DadosNivelMar
import math
import os
from pydantic import BaseModel, Field


class RiskConfig(BaseModel):
    """Classe de configuração para os parâmetros do cálculo de risco.

    Os valores padrão abaixo são os do TCC (preset "tcc"). O preset "calibrado" (mais abaixo)
    troca apenas VALORES de parâmetros; a fórmula é a mesma nos dois.
    """
    # 1. Limiares para cada fator (chuva em mm, mar em m)
    chuva_1h_moderado: float = Field(default=5.0, description="Limiar de chuva (1h) para risco moderado (mm).")
    chuva_1h_alto: float = Field(default=15.0, description="Limiar de chuva (1h) para risco alto (mm).")
    chuva_24h_moderado: float = Field(default=25.0, description="Limiar de chuva (24h) para risco moderado (mm).")
    chuva_24h_alto: float = Field(default=70.0, description="Limiar de chuva (24h) para risco alto (mm).")
    nivel_mar_moderado: float = Field(default=1.8, description="Limiar do nível do mar para risco moderado (m).")
    nivel_mar_alto: float = Field(default=2.2, description="Limiar do nível do mar para risco alto (m).")

    # 2. Pesos de importância para cada fator
    peso_chuva_1h: float = Field(default=0.5, description="Peso do fator de chuva na última hora.")
    peso_chuva_24h: float = Field(default=0.3, description="Peso do fator de chuva acumulada em 24h.")
    peso_nivel_mar: float = Field(default=0.2, description="Peso do fator do nível do mar.")

    # 3. Limiares de pontuação final para classificação do risco
    score_risco_alto: float = Field(default=70.0, description="Pontuação mínima para risco alto.")
    score_risco_moderado: float = Field(default=40.0, description="Pontuação mínima para risco moderado.")

    # 4. Regra de escalonamento pela maré.
    #    True  = comportamento original do TCC: maré acima do limiar eleva o nível de risco sozinha.
    #    False = a maré só eleva o nível quando também há chuva pelo menos moderada (ela agrava o
    #            alagamento ao travar a drenagem, mas sozinha não alaga).
    mare_eleva_risco_sozinha: bool = Field(
        default=True,
        description="Se False, a maré só eleva o nível de risco quando a chuva é pelo menos moderada."
    )


# ---------------------------------------------------------------------------
# Presets
# ---------------------------------------------------------------------------
# "tcc": exatamente os valores originais do trabalho (reprodutível).
PRESET_TCC: Dict[str, Any] = dict(
    chuva_1h_moderado=5.0, chuva_1h_alto=15.0,
    chuva_24h_moderado=25.0, chuva_24h_alto=70.0,
    nivel_mar_moderado=1.8, nivel_mar_alto=2.2,
    peso_chuva_1h=0.5, peso_chuva_24h=0.3, peso_nivel_mar=0.2,
    score_risco_alto=70.0, score_risco_moderado=40.0,
    mare_eleva_risco_sozinha=True,
)

# "calibrado": mesmos cálculos, parâmetros ajustados a referências reais de Recife.
#  - chuva_1h_alto = 27,5 mm  = 50% do limiar de TR 2 anos / 1 h para Recife (55 mm), estudo Cemaden/UFPE (2026):
#    com esse percentual, 72 de 89 alertas coincidiram com ocorrências. Com alto = 27,5 mm, a pontuação
#    chega a 100 exatamente em 55 mm (o próprio limiar de TR 2 anos).
#  - chuva_24h: eventos com alagamentos e estágio de Atenção/Alerta na cidade ficaram entre ~58 e ~106 mm
#    (APAC/COP, 2025-2026); >150 mm levou ao Alerta Máximo. alto = 80 mm chega a 100 pontos em 160 mm.
#  - maré: alagamentos com chuva ocorreram com picos de 1,95 a 2,11 m; a maré passa a agravar, não a causar.
#  - pesos: chuva intensa de curta duração domina; 24 h indica saturação/cheia dos rios; maré é agravante.
# ATENÇÃO: valores de moderado (1h e 24h) e de maré são estimativas a validar com dados rotulados
# (ver calibrar_risco.py).
PRESET_CALIBRADO: Dict[str, Any] = dict(
    chuva_1h_moderado=15.0, chuva_1h_alto=27.5,
    chuva_24h_moderado=50.0, chuva_24h_alto=80.0,
    nivel_mar_moderado=1.9, nivel_mar_alto=2.3,
    peso_chuva_1h=0.50, peso_chuva_24h=0.35, peso_nivel_mar=0.15,
    score_risco_alto=70.0, score_risco_moderado=40.0,
    mare_eleva_risco_sozinha=False,
)

PRESETS: Dict[str, Dict[str, Any]] = {"tcc": PRESET_TCC, "calibrado": PRESET_CALIBRADO}
PRESET_PADRAO = "calibrado"


def _preset_inicial() -> str:
    """Preset inicial: variável de ambiente RISK_PRESET ('tcc' ou 'calibrado'); senão o padrão."""
    nome = os.getenv("RISK_PRESET", PRESET_PADRAO).strip().lower()
    return nome if nome in PRESETS else PRESET_PADRAO


# Instância global da configuração de risco, que pode ser atualizada em tempo real.
current_risk_config = RiskConfig(**PRESETS[_preset_inicial()])
_estado_preset = {"nome": _preset_inicial()}


def aplicar_preset(nome: str) -> RiskConfig:
    """Aplica um preset à configuração global. Levanta KeyError se o nome não existir."""
    chave = nome.strip().lower()
    if chave not in PRESETS:
        raise KeyError(chave)
    for campo, valor in PRESETS[chave].items():
        setattr(current_risk_config, campo, valor)
    _estado_preset["nome"] = chave
    return current_risk_config


def marcar_preset_personalizado() -> None:
    """Chamar quando a configuração for alterada manualmente (PUT /api/config/risk)."""
    _estado_preset["nome"] = "personalizado"


def nome_preset_ativo() -> str:
    return _estado_preset["nome"]


# ---------------------------------------------------------------------------
# Cálculo (mesma fórmula do TCC)
# ---------------------------------------------------------------------------
def _calcular_pontuacao_fator(valor: float, limiar_moderado: float, limiar_alto: float, config: RiskConfig) -> float:
    """Calcula uma pontuação de 0 a 100 para um fator de risco."""
    if valor < limiar_moderado:
        # Mapeia linearmente o valor de 0 até o limiar moderado para uma pontuação de 0 a 40
        return (valor / limiar_moderado) * config.score_risco_moderado if limiar_moderado > 0 else 0
    elif valor < limiar_alto:
        # Mapeia linearmente entre o limiar moderado e alto para uma pontuação de 40 a 70
        return config.score_risco_moderado + ((valor - limiar_moderado) / (limiar_alto - limiar_moderado)) * (config.score_risco_alto - config.score_risco_moderado)
    else:
        # Valores acima do limiar alto aumentam a pontuação, com um teto em 100
        return min(config.score_risco_alto + ((valor - limiar_alto) / limiar_alto) * (100 - config.score_risco_alto), 100)


def calcular_risco_bairro(bairro_base: Dict[str, Any], dados_chuva: DadosChuva, dados_mar: DadosNivelMar, config: Optional[RiskConfig] = None) -> Dict[str, Any]:
    """
    Calcula o nível de risco para um bairro com base nos dados de chuva e nível do mar.

    Args:
        bairro_base: Informações básicas do bairro
        dados_chuva: Dados de chuva do bairro
        dados_mar: Dados do nível do mar
        config: Configuração opcional para o cálculo de risco. Se não for fornecida, usa os valores padrão.

    Returns:
        Dict[str, Any]: Informações do bairro com o nível de risco calculado
    """
    # Se nenhuma configuração for passada, usa a instância global.
    if config is None:
        config = current_risk_config

    # Copiar as informações base do bairro
    bairro_com_risco = bairro_base.copy()

    p1 = dados_chuva.precipitacao_1h
    p24 = dados_chuva.precipitacao_24h
    mar = dados_mar.nivel

    # 1. Calcular a pontuação para cada fator de risco individualmente
    score_chuva_1h = _calcular_pontuacao_fator(p1, config.chuva_1h_moderado, config.chuva_1h_alto, config)
    score_chuva_24h = _calcular_pontuacao_fator(p24, config.chuva_24h_moderado, config.chuva_24h_alto, config)
    score_nivel_mar = _calcular_pontuacao_fator(mar, config.nivel_mar_moderado, config.nivel_mar_alto, config)

    # 2. Calcular a pontuação de risco baseada nos fatores climáticos
    score_final = (
        (score_chuva_1h * config.peso_chuva_1h) +
        (score_chuva_24h * config.peso_chuva_24h) +
        (score_nivel_mar * config.peso_nivel_mar)
    )

    # 3. Determinar o nível de risco máximo pelos limiares individuais
    #    Se qualquer fator for ALTO, o risco será pelo menos ALTO
    #    Se qualquer fator for MODERADO, o risco será pelo menos MODERADO
    chuva_alta = p1 >= config.chuva_1h_alto or p24 >= config.chuva_24h_alto
    chuva_moderada = p1 >= config.chuva_1h_moderado or p24 >= config.chuva_24h_moderado
    mare_alta = mar >= config.nivel_mar_alto
    mare_moderada = mar >= config.nivel_mar_moderado

    if not config.mare_eleva_risco_sozinha:
        # A maré só entra na regra de escalonamento quando há chuva pelo menos moderada
        mare_alta = mare_alta and chuva_moderada
        mare_moderada = mare_moderada and chuva_moderada

    nivel_risco_maximo = "BAIXO"
    if chuva_alta or mare_alta:
        nivel_risco_maximo = "ALTO"
    elif chuva_moderada or mare_moderada:
        nivel_risco_maximo = "MODERADO"

    # Combinar o risco máximo com o score médio ponderado
    fator_vulnerabilidade = bairro_base.get("vulnerabilidade", 1.0)
    score_ajustado = min(score_final * fator_vulnerabilidade, 100)  # Garante que o score não passe de 100
    score_sem_regra = score_ajustado

    # Determinar o nível de risco final
    if score_ajustado >= config.score_risco_alto:
        nivel_risco = "ALTO"
    elif score_ajustado >= config.score_risco_moderado:
        nivel_risco = "MODERADO"
    else:
        nivel_risco = "BAIXO"
    nivel_por_score = nivel_risco

    # Elevar o nível de risco se houver fatores de risco significativos
    if nivel_risco_maximo == "ALTO" and nivel_risco == "BAIXO":
        nivel_risco = "MODERADO"
        # Garantir que a probabilidade reflita o risco moderado
        score_ajustado = max(score_ajustado, config.score_risco_moderado)
    elif nivel_risco_maximo == "ALTO":
        nivel_risco = "ALTO"
        # Garantir que a probabilidade reflita o risco alto
        score_ajustado = max(score_ajustado, config.score_risco_alto)
    elif nivel_risco_maximo == "MODERADO" and nivel_risco == "BAIXO":
        nivel_risco = "MODERADO"
        # Garantir que a probabilidade reflita o risco moderado
        score_ajustado = max(score_ajustado, config.score_risco_moderado)

    # 4. Calcular a probabilidade de alagamento
    #    Se todos os fatores forem zero, a probabilidade deve ser zero
    sem_chuva = (p1 == 0 and p24 == 0)
    if p1 == 0 and p24 == 0 and mar == 0:
        prob_alagamento = 0
    elif not config.mare_eleva_risco_sozinha and sem_chuva:
        # Sem chuva medida não há alagamento por drenagem: só a maré não gera probabilidade
        prob_alagamento = 0
    else:
        # Se a maré for baixa mas com valor > 0, ajustar a probabilidade
        if sem_chuva and 0 < mar < config.nivel_mar_moderado:
            prob_alagamento = 0
        else:
            prob_alagamento = math.ceil(score_ajustado)

    bairro_com_risco["nivel_risco"] = nivel_risco
    bairro_com_risco["probabilidade_alagamento"] = round(prob_alagamento, 2)
    # Adicionar dados brutos para exibição no frontend
    bairro_com_risco["precipitacao_1h"] = p1
    bairro_com_risco["precipitacao_24h"] = p24
    bairro_com_risco["nivel_mar"] = mar
    bairro_com_risco["estacao_fonte"] = dados_chuva.estacao_fonte

    # Detalhe do cálculo (transparência: de onde veio o nível e a pontuação)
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

    # Adicionar recomendações baseadas no nível de risco
    if nivel_risco == "ALTO":
        bairro_com_risco["recomendacoes"] = [
            "Evite sair de casa, especialmente em áreas baixas",
            "Mantenha-se informado sobre atualizações",
            "Tenha um kit de emergência disponível",
            "Evite passar por túneis e vias de trânsito rápido"
        ]
    elif nivel_risco == "MODERADO":
        bairro_com_risco["recomendacoes"] = [
            "Fique atento às condições climáticas",
            "Evite áreas propensas a alagamentos",
            "Dirija com cuidado e reduza a velocidade",
            "Mantenha o celular carregado para emergências"
        ]
    else:
        bairro_com_risco["recomendacoes"] = [
            "Condições normais, mas fique atento",
            "Mantenha o hábito de verificar previsões",
            "Informe-se sobre rotas alternativas"
        ]

    return bairro_com_risco