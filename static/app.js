/* ============================================================
   S.M.A.R. — Dashboard de Monitoramento de Alagamentos
   Tema claro/escuro + mapa base alternável
   ============================================================ */

const UNIDADE_VENTO = 'm/s';

const TEMA_PADRAO = 'dark';
const CHAVE_TEMA = 'smar-theme';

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

class FloodMonitoringApp {

    constructor() {
        this.bairrosData = [];
        this.radaresData = [];
        this.pontosAlagamentoData = [];
        this.geoData = null;

        this.map = null;
        this.baseLayer = null;
        this.bairrosLayer = null;
        this.radaresLayer = null;
        this.pontosAlagamentoLayer = null;

        this.autoRefreshInterval = null;

        this.riskChart = null;
        this.probabilityChart = null;
        this.stats = null;

        this.highlightedLayer = null;

        this.temaAtual = TEMA_PADRAO;

        this.riskColors = {
            ALTO: 'rgba(229, 62, 62, 1)',
            MODERADO: 'rgba(221, 107, 32, 1)',
            BAIXO: 'rgba(56, 161, 105, 1)'
        };

        this.init();
    }

    async init() {
        this.initTheme();
        this.initMap();
        this.bindEvents();

        await this.loadGeoData();
        await this.loadData();

        this.startAutoRefresh();
    }

    /* ============================================================
       TEMA
       ============================================================ */

    initTheme() {
        let tema = TEMA_PADRAO;

        try {
            const salvo = localStorage.getItem(CHAVE_TEMA);

            if (salvo === 'light' || salvo === 'dark') {
                tema = salvo;
            }
        } catch (error) {
            console.warn(
                'Não foi possível acessar o localStorage:',
                error
            );
        }

        this.applyTheme(tema, false);
    }

    toggleTheme() {
        const novoTema =
            this.temaAtual === 'dark'
                ? 'light'
                : 'dark';

        this.applyTheme(novoTema, true);
    }

    applyTheme(tema, salvar = true) {
        if (tema !== 'light' && tema !== 'dark') {
            tema = TEMA_PADRAO;
        }

        this.temaAtual = tema;

        document.documentElement.setAttribute(
            'data-theme',
            tema
        );

        if (salvar) {
            try {
                localStorage.setItem(
                    CHAVE_TEMA,
                    tema
                );
            } catch (error) {
                console.warn(
                    'Não foi possível salvar o tema:',
                    error
                );
            }
        }

        this.updateThemeButton();
        this.updateChartDefaults();

        if (this.map) {
            this.changeBaseLayer();
        }

        if (this.stats) {
            this.renderRiskDistributionChart(
                this.stats
            );

            this.renderProbabilityByRpaChart(
                this.bairrosData
            );
        }

        setTimeout(() => {
            if (this.map) {
                this.map.invalidateSize();
            }
        }, 100);
    }

    updateThemeButton() {
        const button =
            document.getElementById('theme-btn');

        if (!button) return;

        const icon =
            button.querySelector('i');

        if (this.temaAtual === 'light') {

            button.title =
                'Ativar tema escuro';

            button.setAttribute(
                'aria-label',
                'Ativar tema escuro'
            );

            if (icon) {
                icon.className =
                    'fa-solid fa-moon';
            }

        } else {

            button.title =
                'Ativar tema claro';

            button.setAttribute(
                'aria-label',
                'Ativar tema claro'
            );

            if (icon) {
                icon.className =
                    'fa-solid fa-sun';
            }
        }
    }

    updateChartDefaults() {
        const root =
            getComputedStyle(
                document.documentElement
            );

        Chart.defaults.color =
            root
                .getPropertyValue('--chart-text')
                .trim() ||
            (
                this.temaAtual === 'light'
                    ? '#18181b'
                    : '#ffffff'
            );

        Chart.defaults.borderColor =
            root
                .getPropertyValue('--border-color')
                .trim() ||
            (
                this.temaAtual === 'light'
                    ? '#dcdfe6'
                    : '#27272a'
            );
    }

    getThemeCSSVariable(
        name,
        fallback
    ) {
        const value =
            getComputedStyle(
                document.documentElement
            )
                .getPropertyValue(name)
                .trim();

        return value || fallback;
    }

    getChartTheme() {
        return {
            text: this.getThemeCSSVariable(
                '--chart-text',
                this.temaAtual === 'light'
                    ? '#18181b'
                    : '#ffffff'
            ),

            muted: this.getThemeCSSVariable(
                '--text-secondary',
                this.temaAtual === 'light'
                    ? '#52525b'
                    : '#a1a1aa'
            ),

            border: this.getThemeCSSVariable(
                '--border-color',
                this.temaAtual === 'light'
                    ? '#dcdfe6'
                    : '#27272a'
            ),

            highlight: this.getThemeCSSVariable(
                '--highlight-color',
                this.temaAtual === 'light'
                    ? '#18181b'
                    : '#ffffff'
            )
        };
    }

    /* ============================================================
       MAPA
       ============================================================ */

