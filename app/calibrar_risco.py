"""
Calibra os parâmetros do cálculo de risco contra alagamentos REAIS.

A fórmula do TCC não é alterada: o script só procura VALORES de limiares e pesos
que melhor separam "houve alagamento" de "não houve".

Uso (na raiz do projeto, onde fica a pasta app/):
    python calibrar_risco.py dados.csv
    python calibrar_risco.py dados.csv --iteracoes 5000 --beta 2 --nivel-min moderado

Formato do CSV (uma linha por observação: um bairro/local em um instante):
    chuva_1h,chuva_24h,nivel_mar,alagou[,vulnerabilidade]
    12.4,38.0,2.05,1
    0.0,4.2,2.41,0
    ...
  - chuva_1h / chuva_24h: mm medidos nas estações próximas (os mesmos que o painel usa).
  - nivel_mar: metros, na mesma referência da API /mare da APAC.
  - alagou: 1 se houve ocorrência de alagamento registrada, 0 se não houve.
  - vulnerabilidade: opcional (padrão 1.0).

IMPORTANTE: precisa de exemplos dos DOIS tipos (com e sem alagamento). Dias sem chuva e sem
ocorrência contam tanto quanto os dias de evento; sem eles o resultado fica enviesado.
"""
import argparse
import csv
import random
import sys

from app.logic import RiskConfig, calcular_risco_bairro, PRESETS
from app.services import DadosChuva, DadosNivelMar

NIVEIS = {"BAIXO": 0, "MODERADO": 1, "ALTO": 2}


def carregar(caminho):
    linhas = []
    with open(caminho, newline="", encoding="utf-8") as f:
        leitor = csv.DictReader(f)
        obrigatorias = {"chuva_1h", "chuva_24h", "nivel_mar", "alagou"}
        faltando = obrigatorias - set(leitor.fieldnames or [])
        if faltando:
            sys.exit(f"CSV sem as colunas: {', '.join(sorted(faltando))}")
        for numero, l in enumerate(leitor, start=2):
            try:
                linhas.append({
                    "c1": float(str(l["chuva_1h"]).replace(",", ".")),
                    "c24": float(str(l["chuva_24h"]).replace(",", ".")),
                    "mar": float(str(l["nivel_mar"]).replace(",", ".")),
                    "alagou": 1 if float(str(l["alagou"]).replace(",", ".")) >= 1 else 0,
                    "vuln": float(str(l.get("vulnerabilidade") or 1.0).replace(",", ".")),
                })
            except ValueError:
                print(f"  linha {numero} ignorada (valor inválido)")
    return linhas


def preve_alerta(cfg, linha, nivel_min):
    r = calcular_risco_bairro(
        {"vulnerabilidade": linha["vuln"]},
        DadosChuva(precipitacao_1h=linha["c1"], precipitacao_24h=linha["c24"]),
        DadosNivelMar(nivel=linha["mar"]),
        cfg,
    )
    return NIVEIS[r["nivel_risco"]] >= nivel_min


