import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from app.logic import RiskConfig, calcular_risco_bairro
from app.main import gerar_chave_cache_dados
from app.services import DadosChuva, DadosNivelMar

bairro_padrao = {
    "id": 1,
    "nome": "Bairro Padrão",
    "vulnerabilidade": 1.0,
}

bairro_vulneravel = {
    "id": 2,
    "nome": "Bairro Vulnerável",
    "vulnerabilidade": 1.5,
}


def test_cenario_baixo_risco():
    dados_chuva = DadosChuva(precipitacao_1h=1.0, precipitacao_24h=5.0)
    dados_mar = DadosNivelMar(nivel=1.0)

    resultado = calcular_risco_bairro(bairro_padrao, dados_chuva, dados_mar)

    assert resultado["nivel_risco"] == "BAIXO"
    assert any("normalidade ou mobilização" in rec for rec in resultado["recomendacoes"])
    assert resultado["probabilidade_alagamento"] < 40


def test_fronteira_moderada_score_exato_40():
    dados_chuva = DadosChuva(precipitacao_1h=2.5, precipitacao_24h=15.0)
    dados_mar = DadosNivelMar(nivel=1.9)

    resultado = calcular_risco_bairro(bairro_padrao, dados_chuva, dados_mar)

    assert resultado["nivel_risco"] == "MODERADO"
    assert resultado["probabilidade_alagamento"] == 40


def test_fronteira_alta_score_exato_70():
    dados_chuva = DadosChuva(precipitacao_1h=10.0, precipitacao_24h=30.0)
    dados_mar = DadosNivelMar(nivel=2.3)

    resultado = calcular_risco_bairro(bairro_padrao, dados_chuva, dados_mar)

    assert resultado["nivel_risco"] == "ALTO"
    assert resultado["probabilidade_alagamento"] == 70


def test_mare_alta_sem_chuva_nao_eleva_probabilidade():
    dados_chuva = DadosChuva(precipitacao_1h=0.0, precipitacao_24h=0.0)
    dados_mar = DadosNivelMar(nivel=2.3)

    resultado = calcular_risco_bairro(bairro_padrao, dados_chuva, dados_mar)

    assert resultado["nivel_risco"] == "BAIXO"
    assert resultado["probabilidade_alagamento"] == 0


def test_cenario_risco_moderado_chuva_1h():
    dados_chuva = DadosChuva(precipitacao_1h=7.0, precipitacao_24h=20.0)
    dados_mar = DadosNivelMar(nivel=1.0)

    resultado = calcular_risco_bairro(bairro_padrao, dados_chuva, dados_mar)

    assert resultado["nivel_risco"] == "MODERADO"
    assert any("ocorrências localizadas" in rec for rec in resultado["recomendacoes"])
    assert any("registros de água e gás" in rec for rec in resultado["recomendacoes"])
    assert 40 <= resultado["probabilidade_alagamento"] < 70


def test_cenario_risco_alto_combinacao():
    dados_chuva = DadosChuva(precipitacao_1h=10.0, precipitacao_24h=80.0)
    dados_mar = DadosNivelMar(nivel=2.3)

    resultado = calcular_risco_bairro(bairro_padrao, dados_chuva, dados_mar)

    assert resultado["nivel_risco"] == "ALTO"
    assert any("evite deslocamentos" in rec for rec in resultado["recomendacoes"])
    assert any("0800 081 3400" in rec for rec in resultado["recomendacoes"])
    assert resultado["probabilidade_alagamento"] >= 70


def test_cenario_risco_alto_por_vulnerabilidade():
    dados_chuva = DadosChuva(precipitacao_1h=12.0, precipitacao_24h=50.0)
    dados_mar = DadosNivelMar(nivel=2.0)

    resultado = calcular_risco_bairro(bairro_vulneravel, dados_chuva, dados_mar)

    assert resultado["nivel_risco"] == "ALTO"
    assert resultado["probabilidade_alagamento"] >= 70


def test_salvaguarda_chuva_alta_isolada_piso_moderado():
    """Alinhado ao TCC: limiar alto isolado com escore abaixo de 70 promove ao mínimo para MODERADO."""
    cfg = RiskConfig(peso_chuva_1h=0.20, peso_chuva_24h=0.10, peso_nivel_mar=0.70)
    dados_chuva = DadosChuva(precipitacao_1h=10.0, precipitacao_24h=0.0)
    dados_mar = DadosNivelMar(nivel=0.0)

    resultado = calcular_risco_bairro(bairro_padrao, dados_chuva, dados_mar, cfg)

    assert resultado["nivel_risco"] == "MODERADO"
    assert resultado["probabilidade_alagamento"] >= 40


def test_sem_chuva_e_mare_baixa():
    dados_chuva = DadosChuva(precipitacao_1h=0.0, precipitacao_24h=0.0)
    dados_mar = DadosNivelMar(nivel=0.5)

    resultado = calcular_risco_bairro(bairro_padrao, dados_chuva, dados_mar)

    assert resultado["nivel_risco"] == "BAIXO"
    assert resultado["probabilidade_alagamento"] == 0


def test_dados_de_saida_consistentes():
    dados_chuva = DadosChuva(precipitacao_1h=1.0, precipitacao_24h=5.0, estacao_fonte="Teste")
    dados_mar = DadosNivelMar(nivel=1.0)

    resultado = calcular_risco_bairro(bairro_padrao, dados_chuva, dados_mar)

    campos_esperados = [
        "id", "nome", "vulnerabilidade", "nivel_risco", "probabilidade_alagamento",
        "precipitacao_1h", "precipitacao_24h", "nivel_mar", "estacao_fonte", "recomendacoes",
    ]
    for campo in campos_esperados:
        assert campo in resultado


def test_gerar_chave_cache_dados_ignora_ordem_estacoes():
    estacoes_a = {
        "e1": {"nome": "APAC 1", "latitude": -8.05, "longitude": -34.90, "precipitacao_24h": 30.0, "precipitacao_1h": 4.0},
        "e2": {"nome": "APAC 2", "latitude": -8.02, "longitude": -34.88, "precipitacao_24h": 12.0, "precipitacao_1h": 2.0},
    }
    estacoes_b = {
        "e2": {"nome": "APAC 2", "latitude": -8.02, "longitude": -34.88, "precipitacao_24h": 12.0, "precipitacao_1h": 2.0},
        "e1": {"nome": "APAC 1", "latitude": -8.05, "longitude": -34.90, "precipitacao_24h": 30.0, "precipitacao_1h": 4.0},
    }

    assert gerar_chave_cache_dados(estacoes_a, estacoes_a) == gerar_chave_cache_dados(estacoes_b, estacoes_b)
