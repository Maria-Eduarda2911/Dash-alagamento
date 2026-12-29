// Tema padrão quando o usuário ainda não escolheu (troque por 'light' se preferir começar claro)
const TEMA_PADRAO = 'dark';
const CHAVE_TEMA = 'smar-theme';

// Mapas base do código antigo
const TILES = {
    dark: {
        url: 'https://basemap.queeniemella.cc/tiles/countries/{z}/{x}/{y}.png',
        attribution: '&copy; OpenStreetMap contributors'
    },
    light: {
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        attribution: '&copy; OpenStreetMap contributors'
    }
};
const TILES_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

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
        this.riskIndexChart = null;
        this.tileLayer = null;
        this.theme = TEMA_PADRAO;
        this.lastStats = null;
        this.lastResponse = null;
        this.bairroTouchTimer = null;
        this.bairroLongPressLocked = false;

        this.riskColors = {
            ALTO: 'rgba(229, 62, 62, 1)',
            MODERADO: 'rgba(221, 107, 32, 1)',
            BAIXO: 'rgba(56, 161, 105, 1)'
        };
        this.init();
    }

    async init() {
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

    formatarTexto(valor, unidade = '', casas = 1) {
        if (!this.temValor(valor)) return '--';
        return `${Number(valor).toFixed(casas)}${unidade ? ' ' + unidade : ''}`;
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

    getThemeRisco(nivel) {
        const n = (nivel || '').toUpperCase();
        if (n === 'ALTO') {
            return {
                cardBg: 'bg-red-950/20',
                border: 'border-red-900/30',
                bg: 'bg-red-500/20',
                text: 'text-red-400',
                bar: 'bg-red-500'
            };
        } else if (n === 'MODERADO') {
            return {
                cardBg: 'bg-orange-950/20',
                border: 'border-orange-900/30',
                bg: 'bg-orange-500/20',
                text: 'text-orange-400',
                bar: 'bg-orange-500'
            };
        } else {
            return {
                cardBg: 'bg-emerald-950/20',
                border: 'border-emerald-900/30',
                bg: 'bg-emerald-500/20',
                text: 'text-emerald-400',
                bar: 'bg-emerald-500'
            };
        }
    }

    renderLinhasTabelaTailwind(estacoes, colunasConfigs) {
        if (!estacoes || estacoes.length === 0) {
            return `<tr><td colspan="6" class="py-2 text-zinc-500 text-center">Nenhuma estação a menos de 30 km.</td></tr>`;
        }
        return estacoes.map(e => {
            const tds = colunasConfigs.map(c => `
                <th class="py-1.5 text-right font-normal ${c.destaque ? 'text-cyan-400 font-semibold' : 'text-zinc-300'}">
                    ${c.valor(e)}
                </th>
            `).join('');

            return `
                <tr>
                    <td class="py-1.5 font-medium text-zinc-200">${e.nome}</td>
                    <td class="py-1.5 text-right text-zinc-400">${this.formatarTexto(e.distancia_km, 'km', 1)}</td>
                    ${tds}
                </tr>
            `;
        }).join('');
    }

    // ---------- Tema claro / escuro ----------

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

        if (this.map) {
            if (this.tileLayer) this.map.removeLayer(this.tileLayer);
            this.tileLayer = this.criarTileLayer(tema).addTo(this.map);
            this.tileLayer.bringToBack();
        }

        if (this.lastStats) {
            this.renderRiskDistributionChart(this.lastStats);
            this.renderRiskIndexByRpaChart(this.bairrosData);
        }
    }

    updateThemeButton() {
        const btn = document.getElementById('theme-btn');
        if (!btn) return;
        const paraClaro = this.theme === 'dark';
        btn.innerHTML = `<i class="fa-solid ${paraClaro ? 'fa-sun' : 'fa-moon'}"></i>`;
        btn.title = paraClaro ? 'Mudar para tema claro' : 'Mudar para tema escuro';
    }

    criarTileLayer(tema) {
        const config = TILES[tema] || TILES.dark;
        return L.tileLayer(config.url, {
            maxZoom: 20,
            attribution: config.attribution
        });
    }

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

    // ---------- Relatório em PDF 
    abrirPreviewPdf(pdfDataUri) {
        const dataUriToBlobUrl = (dataUrl) => {
            if (!dataUrl || typeof dataUrl !== 'string') return dataUrl;
            if (dataUrl.startsWith('blob:')) return dataUrl;

            const [, mimeMatch = 'application/pdf'] = dataUrl.match(/^data:([^;]+);base64/i) || [];
            const mime = mimeMatch || 'application/pdf';
            const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
            const binary = atob(base64);
            const bytes = new Uint8Array(binary.length);

            for (let i = 0; i < binary.length; i += 1) {
                bytes[i] = binary.charCodeAt(i);
            }

            return URL.createObjectURL(new Blob([bytes], { type: mime }));
        };

        const pdfUrl = dataUriToBlobUrl(pdfDataUri);
        const previewWindow = window.open('', '_blank', 'noopener,noreferrer,width=1200,height=900');

        if (!previewWindow) {
            const link = document.createElement('a');
            link.href = pdfUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.download = 'relatorio-smar.pdf';
            link.click();
            return;
        }

        const html = `
            <!doctype html>
            <html lang="pt-br">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Pré-visualização do PDF</title>
                <style>
                    :root {
                        --bg: #0f172a;
                        --panel: #111827;
                        --text: #e5e7eb;
                        --primary: #2563eb;
                        --primary-strong: #1d4ed8;
                        --border: rgba(255,255,255,.08);
                    }
                    html, body {
                        margin: 0;
                        height: 100%;
                        background: var(--bg);
                        font-family: Arial, sans-serif;
                    }
                    body {
                        display: flex;
                        flex-direction: column;
                    }
                    .pdf-toolbar {
                        position: sticky;
                        top: 0;
                        z-index: 10;
                        display: flex;
                        justify-content: space-between;
                        align-items: center;
                        gap: 12px;
                        padding: 12px 16px;
                        background: var(--panel);
                        color: var(--text);
                        border-bottom: 1px solid var(--border);
                        box-shadow: 0 6px 14px rgba(0, 0, 0, 0.15);
                    }
                    .pdf-title {
                        font-size: 0.92rem;
                        font-weight: 700;
                        white-space: nowrap;
                        overflow: hidden;
                        text-overflow: ellipsis;
                    }
                    .pdf-actions {
                        display: flex;
                        align-items: center;
                        gap: 10px;
                        flex-wrap: wrap;
                        justify-content: flex-end;
                    }
                    .pdf-toolbar button, .pdf-toolbar a {
                        border: none;
                        border-radius: 999px;
                        padding: 10px 16px;
                        font-weight: 700;
                        cursor: pointer;
                        text-decoration: none;
                        display: inline-flex;
                        align-items: center;
                        justify-content: center;
                        transition: transform 0.15s ease, opacity 0.15s ease;
                    }
                    .pdf-toolbar button:hover, .pdf-toolbar a:hover {
                        transform: translateY(-1px);
                    }
                    .pdf-print {
                        background: #374151;
                        color: white;
                    }
                    .pdf-download {
                        background: var(--primary);
                        color: white;
                    }
                    .pdf-download:hover {
                        background: var(--primary-strong);
                    }
                    .pdf-view {
                        flex: 1;
                        width: 100%;
                        min-height: 70vh;
                        border: 0;
                        background: #fff;
                    }
                    @media (max-width: 640px) {
                        .pdf-toolbar {
                            flex-direction: column;
                            align-items: stretch;
                            padding: 10px 12px;
                        }
                        .pdf-title {
                            white-space: normal;
                            text-align: center;
                        }
                        .pdf-actions {
                            width: 100%;
                            display: grid;
                            grid-template-columns: repeat(2, minmax(0, 1fr));
                            gap: 8px;
                        }
                        .pdf-toolbar button, .pdf-toolbar a {
                            width: 100%;
                            padding: 12px 10px;
                            font-size: 0.92rem;
                        }
                    }
                </style>
            </head>
            <body>
                <div class="pdf-toolbar">
                    <span class="pdf-title">Pré-visualização do relatório</span>
                    <div class="pdf-actions">
                        <button class="pdf-print" type="button" onclick="window.print()">Imprimir</button>
                        <a class="pdf-download" href="${pdfUrl}" download="relatorio-smar.pdf" target="_blank" rel="noopener noreferrer">Baixar PDF</a>
                    </div>
                </div>
                <embed class="pdf-view" src="${pdfUrl}" type="application/pdf" title="Pré-visualização do relatório em PDF">
            </body>
            </html>
        `;

        previewWindow.document.open();
        previewWindow.document.write(html);
        previewWindow.document.close();
    }

    async gerarRelatorio() {
        const btn = document.getElementById('config-btn');
        if (!this.lastResponse) {
            this.showToast('Aguarde os dados carregarem para gerar o relatório.');
            return;
        }
        if (typeof RelatorioPDF === 'undefined') {
            this.showToast('O módulo de relatório não carregou. Recarregue a página.');
            return;
        }
        const original = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
        try {
            await new Promise(resolve => setTimeout(resolve, 30));
            const docPdf = await RelatorioPDF.gerar(this.lastResponse, { output: 'datauristring' });

            if (typeof docPdf === 'string' && docPdf.startsWith('data:')) {
                this.abrirPreviewPdf(docPdf);
            } else {
                console.log('Relatório gerado com sucesso.');
            }
        } catch (error) {
            console.error('Erro ao gerar o PDF:', error);
            try {
                await RelatorioPDF.gerar(this.lastResponse);
            } catch (innerError) {
                this.showToast(`Não foi possível gerar o PDF: ${innerError.message}`);
            }
        } finally {
            btn.disabled = false;
            btn.innerHTML = original;
        }
    }

    renderStatusFontes(fontes) {
        const nomes = { chuva: 'chuva', atmosfera: 'atmosfera', mare: 'maré', estacoes: 'estações' };
        const container = document.querySelector('.header-right');
        if (!container) return;

        let pill = document.getElementById('data-status-pill');
        const lista = Object.entries(fontes || {});
        const fora = lista.filter(([, s]) => !s.ok);
        const emCache = lista.filter(([, s]) => s.ok && s.origem === 'cache');

        if (fora.length === 0 && emCache.length === 0) {
            if (pill) pill.remove();
            return;
        }
        if (!pill) {
            pill = document.createElement('div');
            pill.id = 'data-status-pill';
            container.prepend(pill);
        }
        const detalhe = [...fora, ...emCache].map(([n, s]) => `${nomes[n] || n}: ${s.erro || 'sem detalhe'}`).join('\n');
        if (fora.length) {
            pill.className = 'status-pill erro';
            pill.innerHTML = `<i class="fa-solid fa-plug-circle-xmark"></i> APAC sem dados: ${fora.map(([n]) => nomes[n] || n).join(', ')}`;
        } else {
            pill.className = 'status-pill aviso';
            pill.innerHTML = `<i class="fa-solid fa-clock-rotate-left"></i> Dados em cache: ${emCache.map(([n]) => nomes[n] || n).join(', ')}`;
        }
        pill.title = detalhe;
    }

    // ---------- Mapa e eventos ----------

    initMap() {
        this.map = L.map('map', { zoomControl: false }).setView([-8.0476, -34.8770], 12);
        L.control.zoom({ position: 'topright' }).addTo(this.map);
        this.map.attributionControl.addAttribution('Limites: Prefeitura do Recife (ODbL)');

        this.tileLayer = this.criarTileLayer(this.theme).addTo(this.map);

        this.bairrosLayer = L.geoJSON(null).addTo(this.map);
        this.radaresLayer = L.layerGroup().addTo(this.map);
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

        document.getElementById('config-btn').addEventListener('click', () => this.gerarRelatorio());
        document.getElementById('config-modal-close')?.addEventListener('click', () => this.closeConfigModal());
        document.getElementById('config-modal')?.addEventListener('click', (e) => {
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
            this.lastResponse = data;
            this.renderStatusFontes(data.metadados && data.metadados.fontes);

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

        const riskAlertPill = document.getElementById('risk-alert-pill');
        const riskAlertPillText = document.getElementById('risk-alert-pill-text');

        if (stats.alto_risco > 0) {
            const plural = stats.alto_risco === 1 ? 'bairro' : 'bairros';
            riskAlertPillText.textContent = `${stats.alto_risco} ${plural} em risco`;
            riskAlertPill.style.display = 'inline-flex';
        } else {
            riskAlertPill.style.display = 'none';
        }

        this.lastStats = stats;
        this.renderRiskDistributionChart(stats);
        this.renderRiskIndexByRpaChart(this.bairrosData);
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

    bindBairroLayerEvents(layer, bairro) {
        const abrirPopupRapido = () => {
            const bounds = layer.getBounds();
            if (bounds.isValid()) {
                this.highlightBairro(bairro.id, true);
                layer.openPopup(bounds.getCenter());
            }
        };

        const cancelarPress = () => {
            if (this.bairroTouchTimer) {
                clearTimeout(this.bairroTouchTimer);
                this.bairroTouchTimer = null;
            }
        };

        const iniciarPress = () => {
            cancelarPress();
            this.bairroTouchTimer = setTimeout(() => {
                this.bairroLongPressLocked = true;
                abrirPopupRapido();
            }, 260);
        };

        layer.on({
            click: (event) => {
                if (this.bairroLongPressLocked) {
                    this.bairroLongPressLocked = false;
                    if (event?.originalEvent) event.originalEvent.preventDefault?.();
                    return;
                }
                this.handleBairroClick(bairro.id);
            },
            contextmenu: (event) => {
                if (event?.originalEvent) event.originalEvent.preventDefault?.();
                this.handleBairroClick(bairro.id);
            },
            touchstart: iniciarPress,
            mousedown: iniciarPress,
            touchend: cancelarPress,
            touchmove: cancelarPress,
            mouseup: cancelarPress,
            mouseleave: cancelarPress,
            mouseover: () => this.highlightBairro(bairro.id, false),
            mouseout: () => this.unhighlightBairro()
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
                this.bindBairroLayerEvents(layer, bairro);
            }
        });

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

    renderRiskIndexByRpaChart(bairros) {
        Chart.defaults.color = this.cssVar('--text-secondary', '#A0A0A0');
        const gridColor = this.cssVar('--border-color', '#27272a');
        const ctx = document.getElementById('risk-index-chart').getContext('2d');
        const rpaData = bairros.reduce((acc, bairro) => {
            const rpa = `RPA ${bairro.rpa}`;
            if (!acc[rpa]) { acc[rpa] = { totalIndex: 0, count: 0 }; }
            acc[rpa].totalIndex += bairro.probabilidade_alagamento;
            acc[rpa].count++;
            return acc;
        }, {});

        const sortedRpas = Object.keys(rpaData)
            .map(rpa => ({ name: rpa, avgIndex: rpaData[rpa].totalIndex / rpaData[rpa].count }))
            .sort((a, b) => b.avgIndex - a.avgIndex);

        const data = {
            labels: sortedRpas.map(r => r.name),
            datasets: [{
                label: 'Índice de Severidade Médio (0–100)',
                data: sortedRpas.map(r => r.avgIndex.toFixed(2)),
                backgroundColor: 'rgba(0, 123, 255, 0.6)',
                borderColor: this.cssVar('--accent-blue', '#2563eb'),
                borderWidth: 1
            }]
        };

        if (this.riskIndexChart) this.riskIndexChart.destroy();
        this.riskIndexChart = new Chart(ctx, {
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

    // ---------- Design do modal do bairro (Versão detalhada Tailwind original) ----------

    showBairroDetails(bairro) {
        const modal = document.getElementById('bairro-modal');
        if (!modal) return;

        const recomendacoes = Array.isArray(bairro.recomendacoes) ? bairro.recomendacoes : [];
        const situacao = recomendacoes.find(rec => /^Situação:/i.test(rec));
        const orientacoes = recomendacoes
            .filter(rec => rec !== situacao)
            .map(rec => rec.replace(/^Orientação:\s*/i, ''));
        const orientacoesHtml = orientacoes
            .map(rec => `<li>${rec}</li>`)
            .join('');

        const meteo = bairro.meteo || {};
        const tema = this.getThemeRisco(bairro.nivel_risco);
        const tempoDecorrido = 'Atualizado agora';
        const protocolos = {
            BAIXO: 'Normalidade / Mobilização',
            MODERADO: 'Atenção',
            ALTO: 'Alerta / Alerta Máximo'
        };
        const nivelRisco = (bairro.nivel_risco || '').toUpperCase();
        const protocolo = protocolos[nivelRisco] || 'Orientações preventivas';
        const indiceSeveridade = bairro.probabilidade_alagamento ?? '--';

        modal.innerHTML = `
            <div class="bg-zinc-900 border border-zinc-800 text-zinc-100 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
                <div class="flex items-center justify-between px-6 py-4 border-b border-zinc-800 bg-zinc-900/80">
                    <div>
                        <h2 class="text-lg font-semibold text-white flex items-center gap-2">
                            <span>🌧️</span>
                            Análise de Risco - ${bairro.nome}
                        </h2>
                        <p class="text-xs text-zinc-400 mt-0.5">
                            RPA ${bairro.rpa} • ${tempoDecorrido}
                        </p>
                    </div>
                    <button
                        id="btn-close-modal"
                        class="text-zinc-400 hover:text-white p-1 rounded-lg hover:bg-zinc-800 transition"
                        aria-label="Fechar"
                    >
                        ✕
                    </button>
                </div>

                <div class="p-6 overflow-y-auto space-y-6">
                    <div class="${tema.cardBg} border ${tema.border} rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div>
                            <span class="text-xs font-medium uppercase tracking-wider text-zinc-400">
                                Classificação Atual
                            </span>
                            <div class="flex items-center gap-3 mt-1">
                                <span class="px-2.5 py-1 rounded-full text-xs font-bold ${tema.bg} ${tema.text}">
                                    ${(bairro.nivel_risco || '').toUpperCase()}
                                </span>
                                <span class="text-2xl font-bold text-white whitespace-nowrap">
                                    ${indiceSeveridade} / 100
                                    <span class="text-xs font-normal text-zinc-400 whitespace-nowrap">
                                        índice de risco
                                    </span>
                                </span>
                            </div>
                        </div>
                        <div class="sm:w-48 w-full">
                            <div class="w-full bg-zinc-800 h-2.5 rounded-full overflow-hidden">
                                <div
                                    class="${tema.bar} h-full rounded-full transition-all"
                                    style="width: ${Math.max(0, Math.min(100, Number(bairro.probabilidade_alagamento) || 0))}%"
                                ></div>
                            </div>
                            <span class="text-[11px] text-zinc-400 block mt-1 text-right">
                                Escala do índice
                            </span>
                        </div>
                    </div>

                    <section class="risk-guidance" aria-label="Cenário e orientações">
                        <i class="fa-solid fa-circle-info risk-guidance-icon" aria-hidden="true"></i>
                        <div class="risk-guidance-content">
                            <h3>
                                Cenário e orientação — ${protocolo}
                            </h3>
                            <p class="risk-situation"><strong>Situação:</strong> ${situacao ? situacao.replace(/^Situação:\s*/i, '') : 'Acompanhe as condições locais e os avisos oficiais.'}</p>
                            <p class="risk-guidance-label"><strong>Orientação para esta classificação:</strong></p>
                            <ul>
                                ${orientacoesHtml || '<li>Nenhuma recomendação disponível.</li>'}
                            </ul>
                        </div>
                    </section>

                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div class="bg-zinc-800/40 border border-zinc-800 p-3 rounded-xl">
                            <span class="text-[11px] text-zinc-400 uppercase tracking-wide">
                                Nível do Mar
                            </span>
                            <p class="text-lg font-bold text-white mt-1">
                                ${Number(bairro.nivel_mar || 0).toFixed(2)}
                                <span class="text-xs font-normal text-zinc-400">m</span>
                            </p>
                            <span class="text-[10px] text-zinc-500">Tábua de maré</span>
                        </div>
                        <div class="bg-zinc-800/40 border border-zinc-800 p-3 rounded-xl">
                            <span class="text-[11px] text-zinc-400 uppercase tracking-wide">
                                Vulnerabilidade
                            </span>
                            <p class="text-lg font-bold text-white mt-1">
                                ${Number(bairro.vulnerabilidade || 0).toFixed(2)}
                                <span class="text-xs font-normal text-zinc-400">x</span>
                            </p>
                            <span class="text-[10px] text-zinc-500">Fator local</span>
                        </div>
                        <div class="bg-zinc-800/40 border border-zinc-800 p-3 rounded-xl">
                            <span class="text-[11px] text-zinc-400 uppercase tracking-wide">
                                Chuva (1h)
                            </span>
                            <p class="text-lg font-bold text-white mt-1">
                                ${Number(meteo.chuva_1h || 0).toFixed(1)}
                                <span class="text-xs font-normal text-zinc-400">mm</span>
                            </p>
                            <span class="text-[10px] text-zinc-500">Tempo real</span>
                        </div>
                        <div class="bg-zinc-800/40 border border-zinc-800 p-3 rounded-xl">
                            <span class="text-[11px] text-zinc-400 uppercase tracking-wide">
                                Chuva (24h)
                            </span>
                            <p class="text-lg font-bold text-cyan-400 mt-1">
                                ${Number(meteo.chuva_24h || 0).toFixed(1)}
                                <span class="text-xs font-normal text-zinc-400">mm</span>
                            </p>
                            <span class="text-[10px] text-zinc-500">Acumulado</span>
                        </div>
                    </div>

                    <div class="bg-zinc-800/20 border border-zinc-800/60 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div>
                            <span class="text-zinc-500">Temp:</span>
                            <span class="text-zinc-200 font-semibold ml-1">
                                ${this.temValor(meteo.temperatura) ? Number(meteo.temperatura).toFixed(1) + ' °C' : '--'}
                            </span>
                        </div>
                        <div class="h-3 w-px bg-zinc-800 hidden sm:block"></div>
                        <div>
                            <span class="text-zinc-500">Umidade:</span>
                            <span class="text-zinc-200 font-semibold ml-1">
                                ${this.temValor(meteo.umidade) ? Number(meteo.umidade).toFixed(0) + '%' : '--'}
                            </span>
                        </div>
                        <div class="h-3 w-px bg-zinc-800 hidden sm:block"></div>
                        <div>
                            <span class="text-zinc-500">Vento:</span>
                            <span class="text-zinc-200 font-semibold ml-1">
                                ${this.temValor(meteo.vento_velocidade) ? Number(meteo.vento_velocidade).toFixed(1) + ' ' + UNIDADE_VENTO : '--'}
                            </span>
                            <span class="text-zinc-500 ml-1">
                                ${this.temValor(meteo.vento_direcao) ? '• ' + this.formatarDirecaoVento(meteo.vento_direcao) : ''}
                            </span>
                        </div>
                    </div>

                    <details class="group bg-zinc-800/20 border border-zinc-800/60 rounded-xl overflow-hidden transition">
                        <summary class="flex items-center justify-between p-4 cursor-pointer text-xs font-medium text-zinc-300 hover:text-white select-none">
                            <span class="flex items-center gap-2">
                                <span>📡</span>
                                Detalhes das Estações (IDW)
                            </span>
                            <span class="text-zinc-500 group-open:rotate-180 transition-transform">
                                ▼
                            </span>
                        </summary>
                        <div class="px-4 pb-4 pt-1 space-y-4 text-xs">
                            <div>
                                <span class="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider block mb-2">
                                    Precipitação
                                </span>
                                <div class="overflow-x-auto">
                                    <table class="w-full text-left text-zinc-300">
                                        <thead class="border-b border-zinc-800 text-[10px] text-zinc-500 uppercase">
                                            <tr>
                                                <th class="py-1.5">Estação</th>
                                                <th class="py-1.5 text-right">Dist.</th>
                                                <th class="py-1.5 text-right">1h</th>
                                                <th class="py-1.5 text-right">3h</th>
                                                <th class="py-1.5 text-right">6h</th>
                                                <th class="py-1.5 text-right">24h</th>
                                            </tr>
                                        </thead>
                                        <tbody class="divide-y divide-zinc-800/40">
                                            ${this.renderLinhasTabelaTailwind(bairro.estacoes_proximas, [
                                                { valor: e => this.formatarTexto(e.precipitacao_1h, 'mm', 1) },
                                                { valor: e => this.formatarTexto(e.precipitacao_3h, 'mm', 1) },
                                                { valor: e => this.formatarTexto(e.precipitacao_6h, 'mm', 1) },
                                                { valor: e => this.formatarTexto(e.precipitacao_24h, 'mm', 1), destaque: true }
                                            ])}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    </details>
                </div>
                <div class="px-5 py-2.5 text-xs text-zinc-400 border-t border-zinc-800">
                    <strong>Fonte dos estágios e orientações:</strong> <a class="underline" href="https://acaoinverno.recife.pe.gov.br/" target="_blank" rel="noopener noreferrer">Ação Inverno — Prefeitura do Recife</a>.
                </div>
            </div>
        `;

        modal.classList.remove('opacity-0', 'invisible');
        modal.classList.add('opacity-100', 'visible');

        document.getElementById('btn-close-modal')?.addEventListener('click', () => this.closeModal());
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
        const modal = document.getElementById('bairro-modal');
        if (modal) {
            modal.classList.remove('opacity-100', 'visible');
            modal.classList.add('opacity-0', 'invisible');
        }
        this.unhighlightBairro();
    }

    async openConfigModal() {
        alert("O painel de configurações estará disponível na próxima versão!");
    }

    closeConfigModal() {
        document.getElementById('config-modal')?.classList.remove('visible');
    }

    startAutoRefresh() {
        if (this.autoRefreshInterval) clearInterval(this.autoRefreshInterval);
        this.autoRefreshInterval = setInterval(async () => {
            await this.loadData();
        }, 300000);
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
        if (!container) return;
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