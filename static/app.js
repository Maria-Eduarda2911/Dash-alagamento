// Tema padrão quando o usuário ainda não escolheu (troque por 'light' se preferir começar claro)
const TEMA_PADRAO = 'dark';
const CHAVE_TEMA = 'smar-theme';

// Mapas base (CARTO: gratuito, sem chave de API, com par escuro/claro)
const TILES = {
    dark: 'https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png',
    light: 'https://tiles.stadiamaps.com/tiles/alidade_smooth/{z}/{x}/{y}{r}.png'
};
const TILES_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';

// Unidade da velocidade do vento. A documentação da APAC não informa; 'm/s' é o padrão
// dos sensores meteorológicos. Se confirmar que é km/h, troque aqui.
const UNIDADE_VENTO = 'm/s';

class FloodMonitoringApp {
    constructor() {
        this.bairrosData = [];
        this.radaresData = [];
        this.pontosAlagamentoData = [];
        this.geoData = null;
        this.map = null;
        this.bairrosLayer = null;
        this.radaresLayer = null;
        this.autoRefreshInterval = null;
        this.pontosAlagamentoLayer = null;
        this.riskChart = null;
        this.probabilityChart = null;
        this.tileLayer = null;
        this.theme = TEMA_PADRAO;
        this.lastStats = null;

        this.riskColors = {
            ALTO: 'rgba(229, 62, 62, 1)',
            MODERADO: 'rgba(221, 107, 32, 1)',
            BAIXO: 'rgba(56, 161, 105, 1)'
        };
        this.init();
    }

    async init() {
        this.injectModalStyles();
        this.initTheme();
        this.ensureBairroModal();
        this.initMap();
        this.bindEvents();
        await this.loadGeoData();
        await this.loadData();
        this.startAutoRefresh();
    }

    // ---------- Helpers de formatação dos dados meteorológicos ----------

    temValor(valor) {
        return valor !== null && valor !== undefined && valor !== '' && !Number.isNaN(Number(valor));
    }

    // Texto simples (usado em tabelas e popups). Retorna '--' quando não há dado.
    formatarTexto(valor, unidade = '', casas = 1) {
        if (!this.temValor(valor)) return '--';
        return `${Number(valor).toFixed(casas)}${unidade ? ' ' + unidade : ''}`;
    }

    // HTML para os cartões do modal. Mostra "S/ Dados" em cinza quando não há valor.
    renderMetrica(valor, unidade = '', casas = 1) {
        if (!this.temValor(valor)) {
            return '<span style="color: var(--text-secondary);">-- (S/ Dados)</span>';
        }
        return `<span>${this.formatarTexto(valor, unidade, casas)}</span>`;
    }

    grausParaCardeal(graus) {
        const pontos = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'];
        const indice = Math.round((((Number(graus) % 360) + 360) % 360) / 45) % 8;
        return pontos[indice];
    }

    formatarDirecaoVento(graus) {
        if (!this.temValor(graus)) return '--';
        return `${Number(graus).toFixed(0)}° (${this.grausParaCardeal(graus)})`;
    }

    // ---------- Tema claro / escuro ----------

    // Lê uma variável CSS do tema atual (o canvas do Chart.js não entende var(--x))
    cssVar(nome, reserva) {
        const valor = getComputedStyle(document.documentElement).getPropertyValue(nome).trim();
        return valor || reserva;
    }

    initTheme() {
        let tema = TEMA_PADRAO;
        try {
            const salvo = localStorage.getItem(CHAVE_TEMA);
            if (salvo === 'light' || salvo === 'dark') tema = salvo;
        } catch (e) { /* localStorage indisponível */ }
        this.theme = tema;
        document.documentElement.setAttribute('data-theme', tema);
        this.updateThemeButton();
    }

    toggleTheme() {
        this.applyTheme(this.theme === 'dark' ? 'light' : 'dark');
    }

    applyTheme(tema) {
        this.theme = tema;
        document.documentElement.setAttribute('data-theme', tema);
        try { localStorage.setItem(CHAVE_TEMA, tema); } catch (e) { /* ignora */ }
        this.updateThemeButton();

        // Troca o mapa base
        if (this.map) {
            if (this.tileLayer) this.map.removeLayer(this.tileLayer);
            this.tileLayer = this.criarTileLayer(tema).addTo(this.map);
            this.tileLayer.bringToBack();
        }

        // Gráficos precisam ser redesenhados para pegar as cores novas
        if (this.lastStats) {
            this.renderRiskDistributionChart(this.lastStats);
            this.renderProbabilityByRpaChart(this.bairrosData);
        }
    }