    criarTileLayer(tema) {
        const config =
            TILES[tema] || TILES.dark;

        return L.tileLayer(
            config.url,
            {
                maxZoom: 19,
                attribution:
                    config.attribution
            }
        );
    }

    changeBaseLayer() {
        if (!this.map) return;

        if (this.baseLayer) {
            this.map.removeLayer(
                this.baseLayer
            );
        }

        this.baseLayer =
            this.criarTileLayer(
                this.temaAtual
            );

        this.baseLayer.addTo(
            this.map
        );

        this.baseLayer.bringToBack();
    }

    initMap() {
        this.map =
            L.map('map', {
                zoomControl: false
            })
                .setView(
                    [-8.0476, -34.8770],
                    12
                );

        L.control.zoom({
            position: 'topright'
        }).addTo(this.map);

        this.baseLayer =
            this.criarTileLayer(
                this.temaAtual
            );

        this.baseLayer.addTo(
            this.map
        );

        setTimeout(() => {
            if (this.map) {
                this.map.invalidateSize();
            }
        }, 200);

        this.bairrosLayer =
            L.geoJSON(null)
                .addTo(this.map);

        this.radaresLayer =
            L.layerGroup()
                .addTo(this.map);

        this.pontosAlagamentoLayer =
            L.layerGroup()
                .addTo(this.map);
    }

    /* ============================================================
       HELPERS DE FORMATAÇÃO
       ============================================================ */

    temValor(valor) {
        return (
            valor !== null &&
            valor !== undefined &&
            valor !== '' &&
            !Number.isNaN(Number(valor))
        );
    }

    formatarTexto(
        valor,
        unidade = '',
        casas = 1
    ) {
        if (!this.temValor(valor)) {
            return '--';
        }

        return `${Number(valor).toFixed(casas)}${
            unidade
                ? ' ' + unidade
                : ''
        }`;
    }

    renderMetrica(
        valor,
        unidade = '',
        casas = 1
    ) {
        if (!this.temValor(valor)) {
            return `
                <span class="text-zinc-500">
                    -- (S/ Dados)
                </span>
            `;
        }

        return `
            <span class="text-white font-bold">
                ${this.formatarTexto(
                    valor,
                    unidade,
                    casas
                )}
            </span>
        `;
    }

    grausParaCardeal(graus) {
        const pontos = [
            'N',
            'NE',
            'L',
            'SE',
            'S',
            'SO',
            'O',
            'NO'
        ];

        const indice =
            Math.round(
                (
                    (
                        (
                            Number(graus) % 360
                        ) + 360
                    ) % 360
                ) / 45
            ) % 8;

        return pontos[indice];
    }

    formatarDirecaoVento(graus) {
        if (!this.temValor(graus)) {
            return '--';
        }

        return `${Number(graus).toFixed(0)}° (${this.grausParaCardeal(graus)})`;
    }

    /* ============================================================
       HELPERS DE RISCO
       ============================================================ */

    getThemeRisco(nivel) {
        const temas = {

            ALTO: {
                bg: 'bg-red-500',
                text: 'text-red-950',
                border: 'border-red-800/40',
                cardBg: 'bg-red-950/20',
                bar: 'bg-red-500'
            },

            MODERADO: {
                bg: 'bg-amber-500',
                text: 'text-amber-950',
                border: 'border-amber-800/40',
                cardBg: 'bg-amber-950/20',
                bar: 'bg-amber-500'
            },

            BAIXO: {
                bg: 'bg-emerald-500',
                text: 'text-emerald-950',
                border: 'border-emerald-800/40',
                cardBg: 'bg-emerald-950/20',
                bar: 'bg-emerald-500'
            }
        };

        return (
            temas[
                (nivel || '').toUpperCase()
            ] ||
            temas.BAIXO
        );
    }

