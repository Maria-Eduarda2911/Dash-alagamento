# 🌧️ S.M.A.R. — Sistema de Monitoramento de Alagamentos para o Recife

<p align="center">
  <img src="https://img.shields.io/badge/Status-Prova%20de%20Conceito%20%7C%20TCC-brightgreen?style=for-the-badge" alt="Status" />
  <img src="https://img.shields.io/badge/Python-3.10+-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python" />
  <img src="https://img.shields.io/badge/FastAPI-0.100+-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/Leaflet-1.9.4-199900?style=for-the-badge&logo=leaflet&logoColor=white" alt="Leaflet" />
  <img src="https://img.shields.io/badge/Chart.js-4.x-FF6384?style=for-the-badge&logo=chartdotjs&logoColor=white" alt="Chart.js" />
  <img src="https://img.shields.io/badge/Institui%C3%A7%C3%A3o-IFPE-1b5e20?style=for-the-badge" alt="IFPE" />
</p>

> *"Prever um alagamento não é apenas antecipar a água que cai do céu, mas proteger as vidas que estão em seu caminho."*
> — **Maria Eduarda Santos Silva**

**Aplicação em produção:** https://dash-alagamento-tawny.vercel.app/

Trabalho de Conclusão de Curso — Tecnologia em Análise e Desenvolvimento de Sistemas, IFPE Campus Paulista.
**Orientador:** Prof. Dr. Rodrigo Cesar Lira da Silva.

---

## 📌 Visão Geral

O **S.M.A.R.** é uma **prova de conceito** em formato de aplicação web, com arquitetura *serverless*, para monitoramento de risco de alagamento nos **94 bairros** do Recife.

O backend (Python/FastAPI) consome de forma assíncrona uma **única API oficial, a da APAC** (Agência Pernambucana de Águas e Clima), que fornece precipitação, variáveis atmosféricas, nível da maré e a rede de estações, e transforma esses dados em um índice de risco por bairro, exibido em uma interface de página única (SPA) com mapa, indicadores por RPA e relatórios em PDF.

---

## 📸 Demonstração

| Painel principal | Análise por bairro |
| :---: | :---: |
| ![Painel](screenshots/painel.jpeg) | ![Modal](screenshots/modal.jpeg) |

---

## 🚀 Funcionalidades

- **Mapa por bairro:** polígonos coloridos por severidade (verde = baixo, laranja = moderado, vermelho = alto).
- **Índice de risco (0–100):** modelo **multicritério aditivo ponderado** sobre chuva acumulada em 1 h e 24 h e nível da maré, ajustado por um fator de vulnerabilidade do bairro (neutro, 1,0, nesta versão; veja *Limitações*) e por regras de salvaguarda. Classificação: **BAIXO** (< 40), **MODERADO** (40 a < 70) e **ALTO** (≥ 70).
- **Interpolação espacial (IDW):** a chuva em cada bairro é estimada a partir das **3 estações pluviométricas mais próximas** do centroide, com expoente *p* = 2. Estações a mais de **30 km** são sinalizadas como estimativa menos confiável.
- **Histórico em janelas móveis** de até **120 horas**.
- **Rastreabilidade:** ao clicar em um bairro, o modal mostra os valores que alimentam o cálculo e as estações usadas na interpolação, com suas distâncias.
- **Filtros** por RPA e por nível de risco, e **notificações** (*toasts*) quando o cenário muda.
- **Relatório técnico em PDF**, gerado inteiramente no navegador (*client-side*).
- **Resiliência:** nova tentativa com *timeout* nas chamadas à APAC, reaproveitamento do último dado válido quando a fonte falha e cache Redis. **Não há dados simulados:** quando uma fonte está indisponível ou em cache, a interface informa o estado.
- Temas claro e escuro e layout responsivo.

> **Sobre os valores do índice:** o resultado é um *índice* de risco de 0 a 100 construído a partir de limiares e pesos definidos por literatura e julgamento técnico. **Não é uma probabilidade estatística calibrada.**

---

## 🛠️ Stack

| Camada | Tecnologias |
| :--- | :--- |
| Backend | Python, FastAPI, Uvicorn, Pydantic, httpx, pandas |
| Cache | Redis (Upstash em produção; Redis local ou Docker em desenvolvimento) |
| Frontend | HTML, CSS, JavaScript, Leaflet, Chart.js |
| Deploy | Vercel (funções Python) e Docker |

---

## 📂 Estrutura do repositório

```text
Dash-alagamento/
├── app/
│   ├── main.py              # Aplicação FastAPI, rotas e interpolação IDW
│   ├── logic.py             # RiskConfig e cálculo do índice de risco
│   ├── services.py          # Consumo da API da APAC, retry e reserva do último dado válido
│   ├── cache_dados.py       # Cache Redis das rotas
│   ├── historico.py         # Histórico em janelas móveis de 24 h (até 120 h)
│   ├── geo_utils.py         # Utilitários geográficos (centroides, bairros)
│   ├── calibrar_risco.py    # Script de calibração (para uso com ocorrências reais)
│   ├── settings.py          # Configurações
│   └── schemas.py           # Modelos Pydantic
├── api/index.py             # Entrada para o deploy na Vercel
├── static/                  # Frontend (index.html, JS, CSS)
├── tests/test_logic.py      # Testes automatizados do modelo de risco
├── bairros.geojson          # Malha territorial dos bairros
├── bairros.csv              # Cadastro dos 94 bairros e suas RPAs
├── run.py                   # Inicia o servidor local
├── pytest.ini
├── requirements-dev.txt     # Dependências de desenvolvimento (pytest)
├── Dockerfile
├── docker-compose.yml
└── requirements.txt
```