def metricas(cfg, linhas, nivel_min, beta):
    tp = fp = fn = tn = 0
    for l in linhas:
        previsto = preve_alerta(cfg, l, nivel_min)
        if previsto and l["alagou"]:
            tp += 1
        elif previsto and not l["alagou"]:
            fp += 1
        elif not previsto and l["alagou"]:
            fn += 1
        else:
            tn += 1
    precisao = tp / (tp + fp) if (tp + fp) else 0.0
    recall = tp / (tp + fn) if (tp + fn) else 0.0
    b2 = beta ** 2
    f = (1 + b2) * precisao * recall / (b2 * precisao + recall) if (precisao + recall) else 0.0
    alarme_falso = fp / (fp + tn) if (fp + tn) else 0.0
    return {"tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "precisao": precisao, "recall": recall, "f": f, "alarme_falso": alarme_falso}


def sortear(rng):
    """Sorteia um conjunto de parâmetros em faixas plausíveis para Recife."""
    c1_alto = rng.choice([20, 25, 27.5, 30, 35, 45, 55])
    c1_mod = round(c1_alto * rng.choice([0.3, 0.4, 0.5, 0.6, 0.7]), 1)
    c24_alto = rng.choice([50, 60, 70, 80, 90, 100, 120])
    c24_mod = round(c24_alto * rng.choice([0.4, 0.5, 0.6, 0.7]), 1)
    mar_mod = rng.choice([1.7, 1.8, 1.9, 2.0, 2.1])
    mar_alto = round(mar_mod + rng.choice([0.2, 0.3, 0.4]), 2)
    w_mar = rng.choice([0.05, 0.10, 0.15, 0.20])
    w1 = rng.choice([0.40, 0.45, 0.50, 0.55, 0.60])
    w24 = round(1 - w1 - w_mar, 2)
    if w24 < 0.10:
        return sortear(rng)
    return dict(
        chuva_1h_moderado=c1_mod, chuva_1h_alto=c1_alto,
        chuva_24h_moderado=c24_mod, chuva_24h_alto=c24_alto,
        nivel_mar_moderado=mar_mod, nivel_mar_alto=mar_alto,
        peso_chuva_1h=w1, peso_chuva_24h=w24, peso_nivel_mar=w_mar,
        score_risco_alto=70.0, score_risco_moderado=40.0,
        mare_eleva_risco_sozinha=rng.choice([True, False]),
    )


def mostrar(rotulo, m):
    print(f"  {rotulo:22} precisão {m['precisao']:.2f} | recall {m['recall']:.2f} | "
          f"F {m['f']:.2f} | alarmes falsos {m['alarme_falso']:.2f} "
          f"(acertos {m['tp']}, falsos {m['fp']}, perdidos {m['fn']}, corretos sem alerta {m['tn']})")


def main():
    ap = argparse.ArgumentParser(description="Calibra limiares e pesos do risco contra alagamentos reais.")
    ap.add_argument("csv", help="arquivo CSV com as observações")
    ap.add_argument("--iteracoes", type=int, default=3000, help="quantos conjuntos de parâmetros testar")
    ap.add_argument("--beta", type=float, default=1.0,
                    help="peso do recall no F-beta: 1 equilibra; 2 pune mais alarmes perdidos (recomendado para alerta)")
    ap.add_argument("--nivel-min", choices=["moderado", "alto"], default="moderado",
                    help="a partir de qual nível o sistema conta como 'alerta emitido'")
    ap.add_argument("--semente", type=int, default=42)
    args = ap.parse_args()

    nivel_min = NIVEIS[args.nivel_min.upper()]
    linhas = carregar(args.csv)
    positivos = sum(l["alagou"] for l in linhas)
    negativos = len(linhas) - positivos
    print(f"{len(linhas)} observações: {positivos} com alagamento, {negativos} sem.")
    if positivos < 10 or negativos < 10:
        print("AVISO: poucos exemplos de um dos tipos; o resultado não é confiável (ideal: dezenas de cada).")

    rng = random.Random(args.semente)
    embaralhadas = linhas[:]
    rng.shuffle(embaralhadas)
    if len(linhas) >= 30:
        corte = int(len(embaralhadas) * 0.7)
        treino, teste = embaralhadas[:corte], embaralhadas[corte:]
    else:
        treino, teste = embaralhadas, []
        print("AVISO: menos de 30 linhas; sem separação treino/teste (risco alto de sobreajuste).")

    candidatos = [("tcc", PRESETS["tcc"]), ("calibrado (estimado)", PRESETS["calibrado"])]
    candidatos += [(f"sorteio {i}", sortear(rng)) for i in range(args.iteracoes)]

    avaliados = []
    for nome, params in candidatos:
        cfg = RiskConfig(**params)
        avaliados.append((metricas(cfg, treino, nivel_min, args.beta)["f"], nome, params))
    avaliados.sort(key=lambda x: x[0], reverse=True)

    print(f"\nReferências (F-beta com beta={args.beta}, nível mínimo de alerta = {args.nivel_min}):")
    for nome in ("tcc", "calibrado (estimado)"):
        params = dict(next(p for _, n, p in avaliados if n == nome))
        mostrar(f"{nome} [treino]", metricas(RiskConfig(**params), treino, nivel_min, args.beta))
        if teste:
            mostrar(f"{nome} [teste]", metricas(RiskConfig(**params), teste, nivel_min, args.beta))

    _, nome_melhor, melhor = avaliados[0]
    print(f"\nMelhor conjunto encontrado ({nome_melhor}):")
    mostrar("melhor [treino]", metricas(RiskConfig(**melhor), treino, nivel_min, args.beta))
    if teste:
        mostrar("melhor [teste]", metricas(RiskConfig(**melhor), teste, nivel_min, args.beta))
        print("\n  O que vale é o resultado em [teste]: dados que o ajuste não viu.")
    print("\nParâmetros (cole em PRESET_CALIBRADO no logic.py se o resultado em teste convencer):")
    for k, v in melhor.items():
        print(f"    {k}={v!r},")


if __name__ == "__main__":
    main()