    renderLinhasTabelaTailwind(
        estacoes,
        colunas
    ) {
        const estacoesFiltradas =
            (estacoes || [])
                .filter(
                    e =>
                        Number(
                            e.distancia_km
                        ) <= 8.5
                );

        if (
            estacoesFiltradas.length === 0
        ) {
            return `
                <tr>
                    <td
                        colspan="${colunas.length + 2}"
                        class="py-4 text-center text-zinc-500"
                    >
                        Nenhuma estação no raio de 8.5km.
                    </td>
                </tr>
            `;
        }

        return estacoesFiltradas
            .map(e => `
                <tr>

                    <td class="py-2 text-zinc-200">
                        ${e.nome ?? '--'}
                    </td>

                    <td class="text-right text-zinc-400">
                        ${this.formatarTexto(
                            e.distancia_km,
                            'km',
                            1
                        )}
                    </td>

                    ${colunas.map(c => `
                        <td
                            class="text-right ${
                                c.destaque
                                    ? 'text-cyan-400 font-medium'
                                    : 'text-zinc-300'
                            }"
                        >
                            ${c.valor(e)}
                        </td>
                    `).join('')}

                </tr>
            `)
            .join('');
    }

    /* ============================================================
       EVENTOS
       ============================================================ */

    bindEvents() {

        document
            .getElementById('rpa-filter')
            ?.addEventListener(
                'change',
                () => this.applyFilters()
            );

        document
            .getElementById('risk-filter')
            ?.addEventListener(
                'change',
                () => this.applyFilters()
            );

        document
            .getElementById('refresh-btn')
            ?.addEventListener(
                'click',
                () => this.loadData(true)
            );

        document
            .getElementById('theme-btn')
            ?.addEventListener(
                'click',
                () => this.toggleTheme()
            );

        document
            .getElementById('bairro-modal')
            ?.addEventListener(
                'click',
                e => {
                    if (
                        e.target.id ===
                        'bairro-modal'
                    ) {
                        this.closeModal();
                    }
                }
            );

        document
            .getElementById('config-btn')
            ?.addEventListener(
                'click',
                () => this.openConfigModal()
            );

        document
            .getElementById(
                'config-modal-close'
            )
            ?.addEventListener(
                'click',
                () => this.closeConfigModal()
            );

        document
            .getElementById('config-modal')
            ?.addEventListener(
                'click',
                e => {
                    if (
                        e.target.id ===
                        'config-modal'
                    ) {
                        this.closeConfigModal();
                    }
                }
            );

        document
            .getElementById('search-bairro')
            ?.addEventListener(
                'input',
                () => this.applyFilters()
            );
    }

    /* ============================================================
       DADOS
       ============================================================ */

    async loadGeoData() {
        if (this.geoData) return;

        try {

            const response =
                await fetch(
                    '/api/geo/bairros'
                );

            if (!response.ok) {
                throw new Error(
                    'Falha ao carregar dados geográficos'
                );
            }

            this.geoData =
                await response.json();

        } catch (error) {

            console.error(
                'Erro ao carregar GeoJSON:',
                error
            );

            alert(
                'Erro crítico: Não foi possível carregar o mapa dos bairros.'
            );
        }
    }

    async loadData(force = false) {

        const refreshBtn =
            document.getElementById(
                'refresh-btn'
            );

        if (refreshBtn) {
            refreshBtn.disabled = true;

            refreshBtn.innerHTML =
                '<i class="fa-solid fa-rotate fa-spin"></i> Carregando...';
        }

        try {

            if (force) {
                await fetch(
                    '/api/clear-cache',
                    {
                        method: 'POST'
                    }
                );
            }

            const response =
                await fetch(
                    '/api/dados'
                );

            if (!response.ok) {
                throw new Error(
                    `Erro na API: ${response.statusText}`
                );
            }

            const data =
                await response.json();

            this.checkForNewHighRisk(
                data.bairros
            );

            this.bairrosData =
                Array.isArray(
                    data.bairros
                )
                    ? data.bairros
                    : [];

            this.radaresData =
                Array.isArray(
                    data.radares
                )
                    ? data.radares
                    : [];

            this.pontosAlagamentoData =
                Array.isArray(
                    data.pontos_alagamento
                )
                    ? data.pontos_alagamento
                    : [];

            this.renderDashboard(data);
            this.applyFilters();

        } catch (error) {

            console.error(
                'Erro ao carregar dados:',
                error
            );

            alert(
                'Não foi possível carregar os dados. Tente novamente mais tarde.'
            );

        } finally {

            if (refreshBtn) {

                refreshBtn.disabled = false;

                refreshBtn.innerHTML =
                    '<i class="fa-solid fa-rotate"></i> Atualizar Dados';
            }
        }
    }

    applyFilters() {

        const rpaFilter =
            document.getElementById(
                'rpa-filter'
            )?.value || 'all';

        const riskFilter =
            document.getElementById(
                'risk-filter'
            )?.value || 'all';

        const searchTerm =
            document
                .getElementById(
                    'search-bairro'
                )
                ?.value
                .toLowerCase()
                .trim() || '';

        const filtered =
            this.bairrosData.filter(
                b =>
                    (
                        rpaFilter === 'all' ||
                        String(b.rpa) ===
                            rpaFilter
                    ) &&

                    (
                        riskFilter === 'all' ||
                        b.nivel_risco ===
                            riskFilter
                    ) &&

                    (
                        searchTerm === '' ||
                        String(
                            b.nome || ''
                        )
                            .toLowerCase()
                            .includes(
                                searchTerm
                            )
                    )
            );

        this.renderBairrosList(
            filtered
        );

        this.updateMap(
            filtered
        );
    }

    renderDashboard(data) {

        const stats =
            data.estatisticas || {};

        this.stats = stats;

        document
            .getElementById(
                'total-monitored'
            )
            .textContent =
            stats.total_bairros ?? 0;

        document
            .getElementById(
                'total-high-risk'
            )
            .textContent =
            stats.alto_risco ?? 0;

        document
            .getElementById(
                'total-medium-risk'
            )
            .textContent =
            stats.moderado_risco ?? 0;

        if (
            data.previsao_gerada_em
        ) {

            const dataHora =
                new Date(
                    data.previsao_gerada_em
                );

            document
                .getElementById(
                    'last-update'
                )
                .textContent =
                dataHora.toLocaleTimeString(
                    'pt-BR'
                );
        }

        const alertBanner =
            document.getElementById(
                'alert-banner'
            );

        const alertBannerText =
            document.getElementById(
                'alert-banner-text'
            );

        if (
            (stats.alto_risco ?? 0) > 0
        ) {

            const plural =
                stats.alto_risco === 1
                    ? 'bairro'
                    : 'bairros';

            alertBannerText.textContent =
                `ALERTA: ${stats.alto_risco} ${plural} em ALTO RISCO!`;

            alertBanner.style.display =
                'flex';

        } else {

            alertBanner.style.display =
                'none';
        }

        this.renderRiskDistributionChart(
            stats
        );

        this.renderProbabilityByRpaChart(
            this.bairrosData
        );
    }

    /* ============================================================
       LISTA
       ============================================================ */

    renderBairrosList(
        filteredBairros
    ) {

        const listContainer =
            document.getElementById(
                'bairros-list'
            );

        if (!listContainer) return;

        listContainer.innerHTML = '';

        if (
            filteredBairros.length === 0
        ) {

            listContainer.innerHTML =
                '<p style="color: var(--text-secondary); text-align: center;">Nenhuma área encontrada.</p>';

            return;
        }

        filteredBairros.forEach(
            bairro => {

                const item =
                    document.createElement(
                        'div'
                    );

                item.className =
                    'bairro-item';

                item.dataset.id =
                    bairro.id;

                item.innerHTML = `
                    <div class="bairro-header">

                        <div class="bairro-name">
                            ${bairro.nome}
                        </div>

                        <div class="risk-badge ${
                            String(
                                bairro.nivel_risco ||
                                ''
                            ).toLowerCase()
                        }">
                            ${bairro.nivel_risco}
                        </div>

                    </div>
                `;

                item.addEventListener(
                    'click',
                    () =>
                        this.handleBairroClick(
                            bairro.id
                        )
                );

                item.addEventListener(
                    'mouseover',
                    () =>
                        this.highlightBairro(
                            bairro.id,
                            true
                        )
                );

                item.addEventListener(
                    'mouseout',
                    () =>
                        this.unhighlightBairro()
                );

                listContainer.appendChild(
                    item
                );
            }
        );
    }

    /* ============================================================
       MAPA / CAMADAS
       ============================================================ */

    updateMap(
        filteredBairros
    ) {

        this.bairrosLayer.clearLayers();

        this.radaresLayer.clearLayers();

        this.pontosAlagamentoLayer
            .clearLayers();

        if (!this.geoData) return;

        const filteredIds =
            new Set(
                filteredBairros.map(
                    b => b.id
                )
            );

        this.bairrosLayer.addData(
            this.geoData
        );

        this.bairrosLayer.eachLayer(
            layer => {

                const id =
                    layer.feature
                        .properties
                        .bairro_cod;

                const bairro =
                    this.bairrosData.find(
                        b => b.id === id
                    );

                if (!bairro) return;

                const riskColor =
                    this.riskColors[
                        bairro.nivel_risco
                    ] ||
                    'rgba(128, 128, 128, 1)';

                layer.setStyle({
                    weight: 1.5,
                    color: riskColor,
                    fillColor: riskColor,
                    fillOpacity:
                        filteredIds.has(id)
                            ? 0.6
                            : 0.2
                });

                layer.bindPopup(
                    this.createBairroPopupContent(
                        bairro
                    )
                );

                layer.on({

                    click: () =>
                        this.handleBairroClick(
                            bairro.id
                        ),

                    mouseover: () =>
                        this.highlightBairro(
                            bairro.id,
                            false
                        ),

                    mouseout: () =>
                        this.unhighlightBairro()
                });
            }
        );

        this.radaresData.forEach(
            radar => {

                const radarIcon =
                    L.divIcon({
                        className:
                            'custom-div-icon',

                        html: `
                            <div style="
                                background-color: var(--accent-blue);
                                width: 12px;
                                height: 12px;
                                border-radius: 50%;
                                border: 2px solid #fff;
                            "></div>
                        `,

                        iconSize: [
                            12,
                            12
                        ]
                    });

                L.marker(
                    [
                        radar.latitude,
                        radar.longitude
                    ],
                    {
                        icon: radarIcon
                    }
                )
                    .addTo(
                        this.radaresLayer
                    )
                    .bindPopup(
                        `<b>${radar.nome}</b>`
                    );
            }
        );
    }

    /* ============================================================
       GRÁFICOS
       ============================================================ */

    renderRiskDistributionChart(
        stats
    ) {

        const canvas =
            document.getElementById(
                'risk-chart'
            );

        if (!canvas) return;

        const ctx =
            canvas.getContext('2d');

        if (this.riskChart) {
            this.riskChart.destroy();
        }

        const theme =
            this.getChartTheme();

        this.riskChart =
            new Chart(
                ctx,
                {
                    type: 'doughnut',

                    data: {
                        labels: [
                            'Alto Risco',
                            'Moderado',
                            'Baixo'
                        ],

                        datasets: [
                            {
                                data: [
                                    stats.alto_risco ?? 0,
                                    stats.moderado_risco ?? 0,
                                    stats.baixo_risco ?? 0
                                ],

                                backgroundColor: [
                                    this.riskColors.ALTO,
                                    this.riskColors.MODERADO,
                                    this.riskColors.BAIXO
                                ],

                                borderWidth: 0
                            }
                        ]
                    },

                    options: {
                        responsive: true,
                        maintainAspectRatio: false,

                        plugins: {

                            legend: {
                                position:
                                    'bottom',

                                labels: {
                                    color:
                                        theme.text,

                                    font: {
                                        size: 12,
                                        weight:
                                            '500'
                                    },

                                    padding: 12,

                                    usePointStyle:
                                        true
                                }
                            },

                            tooltip: {

                                titleColor:
                                    theme.text,

                                bodyColor:
                                    theme.text,

                                backgroundColor:
                                    this.getThemeCSSVariable(
                                        '--chart-tooltip-bg',
                                        this.temaAtual ===
                                        'light'
                                            ? '#ffffff'
                                            : '#18181b'
                                    ),

                                borderColor:
                                    theme.border,

                                borderWidth: 1
                            }
                        }
                    }
                }
            );
    }

    renderProbabilityByRpaChart(
        bairros
    ) {

        const canvas =
            document.getElementById(
                'probability-chart'
            );

        if (!canvas) return;

        const ctx =
            canvas.getContext('2d');

        const rpaData =
            bairros.reduce(
                (acc, bairro) => {

                    const rpa =
                        `RPA ${bairro.rpa}`;

                    if (!acc[rpa]) {
                        acc[rpa] = {
                            totalProb: 0,
                            count: 0
                        };
                    }

                    const prob =
                        Number(
                            bairro.probabilidade_alagamento
                        );

                    if (
                        Number.isFinite(
                            prob
                        )
                    ) {
                        acc[rpa]
                            .totalProb +=
                            prob;

                        acc[rpa]
                            .count++;
                    }

                    return acc;
                },
                {}
            );

        const sortedRpas =
            Object.keys(rpaData)
                .filter(
                    rpa =>
                        rpaData[rpa]
                            .count > 0
                )
                .map(
                    rpa => ({
                        name: rpa,

                        avgProb:
                            rpaData[rpa]
                                .totalProb /
                            rpaData[rpa]
                                .count
                    })
                )
                .sort(
                    (a, b) =>
                        b.avgProb -
                        a.avgProb
                );

        const theme =
            this.getChartTheme();

        const data = {

            labels:
                sortedRpas.map(
                    r => r.name
                ),

            datasets: [
                {
                    label:
                        'Prob. Média de Alagamento (%)',

                    data:
                        sortedRpas.map(
                            r =>
                                Number(
                                    r.avgProb.toFixed(
                                        2
                                    )
                                )
                        ),

                    backgroundColor:
                        this.temaAtual ===
                        'light'
                            ? 'rgba(37, 99, 235, 0.60)'
                            : 'rgba(0, 123, 255, 0.60)',

                    borderColor:
                        theme.highlight,

                    borderWidth: 1
                }
            ]
        };

        if (
            this.probabilityChart
        ) {
            this.probabilityChart.destroy();
        }

        this.probabilityChart =
            new Chart(
                ctx,
                {
                    type: 'bar',

                    data,

                    options: {

                        indexAxis: 'y',

                        responsive: true,

                        maintainAspectRatio:
                            false,

                        scales: {

                            x: {

                                max: 100,

                                ticks: {
                                    color:
                                        theme.muted
                                },

                                grid: {
                                    color:
                                        theme.border
                                }
                            },

                            y: {

                                ticks: {
                                    color:
                                        theme.muted
                                },

                                grid: {
                                    color:
                                        theme.border
                                }
                            }
                        },

                        plugins: {

                            legend: {
                                display: false
                            },

                            tooltip: {

                                titleColor:
                                    theme.text,

                                bodyColor:
                                    theme.text,

                                backgroundColor:
                                    this.getThemeCSSVariable(
                                        '--chart-tooltip-bg',
                                        this.temaAtual ===
                                        'light'
                                            ? '#ffffff'
                                            : '#18181b'
                                    ),

                                borderColor:
                                    theme.border,

                                borderWidth: 1
                            }
                        }
                    }
                }
            );
    }

    /* ============================================================
       BAIRRO
       ============================================================ */

    handleBairroClick(
        bairroId
    ) {

        const bairro =
            this.bairrosData.find(
                b => b.id === bairroId
            );

        if (!bairro) return;

        this.showBairroDetails(
            bairro
        );

        if (this.bairrosLayer) {

            this.bairrosLayer.eachLayer(
                layer => {

                    if (
                        layer.feature
                            .properties
                            .bairro_cod ===
                        bairroId
                    ) {

                        const bounds =
                            layer.getBounds();

                        if (
                            bounds.isValid()
                        ) {

                            this.map.fitBounds(
                                bounds,
                                {
                                    padding: [
                                        50,
                                        50
                                    ],

                                    maxZoom: 15
                                }
                            );

                            layer.openPopup();
                        }
                    }
                }
            );
        }
    }

    highlightBairro(
        bairroId,
        openPopup
    ) {

        this.unhighlightBairro();

        if (!this.bairrosLayer) {
            return;
        }

        this.bairrosLayer.eachLayer(
            layer => {

                if (
                    layer.feature
                        .properties
                        .bairro_cod ===
                    bairroId
                ) {

                    this.highlightedLayer =
                        layer;

                    layer.setStyle({
                        weight: 4,
                        color: '#FFFFFF',
                        fillOpacity: 0.7
                    });

                    layer.bringToFront();

                    if (openPopup) {
                        layer.openPopup(
                            layer
                                .getBounds()
                                .getCenter()
                        );
                    }
                }
            }
        );
    }

    unhighlightBairro() {

        if (
            !this.highlightedLayer
        ) {
            return;
        }

        const id =
            this.highlightedLayer
                .feature
                .properties
                .bairro_cod;

        const bairro =
            this.bairrosData.find(
                b => b.id === id
            );

        const filteredIds =
            new Set(
                this.bairrosData
                    .filter(
                        b =>
                            this.isBairroInFilter(
                                b
                            )
                    )
                    .map(
                        b => b.id
                    )
            );

        if (bairro) {

            const riskColor =
                this.riskColors[
                    bairro.nivel_risco
                ] ||
                'rgba(128, 128, 128, 1)';

            this.highlightedLayer
                .setStyle({
                    weight: 1.5,
                    color: riskColor,
                    fillColor: riskColor,

                    fillOpacity:
                        filteredIds.has(id)
                            ? 0.6
                            : 0.2
                });
        }

        this.map.closePopup();

        this.highlightedLayer =
            null;
    }

    /* ============================================================
       MODAL — MESMO DESIGN ORIGINAL
       ============================================================ */

    showBairroDetails(
        bairro
    ) {

        const modal =
            document.getElementById(
                'bairro-modal'
            );

        const recomendacoes =
            Array.isArray(
                bairro.recomendacoes
            )
                ? bairro.recomendacoes
                : [];

        const recomendacoesHtml =
            recomendacoes
                .map(
                    rec =>
                        `<li class="ml-4 list-disc">${rec}</li>`
                )
                .join('');

        const meteo =
            bairro.meteo || {};

        const tema =
            this.getThemeRisco(
                bairro.nivel_risco
            );

        const tempoDecorrido =
            'Atualizado agora';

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

                                <span class="text-2xl font-bold text-white">

                                    ${bairro.probabilidade_alagamento ?? '--'}%

                                    <span class="text-xs font-normal text-zinc-400">
                                        probabilidade
                                    </span>

                                </span>

                            </div>

                        </div>

                        <div class="sm:w-48 w-full">

                            <div class="w-full bg-zinc-800 h-2.5 rounded-full overflow-hidden">

                                <div
                                    class="${tema.bar} h-full rounded-full transition-all"
                                    style="width: ${Math.max(
                                        0,
                                        Math.min(
                                            100,
                                            Number(
                                                bairro.probabilidade_alagamento
                                            ) || 0
                                        )
                                    )}%"
                                ></div>

                            </div>

                            <span class="text-[11px] text-zinc-400 block mt-1 text-right">
                                Limiar calculado
                            </span>

                        </div>

                    </div>

                    <div class="bg-blue-950/20 border border-blue-900/30 rounded-xl p-3.5 flex items-start gap-3">

                        <span class="text-blue-400 text-base mt-0.5">
                            ℹ️
                        </span>

                        <div class="text-xs text-zinc-300 space-y-1 leading-relaxed w-full">

                            <span class="font-semibold text-blue-300 block">
                                Recomendações da Defesa Civil
                            </span>

                            <ul class="space-y-1 mt-1">

                                ${
                                    recomendacoesHtml ||
                                    '<li class="ml-4 text-zinc-500">Nenhuma recomendação disponível.</li>'
                                }

                            </ul>

                        </div>

                    </div>

                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">

                        <div class="bg-zinc-800/40 border border-zinc-800 p-3 rounded-xl">

                            <span class="text-[11px] text-zinc-400 uppercase tracking-wide">
                                Nível do Mar
                            </span>

                            <p class="text-lg font-bold text-white mt-1">

                                ${Number(
                                    bairro.nivel_mar || 0
                                ).toFixed(2)}

                                <span class="text-xs font-normal text-zinc-400">
                                    m
                                </span>

                            </p>

                            <span class="text-[10px] text-zinc-500">
                                Tábua de maré
                            </span>

                        </div>

                        <div class="bg-zinc-800/40 border border-zinc-800 p-3 rounded-xl">

                            <span class="text-[11px] text-zinc-400 uppercase tracking-wide">
                                Vulnerabilidade
                            </span>

                            <p class="text-lg font-bold text-white mt-1">

                                ${Number(
                                    bairro.vulnerabilidade || 0
                                ).toFixed(2)}

                                <span class="text-xs font-normal text-zinc-400">
                                    x
                                </span>

                            </p>

                            <span class="text-[10px] text-zinc-500">
                                Fator local
                            </span>

                        </div>

                        <div class="bg-zinc-800/40 border border-zinc-800 p-3 rounded-xl">

                            <span class="text-[11px] text-zinc-400 uppercase tracking-wide">
                                Chuva (1h)
                            </span>

                            <p class="text-lg font-bold text-white mt-1">

                                ${Number(
                                    meteo.chuva_1h || 0
                                ).toFixed(1)}

                                <span class="text-xs font-normal text-zinc-400">
                                    mm
                                </span>

                            </p>

                            <span class="text-[10px] text-zinc-500">
                                Tempo real
                            </span>

                        </div>

                        <div class="bg-zinc-800/40 border border-zinc-800 p-3 rounded-xl">

                            <span class="text-[11px] text-zinc-400 uppercase tracking-wide">
                                Chuva (24h)
                            </span>

                            <p class="text-lg font-bold text-cyan-400 mt-1">

                                ${Number(
                                    meteo.chuva_24h || 0
                                ).toFixed(1)}

                                <span class="text-xs font-normal text-zinc-400">
                                    mm
                                </span>

                            </p>

                            <span class="text-[10px] text-zinc-500">
                                Acumulado
                            </span>

                        </div>

                    </div>

                    <div class="bg-zinc-800/20 border border-zinc-800/60 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">

                        <div>

                            <span class="text-zinc-500">
                                Temp:
                            </span>

                            <span class="text-zinc-200 font-semibold ml-1">

                                ${
                                    this.temValor(
                                        meteo.temperatura
                                    )
                                        ? Number(
                                            meteo.temperatura
                                        ).toFixed(1) +
                                          ' °C'
                                        : '--'
                                }

                            </span>

                        </div>

                        <div class="h-3 w-px bg-zinc-800 hidden sm:block"></div>

                        <div>

                            <span class="text-zinc-500">
                                Umidade:
                            </span>

                            <span class="text-zinc-200 font-semibold ml-1">

                                ${
                                    this.temValor(
                                        meteo.umidade
                                    )
                                        ? Number(
                                            meteo.umidade
                                        ).toFixed(0) +
                                          '%'
                                        : '--'
                                }

                            </span>

                        </div>

                        <div class="h-3 w-px bg-zinc-800 hidden sm:block"></div>

                        <div>

                            <span class="text-zinc-500">
                                Vento:
                            </span>

                            <span class="text-zinc-200 font-semibold ml-1">

                                ${
                                    this.temValor(
                                        meteo.vento_velocidade
                                    )
                                        ? Number(
                                            meteo.vento_velocidade
                                        ).toFixed(1) +
                                          ' ' +
                                          UNIDADE_VENTO
                                        : '--'
                                }

                            </span>

                            <span class="text-zinc-500 ml-1">

                                ${
                                    this.temValor(
                                        meteo.vento_direcao
                                    )
                                        ? ' • ' +
                                          this.formatarDirecaoVento(
                                              meteo.vento_direcao
                                          )
                                        : ''
                                }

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

                                                <th class="py-1.5">
                                                    Estação
                                                </th>

                                                <th class="py-1.5 text-right">
                                                    Dist.
                                                </th>

                                                <th class="py-1.5 text-right">
                                                    1h
                                                </th>

                                                <th class="py-1.5 text-right">
                                                    3h
                                                </th>

                                                <th class="py-1.5 text-right">
                                                    6h
                                                </th>

                                                <th class="py-1.5 text-right">
                                                    24h
                                                </th>

                                            </tr>

                                        </thead>

                                        <tbody class="divide-y divide-zinc-800/40">

                                            ${this.renderLinhasTabelaTailwind(
                                                bairro.estacoes_proximas,
                                                [
                                                    {
                                                        valor:
                                                            e =>
                                                                this.formatarTexto(
                                                                    e.precipitacao_1h,
                                                                    'mm',
                                                                    1
                                                                )
                                                    },

                                                    {
                                                        valor:
                                                            e =>
                                                                this.formatarTexto(
                                                                    e.precipitacao_3h,
                                                                    'mm',
                                                                    1
                                                                )
                                                    },

                                                    {
                                                        valor:
                                                            e =>
                                                                this.formatarTexto(
                                                                    e.precipitacao_6h,
                                                                    'mm',
                                                                    1
                                                                )
                                                    },

                                                    {
                                                        valor:
                                                            e =>
                                                                this.formatarTexto(
                                                                    e.precipitacao_24h,
                                                                    'mm',
                                                                    1
                                                                ),

                                                        destaque:
                                                            true
                                                    }
                                                ]
                                            )}

                                        </tbody>

                                    </table>

                                </div>

                            </div>

                        </div>

                    </details>

                </div>

            </div>
        `;

        modal.classList.remove(
            'opacity-0',
            'invisible'
        );

        modal.classList.add(
            'opacity-100',
            'visible'
        );

        document
            .getElementById(
                'btn-close-modal'
            )
            ?.addEventListener(
                'click',
                () => this.closeModal()
            );
    }

    createBairroPopupContent(
        bairro
    ) {

        const meteo =
            bairro.meteo || {};

        const vento =
            this.temValor(
                meteo.vento_velocidade
            )
                ? `${this.formatarTexto(
                    meteo.vento_velocidade,
                    UNIDADE_VENTO,
                    1
                )}${
                    this.temValor(
                        meteo.vento_direcao
                    )
                        ? ' ' +
                          this.formatarDirecaoVento(
                              meteo.vento_direcao
                          )
                        : ''
                }`
                : '--';

        const linhasMeteo = [

            [
                'Chuva 1h / 24h',

                `${this.formatarTexto(
                    meteo.chuva_1h,
                    'mm',
                    1
                )} / ${this.formatarTexto(
                    meteo.chuva_24h,
                    'mm',
                    1
                )}`
            ],

            [
                'Temperatura',

                this.formatarTexto(
                    meteo.temperatura,
                    '°C',
                    1
                )
            ],

            [
                'Umidade',

                this.formatarTexto(
                    meteo.umidade,
                    '%',
                    0
                )
            ],

            [
                'Vento',
                vento
            ]

        ]
            .map(
                ([rotulo, valor]) =>
                    `<div>${rotulo}: <strong>${valor}</strong></div>`
            )
            .join('');

        return `

            <div style="
                font-size: 1.1em;
                font-weight: bold;
                margin-bottom: 5px;
            ">
                ${bairro.nome}
            </div>

            <div>

                Risco:

                <span style="
                    font-weight: bold;
                    color: ${this.riskColors[bairro.nivel_risco]};
                ">
                    ${bairro.nivel_risco}
                </span>

            </div>

            <hr style="
                border: none;
                border-top: 1px solid var(--border-color);
                margin: 5px 0;
            ">

            <div style="font-size: 0.85em;">
                ${linhasMeteo}
            </div>

        `;
    }

    closeModal() {

        const modal =
            document.getElementById(
                'bairro-modal'
            );

        modal.classList.remove(
            'opacity-100',
            'visible'
        );

        modal.classList.add(
            'opacity-0',
            'invisible'
        );

        this.unhighlightBairro();
    }

    /* ============================================================
       CONFIGURAÇÕES
       ============================================================ */

    async openConfigModal() {

        alert(
            'O painel de configurações estará disponível na próxima versão!'
        );
    }

    closeConfigModal() {

        document
            .getElementById(
                'config-modal'
            )
            ?.classList.remove(
                'visible'
            );
    }

    /* ============================================================
       ATUALIZAÇÃO
       ============================================================ */

    startAutoRefresh() {

        if (
            this.autoRefreshInterval
        ) {
            clearInterval(
                this.autoRefreshInterval
            );
        }

        this.autoRefreshInterval =
            setInterval(
                async () => {
                    await this.loadData();
                },
                300000
            );
    }

    checkForNewHighRisk(
        newBairrosData
    ) {

        const oldHighRiskIds =
            new Set(
                this.bairrosData
                    .filter(
                        b =>
                            b.nivel_risco ===
                            'ALTO'
                    )
                    .map(
                        b => b.id
                    )
            );

        const newHighRiskBairros =
            (
                newBairrosData || []
            ).filter(
                b =>
                    b.nivel_risco ===
                        'ALTO' &&
                    !oldHighRiskIds.has(
                        b.id
                    )
            );

        newHighRiskBairros.forEach(
            bairro => {

                this.showToast(
                    `ALERTA: ${bairro.nome} entrou em ALTO RISCO!`
                );

            }
        );
    }

    showToast(message) {

        const container =
            document.getElementById(
                'toast-container'
            );

        const toast =
            document.createElement(
                'div'
            );

        toast.className =
            'toast';

        toast.innerHTML = `
            <i class="fa-solid fa-triangle-exclamation"></i>
            ${message}
        `;

        container.appendChild(
            toast
        );

        setTimeout(
            () => {
                toast.classList.add(
                    'show'
                );
            },
            10
        );

        setTimeout(
            () => {

                toast.classList.remove(
                    'show'
                );

                toast.addEventListener(
                    'transitionend',
                    () =>
                        toast.remove(),
                    {
                        once: true
                    }
                );

            },
            5000
        );
    }

    isBairroInFilter(
        bairro
    ) {

        const rpaFilter =
            document
                .getElementById(
                    'rpa-filter'
                )
                ?.value ||
            'all';

        const riskFilter =
            document
                .getElementById(
                    'risk-filter'
                )
                ?.value ||
            'all';

        const searchTerm =
            document
                .getElementById(
                    'search-bairro'
                )
                ?.value
                .toLowerCase()
                .trim() ||
            '';

        return (

            (
                rpaFilter === 'all' ||
                String(
                    bairro.rpa
                ) === rpaFilter
            ) &&

            (
                riskFilter === 'all' ||
                bairro.nivel_risco ===
                    riskFilter
            ) &&

            (
                searchTerm === '' ||
                String(
                    bairro.nome || ''
                )
                    .toLowerCase()
                    .includes(
                        searchTerm
                    )
            )

        );
    }
}

document.addEventListener(
    'DOMContentLoaded',
    () => {
        new FloodMonitoringApp();
    }
);