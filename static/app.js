// Define a cor padrão da fonte para todos os gráficos (Chart.js)
Chart.defaults.color = '#FFFFFF';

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

        this.riskColors = {
            ALTO: 'rgba(229, 62, 62, 1)',
            MODERADO: 'rgba(221, 107, 32, 1)',
            BAIXO: 'rgba(56, 161, 105, 1)'
        };
        this.init();
    }

    async init() {
        this.initMap();
        this.bindEvents();
        await this.loadGeoData();
        await this.loadData();
        this.startAutoRefresh();
    }

    initMap() {
        this.map = L.map('map', { zoomControl: false }).setView([-8.0476, -34.8770], 12);
        L.control.zoom({ position: 'topright' }).addTo(this.map);
        
        // Mapa base escuro
        L.tileLayer('https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png', {
            maxZoom: 20,
            attribution: '&copy; <a href="https://stadiamaps.com/">Stadia Maps</a>, &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="http://openstreetmap.org">OpenStreetMap</a> contributors'
        }).addTo(this.map);
        
        this.bairrosLayer = L.geoJSON(null).addTo(this.map);
        this.radaresLayer = L.layerGroup().addTo(this.map); // Agora os radares ficam soltos e independentes!
        this.pontosAlagamentoLayer = L.layerGroup().addTo(this.map);
    }

    bindEvents() {
        document.getElementById('rpa-filter').addEventListener('change', () => this.applyFilters());
        document.getElementById('risk-filter').addEventListener('change', () => this.applyFilters());
        document.getElementById('refresh-btn').addEventListener('click', () => this.loadData(true));
        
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
        const ctx = document.getElementById('risk-chart').getContext('2d');
        const data = {
            labels: ['Alto Risco', 'Moderado', 'Baixo'],
            datasets: [{
                data: [stats.alto_risco, stats.moderado_risco, stats.baixo_risco],
                backgroundColor: [this.riskColors.ALTO, this.riskColors.MODERADO, this.riskColors.BAIXO],
                borderColor: 'var(--dark-card)',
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
                    legend: { display: true, position: 'bottom', labels: { color: 'var(--text-secondary, #A0A0A0)' } },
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
                borderColor: 'var(--highlight-color, #FFFFFF)',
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
                    x: { max: 100, grid: { color: 'var(--border-color)' } },
                    y: { grid: { color: 'var(--border-color)' } }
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

    showBairroDetails(bairro) {
        document.getElementById('modal-title').innerText = bairro.nome;
        const modalBody = document.getElementById('modal-body');
        const recomendacoesHtml = bairro.recomendacoes.map(rec => `<li>${rec}</li>`).join('');
        
        let vulnerabilidadeStyle = '';
        if (bairro.vulnerabilidade > 1.2) vulnerabilidadeStyle = 'color: var(--accent-red); font-weight: bold;';
        else if (bairro.vulnerabilidade > 1.0) vulnerabilidadeStyle = 'color: var(--accent-orange); font-weight: bold;';

        // Geração da lista de estações interpoladas que afetam este bairro
        const estacoesHtml = bairro.estacoes_proximas && bairro.estacoes_proximas.length > 0
            ? bairro.estacoes_proximas.map(e => `<span class="risk-badge baixo" style="background: var(--accent-blue); margin-right: 5px; margin-bottom: 5px; display: inline-block;">${e.nome}</span>`).join('')
            : '<span>Nenhuma estação associada</span>';

        // Modal sem métricas de chuva porque elas já aparecem no popup e mapa base,
        // mas com placeholders para vento/húmidade dos radares (como solicitado).
        modalBody.innerHTML = `
            <div class="detail-group">
                <h4><i class="fa-solid fa-chart-line"></i> Análise de Risco</h4>
                <div class="detail-grid">
                    <div class="detail-item"><strong>Nível de Risco:</strong><span class="risk-badge ${bairro.nivel_risco.toLowerCase()}">${bairro.nivel_risco}</span></div>
                    <div class="detail-item"><strong>Prob. Alagamento:</strong><span>${bairro.probabilidade_alagamento}%</span></div>
                </div>
            </div>
            
            <div class="detail-group">
                <h4><i class="fa-solid fa-database"></i> Fatores Locais</h4>
                <div class="detail-grid">
                    <div class="detail-item"><strong>Nível do Mar (Tábua):</strong><span>${bairro.nivel_mar.toFixed(2)}m</span></div>
                    <div class="detail-item"><strong>Fator Vulnerab.:</strong><span style="${vulnerabilidadeStyle}">${bairro.vulnerabilidade.toFixed(2)}x</span></div>
                </div>
            </div>
            
            <div class="detail-group">
                <h4><i class="fa-solid fa-tower-broadcast"></i> Radar e Atmosfera</h4>
                <div class="detail-grid">
                    <!-- Placeholders para métricas atmosféricas solicitadas -->
                    <div class="detail-item"><strong>Vento (Velocidade):</strong><span style="color: var(--text-secondary);">-- km/h (S/ Dados)</span></div>
                    <div class="detail-item"><strong>Húmidade Relativa:</strong><span style="color: var(--text-secondary);">-- % (S/ Dados)</span></div>
                </div>
                
                <div class="detail-item" style="display: block; margin-top: 15px;">
                    <div style="margin-bottom: 10px; font-size: 0.9em; color: var(--text-secondary);">
                        As métricas pluviais foram interpoladas a partir destas estações vizinhas (IDW):
                    </div>
                    <div>${estacoesHtml}</div>
                </div>
            </div>
            
            <div class="recommendations"><h4><i class="fa-solid fa-circle-info"></i> Recomendações</h4><ul>${recomendacoesHtml}</ul></div>`;
        
        document.getElementById('bairro-modal').classList.add('visible');
    }

    createBairroPopupContent(bairro) {
        return `
        <div style="font-size: 1.1em; font-weight: bold; margin-bottom: 5px;">${bairro.nome}</div>
        <div>Risco: <span style="font-weight: bold; color: ${this.riskColors[bairro.nivel_risco]}">${bairro.nivel_risco}</span></div>
        <hr style="border: none; border-top: 1px solid var(--border-color); margin: 5px 0;">
        <div style="font-size: 0.8em; color: var(--text-secondary);">
            <strong>Estações de Referência (IDW):</strong><br>
            ${bairro.estacoes_proximas && bairro.estacoes_proximas.length > 0 
                ? bairro.estacoes_proximas.map(e => `<span>- ${e.nome}</span>`).join('<br>') 
                : 'Nenhuma'}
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