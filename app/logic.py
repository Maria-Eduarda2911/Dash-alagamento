from typing import Dict, Any, Optional
from .services import DadosChuva, DadosNivelMar
import math
from pydantic import BaseModel, Field

class RiskConfig(BaseModel):
    """Classe de configuração para os parâmetros do cálculo de risco."""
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

# Instância global da configuração de risco, que pode ser atualizada em tempo real.
current_risk_config = RiskConfig()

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
    
    # 1. Calcular a pontuação para cada fator de risco individualmente
    score_chuva_1h = _calcular_pontuacao_fator(dados_chuva.precipitacao_1h, config.chuva_1h_moderado, config.chuva_1h_alto, config)
    score_chuva_24h = _calcular_pontuacao_fator(dados_chuva.precipitacao_24h, config.chuva_24h_moderado, config.chuva_24h_alto, config)
    score_nivel_mar = _calcular_pontuacao_fator(dados_mar.nivel, config.nivel_mar_moderado, config.nivel_mar_alto, config)
    
    # 2. Calcular a pontuação de risco baseada nos fatores climáticos
    score_final = (
        (score_chuva_1h * config.peso_chuva_1h) +
        (score_chuva_24h * config.peso_chuva_24h) +
        (score_nivel_mar * config.peso_nivel_mar)
    )
    
    # 3. Determinar o nível de risco com base nas pontuações individuais e na pontuação média
    #    Se qualquer fator for ALTO, o risco será pelo menos MODERADO
    #    Se qualquer fator for ALTO e outro for MODERADO ou ALTO, o risco será ALTO
    #    Se qualquer fator for MODERADO, o risco será pelo menos MODERADO
    nivel_risco_maximo = "BAIXO"
    
    # Verificar os limiares individuais para determinar o risco máximo
    if (dados_chuva.precipitacao_1h >= config.chuva_1h_alto or 
        dados_chuva.precipitacao_24h >= config.chuva_24h_alto or 
        dados_mar.nivel >= config.nivel_mar_alto):
        nivel_risco_maximo = "ALTO"
    elif (dados_chuva.precipitacao_1h >= config.chuva_1h_moderado or 
          dados_chuva.precipitacao_24h >= config.chuva_24h_moderado or 
          dados_mar.nivel >= config.nivel_mar_moderado):
        nivel_risco_maximo = "MODERADO"
    
    # Combinar o risco máximo com o score médio ponderado
    fator_vulnerabilidade = bairro_base.get("vulnerabilidade", 1.0)
    score_ajustado = min(score_final * fator_vulnerabilidade, 100) # Garante que o score não passe de 100
    
    # Determinar o nível de risco final
    if score_ajustado >= config.score_risco_alto:
        nivel_risco = "ALTO"
    elif score_ajustado >= config.score_risco_moderado:
        nivel_risco = "MODERADO"
    else:
        nivel_risco = "BAIXO"
    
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
    if (dados_chuva.precipitacao_1h == 0 and 
        dados_chuva.precipitacao_24h == 0 and 
        dados_mar.nivel == 0):
        prob_alagamento = 0
    else:
        # Se a maré for baixa mas com valor > 0, ajustar a probabilidade
        if (dados_chuva.precipitacao_1h == 0 and 
            dados_chuva.precipitacao_24h == 0 and 
            0 < dados_mar.nivel < config.nivel_mar_moderado):
            prob_alagamento = 0
        else:
            prob_alagamento = math.ceil(score_ajustado)
    
    bairro_com_risco["nivel_risco"] = nivel_risco
    bairro_com_risco["probabilidade_alagamento"] = round(prob_alagamento, 2)
    # Adicionar dados brutos para exibição no frontend
    bairro_com_risco["precipitacao_1h"] = dados_chuva.precipitacao_1h
    bairro_com_risco["precipitacao_24h"] = dados_chuva.precipitacao_24h
    bairro_com_risco["nivel_mar"] = dados_mar.nivel
    bairro_com_risco["estacao_fonte"] = dados_chuva.estacao_fonte
    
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