---

## ▶️ Como executar localmente

**Pré-requisitos:** Python 3.10+ (Redis é opcional) e acesso à internet para consultar a API da APAC.

```bash
git clone https://github.com/Maria-Eduarda2911/Dash-alagamento.git
cd Dash-alagamento

python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt

python run.py
```

Acesse **http://127.0.0.1:8000** (documentação interativa da API em `/docs`).

### Com Docker

```bash
docker-compose up --build
```

### Variáveis de ambiente

Um arquivo `.env` na raiz é **opcional** e **nunca deve ser commitado** (já está no `.gitignore`).

| Variável | Padrão | Descrição |
| :--- | :--- | :--- |
| `REDIS_URL` | `redis://localhost:6379/0` | Endereço do Redis usado como cache |

> O endereço da API da APAC está definido em `app/services.py`.

---

## 🔌 Principais rotas da API

| Método | Rota | Descrição |
| :--- | :--- | :--- |
| GET | `/api/dados` | Risco calculado por bairro |
| GET | `/api/geo/bairros` | Malha territorial (GeoJSON) |
| GET | `/api/radares` | Estações de monitoramento |
| GET | `/api/diagnostico` | Diagnóstico das fontes de dados |
| GET | `/api/diagnostico/interpolacao` | Diagnóstico da interpolação IDW |
| GET | `/api/config/risk` | Pesos e limiares vigentes do modelo |
| GET | `/api/config/presets` | Conjuntos de parâmetros disponíveis |
| GET | `/health` | Verificação de saúde do serviço |

Os pesos e limiares ficam isolados na estrutura `RiskConfig` (`app/logic.py`), o que permite ajustá-los sem alterar a lógica do cálculo. Os valores vigentes podem ser consultados em `/api/config/risk`.

---

## 🧪 Testes

Os testes automatizados do modelo de risco estão em `tests/test_logic.py` e cobrem cenários de baixo risco, chuva intensa e maré alta combinada com vulnerabilidade local.

```bash
pip install -r requirements-dev.txt
python -m pytest
```

---

## ⚠️ Limitações

- Os parâmetros do modelo são **provisórios**: foram definidos a partir da literatura e de julgamento técnico, **sem validação contra ocorrências reais**, por falta de uma base histórica georreferenciada e rotulada de alagamentos no Recife.
- O script `app/calibrar_risco.py` permite calibrar limiares e pesos (escore Fβ com β = 2) quando houver ocorrências observadas.
- O **fator de vulnerabilidade** é lido da coluna `vulnerabilidade` de `bairros.csv`, com padrão 1,0. Essa coluna ainda não foi preenchida, então **todos os 94 bairros usam 1,0** e as diferenças de risco entre eles vêm da chuva interpolada. O campo existe para ser preenchido futuramente com dados de drenagem, cota altimétrica e ocorrências.
- O IDW suaviza os valores e pode subestimar picos locais de chuva, sobretudo onde há poucas estações.
- Este projeto é acadêmico e **não substitui os alertas oficiais** da Defesa Civil e da APAC.

---

## 📊 Fontes de dados

- **APAC** — Agência Pernambucana de Águas e Clima. É a única API consumida (`https://api.apac.pe.gov.br/api.php`), por meio de quatro endpoints: `precipitacao_acumulada`, `variaveis_atmosfericas`, `mare` e `estacoes`.
- **Limites dos bairros e RPAs** — Prefeitura da Cidade do Recife, Secretaria de Infraestrutura. Conjunto de dados [Área urbana](https://dados.recife.pe.gov.br/dataset/area-urbana), recurso *Bairros do Recife* (GeoJSON), publicado no [Portal de Dados Abertos da Prefeitura do Recife](https://dados.recife.pe.gov.br/) (última atualização do recurso: 2 mar. 2026). Licença: [Open Data Commons Open Database License (ODbL)](http://www.opendefinition.org/licenses/odc-odbl). Usado para desenhar os polígonos do mapa, calcular os centroides (base da interpolação IDW) e associar cada bairro à sua RPA (`bairros.geojson` e `bairros.csv`).

---

## 📖 Como citar

```text
SILVA, Maria Eduarda Santos. Sistema de Monitoramento de Alagamentos para o
Recife: conceito. 2026. Trabalho de Conclusão de Curso (Tecnologia em Análise e
Desenvolvimento de Sistemas) — Instituto Federal de Pernambuco, Campus Paulista,
Paulista, 2026. Disponível em: https://github.com/Maria-Eduarda2911/Dash-alagamento
```

---

## 📄 Licença

Distribuído sob a [PolyForm Strict License 1.0.0](LICENSE). O código está público para **consulta e avaliação acadêmica**: é permitido lê-lo e executá-lo para fins não comerciais, mas **não** é permitido distribuir cópias, modificá-lo, criar trabalhos derivados ou usá-lo comercialmente sem autorização da autora.

A licença cobre apenas o código e a documentação desta autora. Os limites dos bairros (Prefeitura do Recife, licença ODbL) e os dados da APAC seguem os termos de suas respectivas fontes.

© 2026 Maria Eduarda Santos Silva.
