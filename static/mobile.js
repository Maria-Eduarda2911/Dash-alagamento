/* ==========================================================================
   mobile.js — abas do painel no celular (Mapa | Bairros | Resumo)

   Funciona junto com mobile.css. Não depende do app.js: se a variável window.smarApp
   existir (app.js a cria), ele também avisa o mapa para recalcular o tamanho.
   ========================================================================== */
(function () {
    const CELULAR = window.matchMedia('(max-width: 820px)');
    const CHAVE = 'smar-aba';

    const ABAS = [
        { id: 'mapa', rotulo: 'Mapa', icone: 'fa-map-location-dot' },
        { id: 'bairros', rotulo: 'Bairros', icone: 'fa-list' },
        { id: 'resumo', rotulo: 'Resumo', icone: 'fa-chart-pie' }
    ];

    let barra = null;

    // O Leaflet e o Chart.js medem o tamanho quando o elemento está visível;
    // ao trocar de aba é preciso mandar recalcular.
    function recalcularTamanhos(abaId) {
        requestAnimationFrame(() => {
            try {
                if (abaId === 'mapa' && window.smarApp && window.smarApp.map) {
                    window.smarApp.map.invalidateSize({ animate: false });
                }
                if (abaId === 'resumo' && window.Chart && window.Chart.instances) {
                    Object.values(window.Chart.instances).forEach(g => g.resize());
                }
            } catch (e) { /* não impede a troca de aba */ }
        });
    }

    function definirAba(id, { lembrar = true } = {}) {
        if (!ABAS.some(a => a.id === id)) id = 'mapa';
        document.body.dataset.tab = id;

        if (barra) {
            barra.querySelectorAll('button').forEach(botao => {
                const ativa = botao.dataset.aba === id;
                botao.classList.toggle('ativa', ativa);
                botao.setAttribute('aria-selected', ativa ? 'true' : 'false');
            });
        }
        recalcularTamanhos(id);

        if (lembrar) {
            try { sessionStorage.setItem(CHAVE, id); } catch (e) { /* ignora */ }
        }
    }

    function criarBarra() {
        barra = document.createElement('nav');
        barra.className = 'mobile-tabs';
        barra.setAttribute('role', 'tablist');
        barra.setAttribute('aria-label', 'Seções do painel');
        barra.innerHTML = ABAS.map(a => `
            <button type="button" role="tab" data-aba="${a.id}" aria-selected="false">
                <i class="fa-solid ${a.icone}" aria-hidden="true"></i>
                <span>${a.rotulo}</span>
                ${a.id === 'bairros' ? '<span class="tab-badge" id="tab-badge" hidden>0</span>' : ''}
            </button>`).join('');
        barra.addEventListener('click', (e) => {
            const botao = e.target.closest('button[data-aba]');
            if (botao) definirAba(botao.dataset.aba);
        });
        document.body.appendChild(barra);
    }

    // Contador de bairros em alto risco no ícone da aba "Bairros"
    function ligarContador() {
        const alvo = document.getElementById('total-high-risk');
        const selo = document.getElementById('tab-badge');
        if (!alvo || !selo) return;
        const atualizar = () => {
            const n = parseInt(alvo.textContent, 10) || 0;
            selo.textContent = n > 99 ? '99+' : String(n);
            selo.hidden = n === 0;
        };
        new MutationObserver(atualizar).observe(alvo, { childList: true, characterData: true, subtree: true });
        atualizar();
    }

    function iniciar() {
        criarBarra();
        ligarContador();

        let inicial = 'mapa';
        try { inicial = sessionStorage.getItem(CHAVE) || 'mapa'; } catch (e) { /* ignora */ }
        definirAba(inicial, { lembrar: false });

        // Tocar num bairro da lista leva ao mapa ANTES de o app.js tratar o toque,
        // para que ele consiga enquadrar o bairro e abrir o modal sobre o mapa.
        document.addEventListener('click', (e) => {
            if (!CELULAR.matches) return;
            const item = e.target.closest && e.target.closest('.bairro-item');
            if (!item) return;
            document.body.dataset.tab = 'mapa';
            if (barra) {
                barra.querySelectorAll('button').forEach(b => b.classList.toggle('ativa', b.dataset.aba === 'mapa'));
            }
            try {
                if (window.smarApp && window.smarApp.map) window.smarApp.map.invalidateSize({ animate: false });
            } catch (err) { /* ignora */ }
        }, true);

        // Ao girar o aparelho ou ao passar de celular para computador, o mapa precisa se reajustar
        const aoMudar = () => recalcularTamanhos('mapa');
        if (CELULAR.addEventListener) CELULAR.addEventListener('change', aoMudar);
        window.addEventListener('orientationchange', aoMudar);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
    else iniciar();
})();