    updateThemeButton() {
        const btn = document.getElementById('theme-btn');
        if (!btn) return;
        // Mostra o ícone do tema PARA O QUAL o clique vai levar
        const paraClaro = this.theme === 'dark';
        btn.innerHTML = `<i class="fa-solid ${paraClaro ? 'fa-sun' : 'fa-moon'}"></i>`;
        btn.title = paraClaro ? 'Mudar para tema claro' : 'Mudar para tema escuro';
    }

    criarTileLayer(tema) {
        return L.tileLayer(TILES[tema] || TILES.dark, {
            maxZoom: 20,
            subdomains: 'abcd',
            attribution: TILES_ATTRIBUTION
        });
    }

    // Garante a estrutura do modal do bairro (título, botão fechar e corpo), mesmo que o HTML não a tenha
    ensureBairroModal() {
        const modal = document.getElementById('bairro-modal');
        if (!modal) return;
        if (document.getElementById('modal-title') && document.getElementById('modal-body') && document.getElementById('modal-close')) return;
        modal.className = 'modal-overlay';
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h2 class="modal-title" id="modal-title"></h2>
                    <button id="modal-close" class="modal-close" aria-label="Fechar">&times;</button>
                </div>
                <div id="modal-body" class="modal-body"></div>
            </div>`;
    }

    // ---------- Mapa e eventos ----------

    initMap() {
        this.map = L.map('map', { zoomControl: false }).setView([-8.0476, -34.8770], 12);
        L.control.zoom({ position: 'topright' }).addTo(this.map);

        // Mapa base conforme o tema
        this.tileLayer = this.criarTileLayer(this.theme).addTo(this.map);

        this.bairrosLayer = L.geoJSON(null).addTo(this.map);
        this.radaresLayer = L.layerGroup().addTo(this.map); // Agora os radares ficam soltos e independentes!
        this.pontosAlagamentoLayer = L.layerGroup().addTo(this.map);
    }

    bindEvents() {
        document.getElementById('rpa-filter').addEventListener('change', () => this.applyFilters());
        document.getElementById('risk-filter').addEventListener('change', () => this.applyFilters());
        document.getElementById('refresh-btn').addEventListener('click', () => this.loadData(true));
        const themeBtn = document.getElementById('theme-btn');
        if (themeBtn) themeBtn.addEventListener('click', () => this.toggleTheme());

        document.getElementById('modal-close').addEventListener('click', () => this.closeModal());
        document.getElementById('bairro-modal').addEventListener('click', (e) => {
            if (e.target.id === 'bairro-modal') this.closeModal();
        });

        document.getElementById('config-btn').addEventListener('click', () => this.openConfigModal());
        document.getElementById('config-modal-close').addEventListener('click', () => this.closeConfigModal());
        document.getElementById('config-modal').addEventListener('click', (e) => {
            if (e.target.id === 'config-modal') this.closeConfigModal();
        });
        document.getElementById('search-bairro').addEventListener('input', () => this.applyFilters());
    }

    async loadGeoData() {
        if (this.geoData) return;
        try {
            const response = await fetch('/api/geo/bairros');
            if (!response.ok) throw new Error('Falha ao carregar dados geográficos');
            this.geoData = await response.json();
        } catch (error) {
            console.error("Erro ao carregar GeoJSON:", error);
            alert('Erro crítico: Não foi possível carregar o mapa dos bairros.');
        }
    }

    async loadData(force = false) {
        const refreshBtn = document.getElementById('refresh-btn');
        refreshBtn.disabled = true;
        refreshBtn.innerHTML = '<i class="fa-solid fa-rotate fa-spin"></i> Carregando...';

        try {
            if (force) {
                await fetch('/api/clear-cache', { method: 'POST' });
            }
            const response = await fetch('/api/dados');
            if (!response.ok) throw new Error(`Erro na API: ${response.statusText}`);
            const data = await response.json();

            this.checkForNewHighRisk(data.bairros);

            this.bairrosData = Array.isArray(data.bairros) ? data.bairros : [];
            this.radaresData = Array.isArray(data.radares) ? data.radares : [];
            this.pontosAlagamentoData = Array.isArray(data.pontos_alagamento) ? data.pontos_alagamento : [];

            this.renderDashboard(data);
            this.applyFilters();
        } catch (error) {
            console.error('Erro ao carregar dados:', error);
            alert('Não foi possível carregar os dados. Tente novamente mais tarde.');
            const emptyData = {
                bairros: [], radares: [], pontos_alagamento: [],
                estatisticas: { total_bairros: 0, alto_risco: 0, moderado_risco: 0 },
                previsao_gerada_em: new Date().toISOString()
            };
            this.bairrosData = []; this.radaresData = []; this.pontosAlagamentoData = [];
            this.renderDashboard(emptyData);
            this.applyFilters();
        } finally {
            refreshBtn.disabled = false;
            refreshBtn.innerHTML = '<i class="fa-solid fa-rotate"></i> Atualizar Dados';
        }
    }

    applyFilters() {
        const rpaFilter = document.getElementById('rpa-filter').value;
        const riskFilter = document.getElementById('risk-filter').value;
        const searchTerm = document.getElementById('search-bairro').value.toLowerCase();

        const filtered = this.bairrosData.filter(b =>
            (rpaFilter === 'all' || String(b.rpa) === rpaFilter) &&
            (riskFilter === 'all' || b.nivel_risco === riskFilter) &&
            (searchTerm === '' || b.nome.toLowerCase().includes(searchTerm))
        );
        this.renderBairrosList(filtered);
        this.updateMap(filtered);
    }

    renderDashboard(data) {
        const stats = data.estatisticas;
        document.getElementById('total-monitored').textContent = stats.total_bairros;
        document.getElementById('total-high-risk').textContent = stats.alto_risco;
        document.getElementById('total-medium-risk').textContent = stats.moderado_risco;

        const dataHora = new Date(data.previsao_gerada_em);
        document.getElementById('last-update').textContent = dataHora.toLocaleTimeString('pt-BR');

        const alertBanner = document.getElementById('alert-banner');
        const alertBannerText = document.getElementById('alert-banner-text');

        if (stats.alto_risco > 0) {
            const plural = stats.alto_risco === 1 ? 'bairro' : 'bairros';
            alertBannerText.textContent = `ALERTA: ${stats.alto_risco} ${plural} em ALTO RISCO!`;
            alertBanner.style.display = 'flex';
        } else {
            alertBanner.style.display = 'none';
        }

        this.lastStats = stats;
        this.renderRiskDistributionChart(stats);
        this.renderProbabilityByRpaChart(this.bairrosData);
    }

    renderBairrosList(filteredBairros) {
        const listContainer = document.getElementById('bairros-list');
        listContainer.innerHTML = '';
        if (filteredBairros.length === 0) {
            listContainer.innerHTML = '<p style="color: var(--text-secondary); text-align: center;">Nenhuma área encontrada.</p>';
            return;
        }
        filteredBairros.forEach(bairro => {
            const item = document.createElement('div');
            item.className = 'bairro-item';
            item.dataset.id = bairro.id;
            item.innerHTML = `
                <div class="bairro-header">
                    <div class="bairro-name">${bairro.nome}</div>
                    <div class="risk-badge ${bairro.nivel_risco.toLowerCase()}">${bairro.nivel_risco}</div>
                </div>`;
            item.addEventListener('click', () => this.handleBairroClick(bairro.id));
            item.addEventListener('mouseover', () => this.highlightBairro(bairro.id, true));
            item.addEventListener('mouseout', () => this.unhighlightBairro());
            listContainer.appendChild(item);
        });
    }

    updateMap(filteredBairros) {
        this.bairrosLayer.clearLayers();
        this.radaresLayer.clearLayers();
        this.pontosAlagamentoLayer.clearLayers();

        if (!this.geoData) return;

        const filteredIds = new Set(filteredBairros.map(b => b.id));

        this.bairrosLayer.addData(this.geoData);
        this.bairrosLayer.eachLayer(layer => {
            const id = layer.feature.properties.bairro_cod;
            const bairro = this.bairrosData.find(b => b.id === id);

            if (bairro) {
                const riskColor = this.riskColors[bairro.nivel_risco] || 'rgba(128, 128, 128, 1)';
                let style = {
                    weight: 1.5,
                    color: riskColor,
                    fillColor: riskColor,
                    fillOpacity: filteredIds.has(id) ? 0.6 : 0.2
                };
                layer.setStyle(style);
                const popupContent = this.createBairroPopupContent(bairro);
                layer.bindPopup(popupContent);
                layer.on({
                    click: () => this.handleBairroClick(bairro.id),
                    mouseover: () => this.highlightBairro(bairro.id, false),
                    mouseout: () => this.unhighlightBairro()
                });
            }
        });

        // Adiciona Radares da APAC no mapa
        this.radaresData.forEach(radar => {
            const radarIcon = L.divIcon({
                className: 'custom-div-icon',
                html: `<div style="background-color: var(--accent-blue); width: 12px; height: 12px; border-radius: 50%; border: 2px solid #fff;"></div>`,
                iconSize: [12, 12],
            });
            L.marker([radar.latitude, radar.longitude], { icon: radarIcon })
             .addTo(this.radaresLayer)
             .bindPopup(`<b>${radar.nome}</b>`);
        });
    }

    renderRiskDistributionChart(stats) {
        Chart.defaults.color = this.cssVar('--text-secondary', '#A0A0A0');
        const ctx = document.getElementById('risk-chart').getContext('2d');
        const data = {
            labels: ['Alto Risco', 'Moderado', 'Baixo'],
            datasets: [{
                data: [stats.alto_risco, stats.moderado_risco, stats.baixo_risco],
                backgroundColor: [this.riskColors.ALTO, this.riskColors.MODERADO, this.riskColors.BAIXO],
                borderColor: this.cssVar('--dark-card', '#18181b'),
                borderWidth: 4
            }]
        };
        if (this.riskChart) this.riskChart.destroy();
        this.riskChart = new Chart(ctx, {
            type: 'doughnut',
            data: data,
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: true, position: 'bottom', labels: { color: this.cssVar('--text-secondary', '#A0A0A0') } },
                    tooltip: {
                        callbacks: {
                            label: function(context) {
                                const label = context.label || '';
                                const value = context.raw || 0;
                                const plural = value === 1 ? 'bairro' : 'bairros';
                                return `${label}: ${value} ${plural}`;
                            }
                        }
                    }
                }
            }
        });
    }

    renderProbabilityByRpaChart(bairros) {
        Chart.defaults.color = this.cssVar('--text-secondary', '#A0A0A0');
        const gridColor = this.cssVar('--border-color', '#27272a');
        const ctx = document.getElementById('probability-chart').getContext('2d');
        const rpaData = bairros.reduce((acc, bairro) => {
            const rpa = `RPA ${bairro.rpa}`;
            if (!acc[rpa]) { acc[rpa] = { totalProb: 0, count: 0 }; }
            acc[rpa].totalProb += bairro.probabilidade_alagamento;
            acc[rpa].count++;
            return acc;
        }, {});

        const sortedRpas = Object.keys(rpaData)
            .map(rpa => ({ name: rpa, avgProb: rpaData[rpa].totalProb / rpaData[rpa].count }))
            .sort((a, b) => b.avgProb - a.avgProb);

        const data = {
            labels: sortedRpas.map(r => r.name),
            datasets: [{
                label: 'Prob. Média de Alagamento (%)',
                data: sortedRpas.map(r => r.avgProb.toFixed(2)),
                backgroundColor: 'rgba(0, 123, 255, 0.6)',
                borderColor: this.cssVar('--accent-blue', '#2563eb'),
                borderWidth: 1
            }]
        };

        if (this.probabilityChart) this.probabilityChart.destroy();
        this.probabilityChart = new Chart(ctx, {
            type: 'bar',
            data: data,
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    x: { max: 100, grid: { color: gridColor } },
                    y: { grid: { color: gridColor } }
                },
                plugins: { legend: { display: false } }
            }
        });
    }

    handleBairroClick(bairroId) {
        const bairro = this.bairrosData.find(b => b.id === bairroId);
        if (!bairro) return;
        this.showBairroDetails(bairro);
        if (this.bairrosLayer) {
            this.bairrosLayer.eachLayer(layer => {
                if (layer.feature.properties.bairro_cod === bairroId) {
                    const bounds = layer.getBounds();
                    if (bounds.isValid()) {
                        this.map.fitBounds(bounds, { padding: [50, 50], maxZoom: 15 });
                        layer.openPopup();
                    }
                }
            });
        }
    }

    highlightBairro(bairroId, openPopup) {
        this.unhighlightBairro();
        if (this.bairrosLayer) {
            this.bairrosLayer.eachLayer(layer => {
                if (layer.feature.properties.bairro_cod === bairroId) {
                    this.highlightedLayer = layer;
                    layer.setStyle({ weight: 4, color: '#FFFFFF', fillOpacity: 0.7 });
                    layer.bringToFront();
                    if (openPopup) { layer.openPopup(layer.getBounds().getCenter()); }
                }
            });
        }
    }

    unhighlightBairro() {
        if (this.highlightedLayer) {
            const id = this.highlightedLayer.feature.properties.bairro_cod;
            const bairro = this.bairrosData.find(b => b.id === id);
            const filteredIds = new Set(this.bairrosData.filter(b => this.isBairroInFilter(b)).map(b => b.id));
            if (bairro) {
                const riskColor = this.riskColors[bairro.nivel_risco] || 'rgba(128, 128, 128, 1)';
                this.highlightedLayer.setStyle({
                    weight: 1.5,
                    color: riskColor,
                    fillColor: riskColor,
                    fillOpacity: filteredIds.has(id) ? 0.6 : 0.2
                });
            }
            this.map.closePopup();
            this.highlightedLayer = null;
        }
    }

    // ---------- Design do modal do bairro ----------

    // Injeta os estilos do modal uma única vez (usa as variáveis CSS do tema, com valores padrão de reserva)
    injectModalStyles() {
        if (document.getElementById('mb-styles')) return;
        const style = document.createElement('style');
        style.id = 'mb-styles';
        style.textContent = `
            .mb-hero{display:flex;flex-direction:column;gap:12px;padding:16px 18px;border-radius:12px;background:var(--dark-surface,#141417);border:1px solid var(--border-color,#333);border-left:5px solid var(--risk,#888)}
            .mb-hero-top{display:flex;align-items:center;justify-content:space-between;gap:12px}
            .mb-eyebrow{font-size:.72rem;text-transform:uppercase;letter-spacing:.05em;color:var(--text-secondary,#A0A0A0)}
            .mb-prob{display:flex;align-items:baseline;gap:8px}
            .mb-prob-value{font-size:2rem;font-weight:800;line-height:1}
            .mb-prob-label{font-size:.8rem;color:var(--text-secondary,#A0A0A0)}
            .mb-bar{height:8px;border-radius:99px;background:var(--border-color,#27272a);overflow:hidden}
            .mb-bar>span{display:block;height:100%;border-radius:99px;background:var(--risk,#888)}
            .mb-section{margin-top:22px}
            .mb-section-title{display:flex;align-items:center;gap:8px;margin:0 0 10px;font-size:.75rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text-secondary,#A0A0A0)}
            .mb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
            .mb-tile{display:flex;flex-direction:column;gap:4px;padding:12px 14px;border-radius:10px;background:var(--dark-surface,#141417);border:1px solid var(--border-color,#333);min-width:0}
            .mb-label{display:flex;align-items:center;gap:6px;font-size:.72rem;text-transform:uppercase;letter-spacing:.04em;color:var(--text-secondary,#A0A0A0)}
            .mb-label i{opacity:.8}
            .mb-value{font-size:1.4rem;font-weight:700;line-height:1.2}
            .mb-value small{font-size:.8rem;font-weight:500;color:var(--text-secondary,#A0A0A0);margin-left:3px}
            .mb-value.mb-empty{font-size:1rem;font-weight:500;color:var(--text-secondary,#A0A0A0)}
            .mb-sub{font-size:.75rem;color:var(--text-secondary,#A0A0A0)}
            .mb-sub i{margin-right:4px}
            .mb-details{margin-top:22px;border:1px solid var(--border-color,#333);border-radius:10px;background:transparent}
            .mb-details summary{cursor:pointer;padding:12px 14px;font-size:.8rem;font-weight:600;color:var(--text-secondary,#A0A0A0);list-style:none;display:flex;align-items:center;gap:8px}
            .mb-details summary::-webkit-details-marker{display:none}
            .mb-details summary::before{content:'\\25B8';display:inline-block;transition:transform .15s}
            .mb-details[open] summary::before{transform:rotate(90deg)}
            .mb-details-body{padding:0 14px 14px}
            .mb-table-title{margin:12px 0 6px;font-size:.78rem;color:var(--text-secondary,#A0A0A0)}
            .mb-table{width:100%;border-collapse:collapse;font-size:.78rem}
            .mb-table th{padding:5px 4px;text-align:right;font-weight:600;color:var(--text-secondary,#A0A0A0)}
            .mb-table td{padding:6px 4px;text-align:right;border-top:1px solid var(--border-color,#333)}
            .mb-table th:first-child,.mb-table td:first-child{text-align:left;word-break:break-word}
            .mb-table td.mb-none{text-align:left;color:var(--text-secondary,#A0A0A0)}
            .mb-note{margin:12px 0 0;font-size:.72rem;color:var(--text-secondary,#A0A0A0)}
            .mb-reco{margin-top:22px;padding:14px 16px;border-radius:10px;background:var(--dark-surface,#141417);border:1px solid var(--border-color,#333)}
            .mb-reco ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
            .mb-reco li{display:flex;gap:10px;align-items:flex-start;font-size:.9rem;line-height:1.35}
            .mb-reco li i{margin-top:3px;color:var(--risk,#38A169);font-size:.8rem}
        `;
        document.head.appendChild(style);
    }

    // Cartão de métrica: ícone + rótulo, valor grande com unidade e uma linha de apoio opcional
    metricaTile(icone, rotulo, valor, unidade = '', casas = 1, sub = '', corValor = '') {
        const corpo = this.temValor(valor)
            ? `<div class="mb-value"${corValor ? ` style="color: ${corValor};"` : ''}>${Number(valor).toFixed(casas)}${unidade ? `<small>${unidade}</small>` : ''}</div>`
            : '<div class="mb-value mb-empty">S/ dados</div>';
        return `
            <div class="mb-tile">
                <div class="mb-label"><i class="fa-solid ${icone}"></i>${rotulo}</div>
                ${corpo}
                ${sub ? `<div class="mb-sub">${sub}</div>` : ''}
            </div>`;
    }

    // Vento: velocidade + seta que indica para onde o vento sopra (a APAC informa de onde ele vem)
    tileVento(meteo) {
        let sub = '';
        if (this.temValor(meteo.vento_direcao)) {
            const graus = Number(meteo.vento_direcao);
            const rotacao = (graus + 180) % 360;
            sub = `<i class="fa-solid fa-arrow-up" style="transform: rotate(${rotacao}deg);" title="Sentido em que o vento sopra"></i>vento de ${this.grausParaCardeal(graus)} (${graus.toFixed(0)}°)`;
        }
        return this.metricaTile('fa-wind', 'Vento', meteo.vento_velocidade, UNIDADE_VENTO, 1, sub);
    }

    // Tabela compacta (sem rolagem lateral). colunas = [{ titulo, valor(estacao) }]
    renderTabelaCompacta(titulo, estacoes, colunas) {
        let corpo;
        if (!estacoes || estacoes.length === 0) {
            corpo = `<tr><td class="mb-none" colspan="${colunas.length + 2}">Nenhuma estação a menos de 30 km.</td></tr>`;
        } else {
            corpo = estacoes.map(e => `
                <tr>
                    <td>${e.nome}</td>
                    <td>${this.formatarTexto(e.distancia_km, 'km', 1)}</td>
                    ${colunas.map(c => `<td>${c.valor(e)}</td>`).join('')}
                </tr>`).join('');
        }

        return `
            <div class="mb-table-title">${titulo}</div>
            <table class="mb-table">
                <thead>
                    <tr>
                        <th>Estação</th>
                        <th>Dist.</th>
                        ${colunas.map(c => `<th>${c.titulo}</th>`).join('')}
                    </tr>
                </thead>
                <tbody>${corpo}</tbody>
            </table>`;
    }

    renderTabelaChuva(estacoes) {
        return this.renderTabelaCompacta(
            'Estações pluviométricas',
            estacoes,
            [
                { titulo: '1h', valor: e => this.formatarTexto(e.precipitacao_1h, 'mm', 1) },
                { titulo: '3h', valor: e => this.formatarTexto(e.precipitacao_3h, 'mm', 1) },
                { titulo: '6h', valor: e => this.formatarTexto(e.precipitacao_6h, 'mm', 1) },
                { titulo: '24h', valor: e => this.formatarTexto(e.precipitacao_24h, 'mm', 1) }
            ]
        );
    }

    renderTabelaAtmosfera(estacoes) {
        return this.renderTabelaCompacta(
            'Estações atmosféricas',
            estacoes,
            [
                { titulo: 'Temp.', valor: e => this.formatarTexto(e.temperatura, '°C', 1) },
                { titulo: 'Umid.', valor: e => this.formatarTexto(e.umidade, '%', 0) },
                { titulo: 'Vento', valor: e => this.formatarTexto(e.vento_velocidade, UNIDADE_VENTO, 1) },
                { titulo: 'Dir.', valor: e => this.formatarDirecaoVento(e.vento_direcao) }
            ]
        );
    }

    showBairroDetails(bairro) {
        document.getElementById('modal-title').innerText = bairro.nome;
        const modalBody = document.getElementById('modal-body');

        const meteo = bairro.meteo || {};
        const corRisco = this.riskColors[bairro.nivel_risco] || 'rgba(128, 128, 128, 1)';
        const probabilidade = Math.max(0, Math.min(100, Number(bairro.probabilidade_alagamento) || 0));

        let corVulnerabilidade = '';
        if (bairro.vulnerabilidade > 1.2) corVulnerabilidade = 'var(--accent-red, #E53E3E)';
        else if (bairro.vulnerabilidade > 1.0) corVulnerabilidade = 'var(--accent-orange, #DD6B20)';

        const nChuva = (bairro.estacoes_proximas || []).length;
        const subChuva = nChuva > 0
            ? `${nChuva} ${nChuva === 1 ? 'estação' : 'estações'}`
            : 'sem estações no raio';

        const recomendacoesHtml = (bairro.recomendacoes || [])
            .map(rec => `<li><i class="fa-solid fa-check"></i><span>${rec}</span></li>`)
            .join('');

        modalBody.innerHTML = `
            <div style="--risk: ${corRisco};">
                <div class="mb-hero">
                    <div class="mb-hero-top">
                        <div>
                            <div class="mb-eyebrow">Nível de risco</div>
                            <span class="risk-badge ${bairro.nivel_risco.toLowerCase()}">${bairro.nivel_risco}</span>
                        </div>
                        <div class="mb-prob">
                            <span class="mb-prob-value">${probabilidade}%</span>
                            <span class="mb-prob-label">prob. de<br>alagamento</span>
                        </div>
                    </div>
                    <div class="mb-bar"><span style="width: ${probabilidade}%;"></span></div>
                </div>

                <div class="mb-section">
                    <h4 class="mb-section-title"><i class="fa-solid fa-cloud-rain"></i> Chuva</h4>
                    <div class="mb-grid">
                        ${this.metricaTile('fa-droplet', 'Última hora', meteo.chuva_1h, 'mm', 1, subChuva)}
                        ${this.metricaTile('fa-cloud-rain', 'Últimas 24 h', meteo.chuva_24h, 'mm', 1, subChuva)}
                    </div>
                </div>

                <div class="mb-section">
                    <h4 class="mb-section-title"><i class="fa-solid fa-temperature-half"></i> Atmosfera</h4>
                    <div class="mb-grid">
                        ${this.metricaTile('fa-temperature-half', 'Temperatura', meteo.temperatura, '°C', 1)}
                        ${this.metricaTile('fa-temperature-high', 'Sensação térmica', meteo.sensacao_termica, '°C', 1)}
                        ${this.metricaTile('fa-droplet', 'Umidade', meteo.umidade, '%', 0)}
                        ${this.tileVento(meteo)}
                    </div>
                </div>

                <div class="mb-section">
                    <h4 class="mb-section-title"><i class="fa-solid fa-database"></i> Fatores locais</h4>
                    <div class="mb-grid">
                        ${this.metricaTile('fa-water', 'Nível do mar (tábua)', bairro.nivel_mar, 'm', 2)}
                        ${this.metricaTile('fa-triangle-exclamation', 'Vulnerabilidade', bairro.vulnerabilidade, 'x', 2, '', corVulnerabilidade)}
                    </div>
                </div>

                <details class="mb-details">
                    <summary>Estações usadas nos cálculos</summary>
                    <div class="mb-details-body">
                        ${this.renderTabelaChuva(bairro.estacoes_proximas)}
                        ${this.renderTabelaAtmosfera(bairro.estacoes_atmosfericas)}
                        <p class="mb-note">Valores do bairro: média das 3 estações mais próximas (até 30 km), com peso maior para as mais perto (IDW).</p>
                    </div>
                </details>

                <div class="mb-reco">
                    <h4 class="mb-section-title" style="margin-bottom: 10px;"><i class="fa-solid fa-circle-info"></i> Recomendações</h4>
                    <ul>${recomendacoesHtml}</ul>
                </div>
            </div>`;

        document.getElementById('bairro-modal').classList.add('visible');
    }

    createBairroPopupContent(bairro) {
        const meteo = bairro.meteo || {};

        const vento = this.temValor(meteo.vento_velocidade)
            ? `${this.formatarTexto(meteo.vento_velocidade, UNIDADE_VENTO, 1)}${this.temValor(meteo.vento_direcao) ? ' ' + this.formatarDirecaoVento(meteo.vento_direcao) : ''}`
            : '--';

        const linhasMeteo = [
            ['Chuva 1h / 24h', `${this.formatarTexto(meteo.chuva_1h, 'mm', 1)} / ${this.formatarTexto(meteo.chuva_24h, 'mm', 1)}`],
            ['Temperatura', this.formatarTexto(meteo.temperatura, '°C', 1)],
            ['Umidade', this.formatarTexto(meteo.umidade, '%', 0)],
            ['Vento', vento]
        ].map(([rotulo, valor]) => `<div>${rotulo}: <strong>${valor}</strong></div>`).join('');

        const estacoesChuva = bairro.estacoes_proximas && bairro.estacoes_proximas.length > 0
            ? bairro.estacoes_proximas.map(e => `<span>- ${e.nome} (${this.formatarTexto(e.distancia_km, 'km', 1)})</span>`).join('<br>')
            : 'Nenhuma a menos de 30 km';

        return `
        <div style="font-size: 1.1em; font-weight: bold; margin-bottom: 5px;">${bairro.nome}</div>
        <div>Risco: <span style="font-weight: bold; color: ${this.riskColors[bairro.nivel_risco]}">${bairro.nivel_risco}</span></div>
        <hr style="border: none; border-top: 1px solid var(--border-color); margin: 5px 0;">
        <div style="font-size: 0.85em;">
            ${linhasMeteo}
        </div>
        <hr style="border: none; border-top: 1px solid var(--border-color); margin: 5px 0;">
        <div style="font-size: 0.8em; color: var(--text-secondary);">
            <strong>Estações pluviométricas (IDW):</strong><br>
            ${estacoesChuva}
        </div>
        `;
    }

    closeModal() {
        document.getElementById('bairro-modal').classList.remove('visible');
        this.unhighlightBairro();
    }

    async openConfigModal() {
        alert("O painel de configurações estará disponível na próxima versão!");
    }

    closeConfigModal() {
        document.getElementById('config-modal').classList.remove('visible');
    }

    startAutoRefresh() {
        if (this.autoRefreshInterval) clearInterval(this.autoRefreshInterval);
        this.autoRefreshInterval = setInterval(async () => {
            await this.loadData();
        }, 300000); // Atualiza a cada 5 minutos
    }

    checkForNewHighRisk(newBairrosData) {
        const oldHighRiskIds = new Set(this.bairrosData.filter(b => b.nivel_risco === 'ALTO').map(b => b.id));
        const newHighRiskBairros = newBairrosData.filter(b => b.nivel_risco === 'ALTO' && !oldHighRiskIds.has(b.id));

        newHighRiskBairros.forEach(bairro => {
            this.showToast(`ALERTA: ${bairro.nome} entrou em ALTO RISCO!`);
        });
    }

    showToast(message) {
        const container = document.getElementById('toast-container');
        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${message}`;
        container.appendChild(toast);

        setTimeout(() => { toast.classList.add('show'); }, 10);
        setTimeout(() => {
            toast.classList.remove('show');
            toast.addEventListener('transitionend', () => toast.remove());
        }, 5000);
    }

    isBairroInFilter(bairro) {
        const rpaFilter = document.getElementById('rpa-filter').value;
        const riskFilter = document.getElementById('risk-filter').value;
        const searchTerm = document.getElementById('search-bairro').value.toLowerCase();

        return (rpaFilter === 'all' || String(bairro.rpa) === rpaFilter) &&
               (riskFilter === 'all' || bairro.nivel_risco === riskFilter) &&
               (searchTerm === '' || bairro.nome.toLowerCase().includes(searchTerm));
    }
}

// Inicializa o Dashboard quando o ficheiro HTML carregar
document.addEventListener('DOMContentLoaded', () => {
    new FloodMonitoringApp();
});