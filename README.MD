# 🌧️ S.M.A.R. — Sistema de Monitoramento de Alagamentos para o Recife

<p align="center">
  <img src="https://img.shields.io/badge/Status-Conclu%C3%ADdo%20%7C%20TCC-brightgreen?style=for-the-badge" alt="Status" />
  <img src="https://img.shields.io/badge/Python-3.10+-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python" />
  <img src="https://img.shields.io/badge/FastAPI-0.100+-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/Leaflet-1.9.4-199900?style=for-the-badge&logo=leaflet&logoColor=white" alt="Leaflet" />
  <img src="https://img.shields.io/badge/TailwindCSS-3.x-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white" alt="Tailwind" />
  <img src="https://img.shields.io/badge/Chart.js-4.x-FF6384?style=for-the-badge&logo=chartdotjs&logoColor=white" alt="Chart.js" />
  <img src="https://img.shields.io/badge/Institui%C3%A7%C3%A3o-IFPE-1b5e20?style=for-the-badge" alt="IFPE" />
</p>

> *"Prever um alagamento não é apenas antecipar a água que cai do céu, mas proteger as vidas que estão em seu caminho."*  
> — **Maria Eduarda Santos Silva**

---

## 📌 Visão Geral

O **S.M.A.R.** (Sistema de Monitoramento de Alagamentos para o Recife) é uma plataforma web para monitoramento contínuo, análise paramétrica de risco e visualização cartográfica interativa dos **94 bairros** do Recife.

Devido ao relevo plano, baixa altitude e forte influência da tábua de marés, o Recife figura historicamente como uma das capitais mais vulneráveis do mundo a inundações urbanas. O sistema atua como um **Early Warning System (EWS)** baseado em **Engenharia de Software Defensiva**, agregando dados pluviométricos (CEMADEN), atmosféricos (APAC), tábua de marés da Marinha e coeficientes de vulnerabilidade topográfica específicos de cada localidade.

---

## 📸 Demonstração da Interface

### 1. Painel Principal (Dashboard Georreferenciado)
Interface dividida por polígonos espaciais com coloração semântica de risco, filtragem instantânea por RPA, busca dinâmica e gráficos reativos:

+-----------------------------------------------------------------------------------------------+
| S.M.A.R.  |  PAINEL DE ALAGAMENTOS E DINÂMICA HIDROLÓGICA               [SISTEMA AO VIVO]    |
+-----------+-------------------------------------------------------------+---------------------+
| Filtros   |                                                             | BAIRROS MONITORADOS |
| [RPA]     |                        MAPA LEAFLET                         | [94] [0] [94]       |
| [Risco]   |             (94 Bairros Georreferenciados)                  | Total Alto Moderado |
|           |                                                             +---------------------+
| Buscar:   |                                                             | DISTRIBUIÇÃO RISCO  |
| [ Recife] |                                                             |     (Doughnut)      |
|           |                                                             +---------------------+
| Áreas de  |                                                             | PROB. POR RPA       |
| Risco...  |  [Legenda Flutuante em Glassmorphism]                       |     (Barras Horiz.) |
+-----------+-------------------------------------------------------------+---------------------+


![Dashboard S.M.A.R.](screenshots/painel.jpeg)

### 2. Modal de Análise Granular por Bairro
Auditoria algorítmica transparente que exibe os insumos reais do modelo de regressão, tábua de marés, recomendações da Defesa Civil e estações pluviométricas interpoladas:

![Modal de Análise de Risco](screenshots/modal.jpeg)

## 🚀 Funcionalidades Principais

- **🗺️ Mapeamento Espacial Vetorial:** Renderização dos 94 bairros do Recife agrupados pelas 6 RPAs com coloração em tempo real (Baixo, Moderado e Alto Risco).
- **📊 Cálculo Paramétrico de Risco:** Estimativa probabilística de alagamento via Regressão Linear Múltipla ponderada por:
  - Chuva acumulada recente ($1h$, $3h$, $6h$ e $24h$).
  - Nível do Mar em tempo real (Tábua de Marés).
  - Coeficiente de Vulnerabilidade topográfica e drenagem urbana de cada bairro.
- **📡 Interpolação Espacial (IDW):** Estimativa climática contínua utilizando *Inverse Distance Weighting* a partir das estações de monitoramento mais próximas num raio calibrado.
- **🛡️ Recomendações Dinâmicas da Defesa Civil:** Diretrizes de segurança acionáveis contextualizadas por nível de criticidade e pico de maré.
- **🚨 Alertas e Notificações (Toasts & Banner):** Disparo de alertas visuais automáticos sempre que uma área atinge limiares críticos.
- **⚙️ Tolerância a Falhas (Graceful Degradation):** Arquitetura defensiva com mecanismo de *fallback* para dados sintéticos garantindo estabilidade operacional caso APIs externas fiquem indisponíveis.

---

## 🛠️ Stack Tecnológica

| Camada | Ferramenta / Biblioteca | Descrição |
| :--- | :--- | :--- |
| **Backend** | Python 3.10+ / FastAPI / Uvicorn | API assíncrona de alto desempenho e rotas RESTful |
| **Frontend** | HTML5 / CSS3 Moderno / Tailwind CSS | Interface responsiva estruturada em Dark Theme |
| **Mapas** | Leaflet.js / Leaflet MarkerCluster | Renderização de camadas GeoJSON e marcadores de estações |
| **Visualização** | Chart.js | Gráficos de rosca (Severidade) e barras (RPAs) |
| **Cache & Dados**| Redis / SQLite | Cache em memória para requisições rápidas e fallback local |
| **Modelagem** | NumPy / SciPy (IDW) | Interpolação ponderada pelo inverso da distância |

---

## 📂 Estrutura de Pastas

```text
smar-recife/
├── app/
│   ├── api/             # Rotas e controladores FastAPI (/api/dados, /api/geo)
│   ├── core/            # Regras de negócio, cálculo de risco e IDW
│   ├── db/              # Conexões de banco e cache (Redis / SQLite)
│   └── main.py          # Arquivo de inicialização do servidor
├── static/
│   ├── app.js           # Lógica do Leaflet, eventos e renderização do Chart.js
│   ├── style.css        # Folha de estilos e variáveis do tema escuro
│   └── geo/             # Arquivos GeoJSON da malha territorial
├── templates/
│   └── index.html       # Estrutura principal do Dashboard
├── docs/
│   └── screenshots/     # Imagens para documentação (dashboard.png, modal-risco.png)
├── requirements.txt     # Pacotes Python necessários
└── README.md            # Documentação do projet
