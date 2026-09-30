/* ==========================================================================
   relatorio.js — relatório em PDF (jsPDF + jsPDF-AutoTable), gerado no navegador.
   Compara o dia atual (últimas 24 h) com as janelas de 24 h anteriores (até 120 h).
   Evite caracteres fora do Latin-1 nos textos do PDF (ex.: "≥", "→"): a fonte padrão não os desenha.
   ========================================================================== */
const RelatorioPDF = (() => {
    const COR = {
        texto: [24, 24, 27],
        suave: [82, 82, 91],
        linha: [220, 223, 230],
        faixa: [15, 23, 42],
        azul: [3, 105, 161],
        fundoSuave: [244, 245, 248]
    };
    const NIVEL = {
        ALTO: { fill: [254, 226, 226], text: [185, 28, 28], barra: '#dc2626' },
        MODERADO: { fill: [254, 243, 199], text: [180, 83, 9], barra: '#d97706' },
        BAIXO: { fill: [209, 250, 229], text: [4, 120, 87], barra: '#059669' }
    };
    const NOMES_FONTES = { chuva: 'Chuva (pluviometros)', atmosfera: 'Atmosfera (temp., umidade, vento)', mare: 'Mare', estacoes: 'Estacoes do mapa' };

    // ---------- Utilidades (funções puras, testáveis fora do navegador) ----------

    const temValor = v => v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v));

    const fmt = (v, casas = 1) => temValor(v)
        ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })
        : '--';

    const media = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

    const dataHoraRecife = (iso, opcoes = {}) => {
        const d = iso ? new Date(iso) : new Date();
        return d.toLocaleString('pt-BR', { timeZone: 'America/Recife', ...opcoes });
    };

    /** Compara a janela 0 (hoje) com a média das janelas anteriores que têm dado. */
    function resumoComparativo(janelas) {
        const hoje = janelas[0] || {};
        const anteriores = janelas.slice(1).filter(j => temValor(j.chuva_media_mm));

        const mediaAnt = media(anteriores.map(j => Number(j.chuva_media_mm)));
        const modAnt = media(anteriores.filter(j => temValor(j.bairros_moderado)).map(j => Number(j.bairros_moderado)));
        const altoAnt = media(anteriores.filter(j => temValor(j.bairros_alto)).map(j => Number(j.bairros_alto)));
        const maxAnt = anteriores.length ? Math.max(...anteriores.map(j => Number(j.chuva_max_mm))) : null;

        let variacaoPct = null;
        if (temValor(hoje.chuva_media_mm) && mediaAnt !== null && mediaAnt > 0) {
            variacaoPct = ((Number(hoje.chuva_media_mm) - mediaAnt) / mediaAnt) * 100;
        }

        return {
            hojeMedia: temValor(hoje.chuva_media_mm) ? Number(hoje.chuva_media_mm) : null,
            hojeMax: temValor(hoje.chuva_max_mm) ? Number(hoje.chuva_max_mm) : null,
            hojeBairroMax: hoje.bairro_chuva_max || null,
            hojeModerado: temValor(hoje.bairros_moderado) ? Number(hoje.bairros_moderado) : null,
            hojeAlto: temValor(hoje.bairros_alto) ? Number(hoje.bairros_alto) : null,
            mediaAnteriores: mediaAnt,
            moderadoAnteriores: modAnt,
            altoAnteriores: altoAnt,
            maxAnteriores: maxAnt,
            variacaoPct,
            janelasAnterioresComDado: anteriores.length
        };
    }

    /** Frases-resumo do comparativo (texto simples, sem caracteres fora do Latin-1). */
    function gerarInsights(janelas, limiares = {}) {
        const r = resumoComparativo(janelas);
        const linhas = [];

        if (r.hojeMedia === null) {
            linhas.push('Nao ha dados de chuva das ultimas 24 h para comparar.');
            return linhas;
        }
        if (r.janelasAnterioresComDado === 0) {
            linhas.push(`Chuva media nos bairros nas ultimas 24 h: ${fmt(r.hojeMedia)} mm. Nao ha dados dos dias anteriores para comparar.`);
        } else {
            let comparacao = `A media dos dias anteriores foi ${fmt(r.mediaAnteriores)} mm`;
            if (r.variacaoPct !== null && r.variacaoPct >= 300) {
                comparacao += ` (hoje equivale a ${fmt(r.hojeMedia / r.mediaAnteriores, 1)} vezes essa media)`;
            } else if (r.variacaoPct !== null) {
                const sentido = r.variacaoPct >= 0 ? 'acima' : 'abaixo';
                comparacao += ` (hoje esta ${fmt(Math.abs(r.variacaoPct), 0)}% ${sentido})`;
            } else if (r.mediaAnteriores === 0) {
                comparacao += r.hojeMedia > 0 ? ' (sem chuva nos dias anteriores)' : '';
            }
            linhas.push(`Chuva media nos bairros nas ultimas 24 h: ${fmt(r.hojeMedia)} mm. ${comparacao}.`);
        }

        if (r.hojeMax !== null) {
            const onde = r.hojeBairroMax ? ` (${r.hojeBairroMax})` : '';
            const anterior = r.maxAnteriores !== null ? ` Maior valor em um bairro nos dias anteriores: ${fmt(r.maxAnteriores)} mm.` : '';
            linhas.push(`Maior acumulado de hoje em um bairro: ${fmt(r.hojeMax)} mm${onde}.${anterior}`);
        }

        if (temValor(limiares.moderado) && r.hojeModerado !== null) {
            const ant = r.moderadoAnteriores !== null ? ` Media nos dias anteriores: ${fmt(r.moderadoAnteriores, 1)}.` : '';
            linhas.push(`Bairros com chuva em 24 h a partir de ${fmt(limiares.moderado, 0)} mm (moderado): ${r.hojeModerado} hoje.${ant}`);
        }
        if (temValor(limiares.alto) && r.hojeAlto !== null) {
            const ant = r.altoAnteriores !== null ? ` Media nos dias anteriores: ${fmt(r.altoAnteriores, 1)}.` : '';
            linhas.push(`Bairros com chuva em 24 h a partir de ${fmt(limiares.alto, 0)} mm (alto): ${r.hojeAlto} hoje.${ant}`);
        }
        return linhas;
    }

    /** Bairros cuja chuva de hoje mais subiu em relação à média das janelas anteriores. */
    function bairrosComMaiorVariacao(bairros, limite = 10) {
        const linhas = [];
        for (const b of bairros) {
            const hist = b.historico_chuva || [];
            if (!temValor(hist[0])) continue;
            const anteriores = hist.slice(1).filter(temValor).map(Number);
            if (anteriores.length === 0) continue;
            const hoje = Number(hist[0]);
            const mediaAnt = media(anteriores);
            linhas.push({
                nome: b.nome,
                rpa: b.rpa,
                hoje,
                mediaAnt,
                delta: hoje - mediaAnt,
                maiorAnterior: Math.max(...anteriores)
            });
        }
        return linhas
            .filter(l => l.delta > 0)
            .sort((a, b) => b.delta - a.delta)
            .slice(0, limite);
    }

    /** Bairros ordenados por risco (índice), com a chuva de 24 h como desempate. */
    function bairrosPorRisco(bairros, limite = 15) {
        const peso = { ALTO: 2, MODERADO: 1, BAIXO: 0 };
        return [...bairros]
            .sort((a, b) =>
                (peso[b.nivel_risco] - peso[a.nivel_risco]) ||
                (Number(b.probabilidade_alagamento) - Number(a.probabilidade_alagamento)) ||
                (Number(b.precipitacao_24h) - Number(a.precipitacao_24h)))
            .slice(0, limite);
    }

    function falhasDeFonte(dados) {
        const fontes = (dados.metadados && dados.metadados.fontes) || {};
        return Object.entries(fontes)
            .filter(([, s]) => !s.ok || s.origem === 'cache')
            .map(([nome, s]) => ({ nome, ok: s.ok, origem: s.origem, erro: s.erro }));
    }

    // ---------- Gráficos (desenhados fora da tela, com cores próprias para papel branco) ----------

    function graficoParaImagem(config, largura = 900, altura = 420) {
        const canvas = document.createElement('canvas');
        canvas.width = largura;
        canvas.height = altura;
        const fundoBranco = {
            id: 'fundoBranco',
            beforeDraw(chart) {
                const { ctx } = chart;
                ctx.save();
                ctx.globalCompositeOperation = 'destination-over';
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, chart.width, chart.height);
                ctx.restore();
            }
        };
        const chart = new Chart(canvas.getContext('2d'), {
            ...config,
            plugins: [fundoBranco],
            options: { responsive: false, animation: false, devicePixelRatio: 1, ...config.options }
        });
        const imagem = canvas.toDataURL('image/png');
        chart.destroy();
        return imagem;
    }

    const eixos = (tituloY) => ({
        x: { ticks: { color: '#3f3f46', font: { size: 16 } }, grid: { display: false } },
        y: {
            beginAtZero: true,
            title: { display: true, text: tituloY, color: '#3f3f46', font: { size: 16 } },
            ticks: { color: '#3f3f46', font: { size: 16 } },
            grid: { color: '#e4e4e7' }
        }
    });

    function graficoChuvaMedia(janelas) {
        // Da janela mais antiga para a mais recente (esquerda -> direita), como uma linha do tempo
        const ordem = [...janelas].reverse();
        return graficoParaImagem({
            type: 'bar',
            data: {
                labels: ordem.map(j => (j.indice === 0 ? 'Hoje' : `-${j.indice * 24} a -${(j.indice + 1) * 24} h`)),
                datasets: [{
                    label: 'Chuva media nos bairros (mm)',
                    data: ordem.map(j => (temValor(j.chuva_media_mm) ? Number(j.chuva_media_mm) : null)),
                    backgroundColor: ordem.map(j => (j.indice === 0 ? '#0369a1' : '#93c5fd')),
                    borderRadius: 4
                }]
            },
            options: {
                plugins: {
                    legend: { display: false },
                    title: { display: true, text: 'Chuva media nos bairros (mm)', color: '#18181b', font: { size: 20, weight: 'bold' } }
                },
                scales: eixos('mm')
            }
        });
    }

    function graficoBairrosAcimaLimiar(janelas, limiares) {
        const ordem = [...janelas].reverse();
        const val = v => (temValor(v) ? Number(v) : null);
        return graficoParaImagem({
            type: 'bar',
            data: {
                labels: ordem.map(j => (j.indice === 0 ? 'Hoje' : `-${j.indice * 24} a -${(j.indice + 1) * 24} h`)),
                datasets: [
                    { label: `>= ${fmt(limiares.moderado, 0)} mm (moderado)`, data: ordem.map(j => val(j.bairros_moderado)), backgroundColor: NIVEL.MODERADO.barra, borderRadius: 4 },
                    { label: `>= ${fmt(limiares.alto, 0)} mm (alto)`, data: ordem.map(j => val(j.bairros_alto)), backgroundColor: NIVEL.ALTO.barra, borderRadius: 4 }
                ]
            },
            options: {
                plugins: {
                    legend: { position: 'bottom', labels: { color: '#3f3f46', font: { size: 15 } } },
                    title: { display: true, text: 'Bairros com chuva acima dos limiares (24 h)', color: '#18181b', font: { size: 20, weight: 'bold' } }
                },
                scales: eixos('bairros')
            }
        });
    }

    // ---------- Montagem do PDF ----------

    function tabela(doc, opcoes) {
        // jsPDF-AutoTable v3 (plugin) ou v4+ (função global)
        if (typeof doc.autoTable === 'function') return doc.autoTable(opcoes);
        const global = window.jspdf && window.jspdf.autoTable;
        if (typeof global === 'function') return global(doc, opcoes);
        const modulo = window['jspdf-autotable'];
        if (modulo && typeof modulo.autoTable === 'function') return modulo.autoTable(doc, opcoes);
        throw new Error('jsPDF-AutoTable nao carregou.');
    }

    const yFinal = (doc, padrao) => (doc.lastAutoTable && doc.lastAutoTable.finalY) || (doc.previousAutoTable && doc.previousAutoTable.finalY) || padrao;

    function garantirEspaco(doc, y, altura, margemInferior = 18) {
        if (y + altura > doc.internal.pageSize.getHeight() - margemInferior) {
            doc.addPage();
            return 18;
        }
        return y;
    }

    function tituloSecao(doc, texto, y) {
        y = garantirEspaco(doc, y, 14);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(12);
        doc.setTextColor(...COR.azul);
        doc.text(texto, 14, y);
        doc.setDrawColor(...COR.linha);
        doc.setLineWidth(0.3);
        doc.line(14, y + 1.8, 196, y + 1.8);
        return y + 8;
    }

    function paragrafos(doc, linhas, y, opcoes = {}) {
        const { tamanho = 9.5, cor = COR.texto, marcador = true } = opcoes;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(tamanho);
        doc.setTextColor(...cor);
        for (const linha of linhas) {
            const partes = doc.splitTextToSize(linha, marcador ? 174 : 182);
            y = garantirEspaco(doc, y, partes.length * 4.6 + 1.5);
            if (marcador) doc.text('-', 15, y);
            doc.text(partes, marcador ? 20 : 14, y);
            y += partes.length * 4.6 + 1.5;
        }
        return y;
    }

    function desenharCabecalho(doc, dados) {
        doc.setFillColor(...COR.faixa);
        doc.rect(0, 0, 210, 27, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(16);
        doc.text('Relatorio de Monitoramento de Alagamentos', 14, 12);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.text('Recife - PE  |  S.M.A.R.', 14, 19);
        const gerado = dataHoraRecife(dados.previsao_gerada_em);
        doc.text(`Dados de: ${gerado} (horario de Recife)`, 196, 19, { align: 'right' });
    }

    function desenharKpis(doc, dados, y) {
        const est = dados.estatisticas || {};
        const itens = [
            { rotulo: 'Bairros monitorados', valor: est.total_bairros, cor: COR.azul },
            { rotulo: 'Alto risco', valor: est.alto_risco, cor: NIVEL.ALTO.text },
            { rotulo: 'Moderado', valor: est.moderado_risco, cor: NIVEL.MODERADO.text },
            { rotulo: 'Baixo risco', valor: est.baixo_risco, cor: NIVEL.BAIXO.text }
        ];
        const largura = 43, gap = 3.3;
        itens.forEach((item, i) => {
            const x = 14 + i * (largura + gap);
            doc.setFillColor(...COR.fundoSuave);
            doc.setDrawColor(...COR.linha);
            doc.roundedRect(x, y, largura, 20, 2, 2, 'FD');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(18);
            doc.setTextColor(...item.cor);
            doc.text(String(temValor(item.valor) ? item.valor : '--'), x + largura / 2, y + 10, { align: 'center' });
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8);
            doc.setTextColor(...COR.suave);
            doc.text(item.rotulo, x + largura / 2, y + 16, { align: 'center' });
        });
        return y + 26;
    }

    function desenharAviso(doc, texto, y) {
        const partes = doc.splitTextToSize(texto, 172);
        const altura = partes.length * 4.4 + 6;
        y = garantirEspaco(doc, y, altura + 3);
        doc.setFillColor(...NIVEL.ALTO.fill);
        doc.setDrawColor(...NIVEL.ALTO.text);
        doc.roundedRect(14, y, 182, altura, 2, 2, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9);
        doc.setTextColor(...NIVEL.ALTO.text);
        doc.text(partes, 18, y + 5.5);
        return y + altura + 4;
    }

    function estiloNivel(data) {
        if (data.section !== 'body') return;
        const estilo = NIVEL[String(data.cell.raw).toUpperCase()];
        if (!estilo) return;
        data.cell.styles.fillColor = estilo.fill;
        data.cell.styles.textColor = estilo.text;
        data.cell.styles.fontStyle = 'bold';
    }

    const ESTILO_TABELA = {
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 2, textColor: COR.texto, lineColor: COR.linha, lineWidth: 0.2 },
        headStyles: { fillColor: COR.faixa, textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [250, 250, 252] },
        margin: { left: 14, right: 14 }
    };

    function rodape(doc, dados) {
        const total = doc.getNumberOfPages();
        const gerado = dataHoraRecife(null, { dateStyle: 'short', timeStyle: 'short' });
        for (let i = 1; i <= total; i++) {
            doc.setPage(i);
            doc.setDrawColor(...COR.linha);
            doc.setLineWidth(0.3);
            doc.line(14, 285, 196, 285);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8);
            doc.setTextColor(...COR.suave);
            doc.text('S.M.A.R. - Recife | Relatorio informativo, nao substitui os alertas oficiais da APAC e da Defesa Civil.', 14, 290);
            doc.text(`Pagina ${i} de ${total}  |  gerado em ${gerado}`, 196, 290, { align: 'right' });
        }
    }

    async function gerar(dados) {
        if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('A biblioteca de PDF (jsPDF) nao carregou. Verifique a conexao e recarregue a pagina.');
        if (!dados || !Array.isArray(dados.bairros) || dados.bairros.length === 0) throw new Error('Nao ha dados carregados para o relatorio.');

        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ unit: 'mm', format: 'a4' });

        const bairros = dados.bairros;
        const historico = dados.historico || {};
        const janelas = Array.isArray(historico.janelas) ? historico.janelas : [];
        const limiares = { moderado: historico.limiar_moderado_24h, alto: historico.limiar_alto_24h };
        const meta = dados.metadados || {};

        desenharCabecalho(doc, dados);
        let y = 36;

        // ----- Aviso de fontes indisponíveis -----
        const falhas = falhasDeFonte(dados);
        const indisponiveis = falhas.filter(f => !f.ok).map(f => NOMES_FONTES[f.nome] || f.nome);
        const emCache = falhas.filter(f => f.ok && f.origem === 'cache').map(f => NOMES_FONTES[f.nome] || f.nome);
        if (indisponiveis.length) {
            y = desenharAviso(doc, `ATENCAO: dados indisponiveis na APAC (${indisponiveis.join(', ')}). O risco abaixo foi calculado SEM esses dados; ausencia de chuva medida nao significa ausencia de chuva.`, y);
        }
        if (emCache.length) {
            y = desenharAviso(doc, `Aviso: a APAC nao respondeu para ${emCache.join(', ')}. Foram usados os ultimos dados validos (podem estar desatualizados).`, y);
        }

        // ----- 1. Resumo do dia -----
        y = tituloSecao(doc, '1. Resumo do dia', y);
        y = desenharKpis(doc, dados, y);

        const mare = bairros.find(b => temValor(b.nivel_mar));
        const proximasMares = (dados.tendencia_mar_proximas_horas || []).slice(0, 4)
            .map(m => `${m.hora} ${m.tipo || ''} ${fmt(m.altura, 2)} m`.replace(/\s+/g, ' ').trim());
        const resumo = [
            `Situacao geral: ${dados.alerta_geral || '--'}.`,
            `Nivel do mar agora: ${mare ? fmt(mare.nivel_mar, 2) + ' m' : '--'}.` + (proximasMares.length ? ` Proximas mares: ${proximasMares.join('; ')}.` : ''),
            `Configuracao de risco em uso: ${meta.preset_risco || '--'}.`
        ];
        y = paragrafos(doc, resumo, y);

        // ----- 2. Comparativo com os últimos 5 dias -----
        y += 3;
        y = tituloSecao(doc, '2. Comparativo com os ultimos 5 dias (chuva)', y);
        if (janelas.length) {
            y = paragrafos(doc, gerarInsights(janelas, limiares), y);
            y += 2;

            const linhasTabela = janelas.map(j => [
                j.rotulo,
                `${dataHoraRecife(j.inicio, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} a ${dataHoraRecife(j.fim, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`,
                fmt(j.chuva_media_mm),
                temValor(j.chuva_max_mm) ? `${fmt(j.chuva_max_mm)} (${j.bairro_chuva_max || '--'})` : '--',
                temValor(j.bairros_moderado) ? String(j.bairros_moderado) : '--',
                temValor(j.bairros_alto) ? String(j.bairros_alto) : '--',
                `${j.bairros_com_dado}/${j.total_bairros}`
            ]);
            y = garantirEspaco(doc, y, 60);
            tabela(doc, {
                ...ESTILO_TABELA,
                startY: y,
                head: [['Janela', 'Periodo', 'Media (mm)', 'Maximo (mm) e bairro', `Bairros >= ${fmt(limiares.moderado, 0)} mm`, `Bairros >= ${fmt(limiares.alto, 0)} mm`, 'Cobertura']],
                body: linhasTabela,
                columnStyles: { 0: { cellWidth: 30 }, 1: { cellWidth: 36 }, 2: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
                didParseCell: d => {
                    if (d.section === 'body' && d.row.index === 0) { d.cell.styles.fontStyle = 'bold'; d.cell.styles.fillColor = [224, 242, 254]; }
                }
            });
            y = yFinal(doc, y) + 6;

            // Gráficos lado a lado
            if (window.Chart) {
                const imgMedia = graficoChuvaMedia(janelas);
                const imgLimiar = graficoBairrosAcimaLimiar(janelas, limiares);
                y = garantirEspaco(doc, y, 60);
                doc.addImage(imgMedia, 'PNG', 14, y, 89, 41.5);
                doc.addImage(imgLimiar, 'PNG', 107, y, 89, 41.5);
                y += 46;
            }
        } else {
            y = paragrafos(doc, ['Historico de chuva indisponivel nesta atualizacao.'], y);
        }

        // ----- 3. Bairros com maior variação -----
        y += 2;
        y = tituloSecao(doc, '3. Bairros em que a chuva de hoje mais subiu', y);
        const variacoes = bairrosComMaiorVariacao(bairros, 10);
        if (variacoes.length) {
            tabela(doc, {
                ...ESTILO_TABELA,
                startY: y,
                head: [['Bairro', 'RPA', 'Hoje (mm)', 'Media dos dias anteriores (mm)', 'Variacao (mm)', 'Maior dia anterior (mm)']],
                body: variacoes.map(v => [v.nome, v.rpa ?? '--', fmt(v.hoje), fmt(v.mediaAnt), '+' + fmt(v.delta), fmt(v.maiorAnterior)]),
                columnStyles: { 1: { halign: 'center' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } }
            });
            y = yFinal(doc, y) + 6;
        } else {
            y = paragrafos(doc, ['Nenhum bairro com aumento de chuva em relacao aos dias anteriores (ou sem dados para comparar).'], y);
        }

        // ----- 4. Bairros com maior risco -----
        y += 2;
        y = tituloSecao(doc, '4. Bairros com maior risco agora', y);
        const topRisco = bairrosPorRisco(bairros, 15);
        tabela(doc, {
            ...ESTILO_TABELA,
            startY: y,
            head: [['Bairro', 'RPA', 'Nivel', 'Indice (%)', 'Chuva 1 h (mm)', 'Chuva 24 h (mm)']],
            body: topRisco.map(b => [b.nome, b.rpa ?? '--', b.nivel_risco, fmt(b.probabilidade_alagamento, 0), fmt(b.precipitacao_1h), fmt(b.precipitacao_24h)]),
            columnStyles: { 1: { halign: 'center' }, 2: { halign: 'center', cellWidth: 26 }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
            didParseCell: d => { if (d.column.index === 2) estiloNivel(d); }
        });
        y = yFinal(doc, y) + 6;

        // ----- 5. Fontes e limitações -----
        y = tituloSecao(doc, '5. Fontes de dados e limitacoes', y);
        const fontes = meta.fontes || {};
        const nomesFontes = Object.keys(fontes);
        if (nomesFontes.length) {
            tabela(doc, {
                ...ESTILO_TABELA,
                startY: y,
                head: [['Fonte (APAC)', 'Situacao', 'Registros', 'Detalhe']],
                body: nomesFontes.map(n => {
                    const s = fontes[n];
                    const situacao = !s.ok ? 'INDISPONIVEL' : (s.origem === 'cache' ? 'ultimo dado valido' : 'ok');
                    return [NOMES_FONTES[n] || n, situacao, String(s.n ?? 0), s.erro || '--'];
                }),
                columnStyles: { 2: { halign: 'right' } }
            });
            y = yFinal(doc, y) + 5;
        }

        const notas = [
            'O comparativo usa janelas moveis de 24 h (nao sao dias de calendario) calculadas a partir da chuva acumulada informada pela APAC; o historico chega, no maximo, a 120 h. A primeira janela e o dia atual.',
            'O historico compara apenas a CHUVA. A mare e as demais variaveis so estao disponiveis para o momento atual, e a classificacao de risco e calculada apenas com os dados de agora.',
            'A chuva de cada bairro e uma media ponderada pela distancia das estacoes mais proximas (ate 30 km). Bairros sem estacao por perto ficam sem dado e nao entram nas medias.',
            `O indice de risco (%) e uma pontuacao de 0 a 100 do modelo, nao uma probabilidade estatistica calibrada. Configuracao em uso: ${meta.preset_risco || '--'}.`,
            'Este relatorio e informativo. Em caso de alerta, siga as orientacoes oficiais da APAC e da Defesa Civil.'
        ];
        y = paragrafos(doc, notas, y, { tamanho: 8.5, cor: COR.suave });

        rodape(doc, dados);

        const agora = new Date();
        const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Recife', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(agora);
        const p = Object.fromEntries(partes.map(x => [x.type, x.value]));
        doc.save(`relatorio-alagamentos-recife-${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}.pdf`);
    }

    return { gerar, resumoComparativo, gerarInsights, bairrosComMaiorVariacao, bairrosPorRisco, falhasDeFonte, fmt };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = RelatorioPDF;
