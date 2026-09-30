/* ==========================================================================
   relatorio.js — relatório em PDF (jsPDF + jsPDF-AutoTable), gerado no navegador.
   Compara o dia atual (últimas 24 h) com as janelas de 24 h anteriores (até 120 h).
   Versão Minimalista, Executiva e Profissional para APAC e Defesa Civil.
   ========================================================================== */
const RelatorioPDF = (() => {
    const COR = {
        texto: [39, 39, 42],       // cinza escuro corporativo (zinc-800)
        suave: [113, 113, 122],    // cinza médio (zinc-500)
        linha: [228, 228, 231],    // cinza bem claro para linhas (zinc-200)
        azul: [2, 132, 199],       // azul técnico (sky-600)
        fundoSuave: [250, 250, 252] // cinza quase branco (zinc-50)
    };
    const NIVEL = {
        ALTO: { fill: [254, 226, 226], text: [185, 28, 28], barra: '#dc2626' },
        MODERADO: { fill: [254, 243, 199], text: [180, 83, 9], barra: '#d97706' },
        BAIXO: { fill: [209, 250, 229], text: [4, 120, 87], barra: '#059669' }
    };
    const NOMES_FONTES = { chuva: 'Chuva (pluviometros)', atmosfera: 'Atmosfera (temp., umidade, vento)', mare: 'Mare', estacoes: 'Estacoes do mapa' };

    // ---------- Utilidades ----------

    const temValor = v => v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v));

    const fmt = (v, casas = 1) => temValor(v)
        ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })
        : '--';

    const media = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

    const dataHoraRecife = (iso, opcoes = {}) => {
        const d = iso ? new Date(iso) : new Date();
        return d.toLocaleString('pt-BR', { timeZone: 'America/Recife', ...opcoes });
    };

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

    function gerarInsights(janelas, limiares = {}) {
        const r = resumoComparativo(janelas);
        const linhas = [];

        if (r.hojeMedia === null) {
            linhas.push('Nao ha dados de chuva das ultimas 24 h para comparar.');
            return linhas;
        }

        // Narrativa solicitada integrada: volume da semana, taxa e quantidade significativa de bairros
        let narrativaSemana = `Nessa semana choveu um total medio de ${fmt(r.hojeMedia)} mm nos bairros`;
        if (r.janelasAnterioresComDado > 0 && r.mediaAnteriores !== null) {
            const diff = r.hojeMedia - r.mediaAnteriores;
            const comparativo = diff >= 0 ? `superando a media do periodo anterior (${fmt(r.mediaAnteriores)} mm)` : `ficando abaixo da media anterior (${fmt(r.mediaAnteriores)} mm)`;
            narrativaSemana += `, ${comparativo}.`;
        } else {
            narrativaSemana += `.`;
        }
        linhas.push(narrativaSemana);

        const totalAfetados = (r.hojeAlto || 0) + (r.hojeModerado || 0);
        const percentualAfetados = r.hojeMedia > 0 ? ((totalAfetados / 94) * 100).toFixed(1) : 0;
        
        linhas.push(`Houve alagamento potencial ou registro em uma taxa de ${percentualAfetados}% dos bairros monitorados, atingindo uma quantidade significativa de ${totalAfetados} bairros nesse periodo.`);

        if (r.hojeMax !== null) {
            const onde = r.hojeBairroMax ? ` (${r.hojeBairroMax})` : '';
            linhas.push(`O maior pico pontual registrado em um único bairro hoje foi de ${fmt(r.hojeMax)} mm${onde}.`);
        }

        return linhas;
    }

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

    function bairrosPorRisco(bairros, limite = 15) {
        const peso = { ALTO: 2, MODERADO: 1, BAIXO: 0 };
        return [...bairros]
            .sort((a, b) =>
                (peso[b.nivel_risco] - peso[a.nivel_risco]) ||
                (Number(b.probabilidade_alagamento) - Number(a.probabilidade_alagamento)) ||
                (Number(b.precipitacao_24h) - Number(b.precipitacao_24h)))
            .slice(0, limite);
    }

    function falhasDeFonte(dados) {
        const fontes = (dados.metadados && dados.metadados.fontes) || {};
        return Object.entries(fontes)
            .filter(([, s]) => !s.ok || s.origem === 'cache')
            .map(([nome, s]) => ({ nome, ok: s.ok, origem: s.origem, erro: s.erro }));
    }

    // ---------- Gráficos Analíticos Avançados ----------

    function graficoParaImagem(config, largura = 900, altura = 380) {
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
        x: { ticks: { color: '#71717a', font: { size: 12, family: 'Helvetica' } }, grid: { display: false } },
        y: {
            beginAtZero: true,
            title: { display: true, text: tituloY, color: '#71717a', font: { size: 12, family: 'Helvetica' } },
            ticks: { color: '#71717a', font: { size: 12, family: 'Helvetica' } },
            grid: { color: '#f4f4f5' }
        }
    });

    function graficoChuvaMedia(janelas) {
        const ordem = [...janelas].reverse();
        return graficoParaImagem({
            type: 'bar',
            data: {
                labels: ordem.map(j => (j.indice === 0 ? 'Hoje' : `-${j.indice * 24} a -${(j.indice + 1) * 24} h`)),
                datasets: [{
                    label: 'Chuva media (mm)',
                    data: ordem.map(j => (temValor(j.chuva_media_mm) ? Number(j.chuva_media_mm) : null)),
                    backgroundColor: ordem.map(j => (j.indice === 0 ? '#0284c7' : '#bae6fd')),
                    borderRadius: 2
                }]
            },
            options: {
                plugins: {
                    legend: { display: false },
                    title: { display: true, text: 'Chuva media nos bairros (mm)', color: '#27272a', font: { size: 15, weight: '600', family: 'Helvetica' } }
                },
                scales: eixos('mm')
            }
        });
    }
    // Gráfico aprimorado: Distribuição total de todos os bairros por Região (RPA) e seus níveis
    function graficoRiscoPorRpa(bairros) {
        const rpas = {};
        bairros.forEach(b => {
            const rpa = b.rpa ? `RPA ${b.rpa}` : 'Outras';
            if (!rpas[rpa]) rpas[rpa] = { alto: 0, moderado: 0, baixo: 0 };
            
            const nivel = String(b.nivel_risco || 'BAIXO').toUpperCase();
            if (nivel === 'ALTO') rpas[rpa].alto++;
            else if (nivel === 'MODERADO') rpas[rpa].moderado++;
            else rpas[rpa].baixo++;
        });

        const labels = Object.keys(rpas).sort();
        const dataAlto = labels.map(l => rpas[l].alto);
        const dataModerado = labels.map(l => rpas[l].moderado);
        const dataBaixo = labels.map(l => rpas[l].baixo);

        return graficoParaImagem({
            type: 'bar',
            data: {
                labels: labels,
                datasets: [
                    { label: 'Risco Alto', data: dataAlto, backgroundColor: NIVEL.ALTO.barra, borderRadius: 2 },
                    { label: 'Risco Moderado', data: dataModerado, backgroundColor: NIVEL.MODERADO.barra, borderRadius: 2 },
                    { label: 'Risco Baixo', data: dataBaixo, backgroundColor: NIVEL.BAIXO.barra, borderRadius: 2 }
                ]
            },
            options: {
                plugins: {
                    legend: { position: 'bottom', labels: { color: '#71717a', font: { size: 10, family: 'Helvetica' }, boxWidth: 8 } },
                    title: { display: true, text: 'Distribuição de Bairros por Região (RPA)', color: '#27272a', font: { size: 15, weight: '600', family: 'Helvetica' } }
                },
                scales: {
                    x: { stacked: true, ticks: { color: '#71717a', font: { size: 11 } }, grid: { display: false } },
                    y: { stacked: true, beginAtZero: true, ticks: { color: '#71717a', font: { size: 11 }, stepSize: 5 }, grid: { color: '#f4f4f5' }, title: { display: true, text: 'Nº de bairros', color: '#71717a', font: { size: 11 } } }
                }
            }
        });
    }

    // Gráfico aprimorado: Distribuição da Intensidade da Chuva na Última Hora
    function graficoIntensidadeUltimaHora(bairros) {
        let fraca = 0, moderada = 0, forte = 0, violenta = 0;

        bairros.forEach(b => {
            // Tenta ler de diferentes variações possíveis da chave no objeto do backend
            const c1h = Number(b.precipitacao_1h ?? b.chuva_1h ?? b.valor_1h ?? 0);
            
            if (c1h > 50) violenta++;
            else if (c1h >= 10) forte++;
            else if (c1h >= 2.5) moderada++;
            else fraca++;
        });

        return graficoParaImagem({
            type: 'bar',
            data: {
                labels: ['Fraca (<2.5mm)', 'Mod. (2.5-10mm)', 'Forte (10-50mm)', 'Violenta (>50mm)'],
                datasets: [{
                    label: 'Nº de Bairros',
                    data: [fraca, moderada, forte, violenta],
                    backgroundColor: ['#93c5fd', '#f59e0b', '#f97316', '#dc2626'],
                    borderRadius: 2
                }]
            },
            options: {
                plugins: {
                    legend: { display: false },
                    title: { display: true, text: 'Intensidade da Chuva na Última Hora', color: '#27272a', font: { size: 15, weight: '600', family: 'Helvetica' } }
                },
                scales: {
                    x: { ticks: { color: '#71717a', font: { size: 10 } }, grid: { display: false } },
                    y: { beginAtZero: true, ticks: { color: '#71717a', font: { size: 11 }, stepSize: 10 }, grid: { color: '#f4f4f5' }, title: { display: true, text: 'Nº de bairros', color: '#71717a', font: { size: 11 } } }
                }
            }
        });
    }

    // ---------- Montagem do PDF Estilo Executivo ----------

    function tabela(doc, opcoes) {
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
        y = garantirEspaco(doc, y, 12);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11);
        doc.setTextColor(...COR.azul);
        doc.text(texto.toUpperCase(), 14, y);
        doc.setDrawColor(...COR.linha);
        doc.setLineWidth(0.2);
        doc.line(14, y + 2, 196, y + 2);
        return y + 7;
    }

    function paragrafos(doc, linhas, y, opcoes = {}) {
        const { tamanho = 9, cor = COR.texto, marcador = true } = opcoes;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(tamanho);
        doc.setTextColor(...cor);
        for (const linha of linhas) {
            const partes = doc.splitTextToSize(linha, marcador ? 174 : 182);
            y = garantirEspaco(doc, y, partes.length * 4.4 + 1);
            if (marcador) {
                doc.setTextColor(...COR.azul);
                doc.text('-', 15, y);
                doc.setTextColor(...cor);
            }
            doc.text(partes, marcador ? 19 : 14, y);
            y += partes.length * 4.4 + 1.2;
        }
        return y;
    }

    function desenharCabecalho(doc, dados) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(14);
        doc.setTextColor(...COR.texto);
        doc.text('S.M.A.R.  |  Relatorio Tecnico Operacional', 14, 14);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(...COR.suave);
        doc.text('Recife - PE (APAC / Defesa Civil)', 14, 19);

        const gerado = dataHoraRecife(dados.previsao_gerada_em);
        doc.text(`Gerado em: ${gerado} (Recife)`, 196, 19, { align: 'right' });

        doc.setDrawColor(...COR.linha);
        doc.setLineWidth(0.3);
        doc.line(14, 22, 196, 22);
    }

    function desenharKpis(doc, dados, y) {
        const est = dados.estatisticas || {};
        const itens = [
            { rotulo: 'Monitorados', valor: est.total_bairros, cor: COR.texto },
            { rotulo: 'Alto Risco', valor: est.alto_risco, cor: NIVEL.ALTO.text },
            { rotulo: 'Moderado', valor: est.moderado_risco, cor: NIVEL.MODERADO.text },
            { rotulo: 'Baixo Risco', valor: est.baixo_risco, cor: NIVEL.BAIXO.text }
        ];
        const largura = 43, gap = 3.3;
        itens.forEach((item, i) => {
            const x = 14 + i * (largura + gap);
            doc.setFillColor(...COR.fundoSuave);
            doc.setDrawColor(...COR.linha);
            doc.roundedRect(x, y, largura, 16, 1, 1, 'FD');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(14);
            doc.setTextColor(...item.cor);
            doc.text(String(temValor(item.valor) ? item.valor : '--'), x + largura / 2, y + 7.5, { align: 'center' });
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7.5);
            doc.setTextColor(...COR.suave);
            doc.text(item.rotulo.toUpperCase(), x + largura / 2, y + 12.5, { align: 'center' });
        });
        return y + 21;
    }

    function desenharAviso(doc, texto, y) {
        const partes = doc.splitTextToSize(texto, 172);
        const altura = partes.length * 4.2 + 5;
        y = garantirEspaco(doc, y, altura + 3);
        doc.setFillColor(254, 242, 242);
        doc.setDrawColor(254, 202, 202);
        doc.roundedRect(14, y, 182, altura, 1, 1, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(...NIVEL.ALTO.text);
        doc.text(partes, 18, y + 4.5);
        return y + altura + 3;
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
        styles: { font: 'helvetica', fontSize: 8, cellPadding: 1.8, textColor: COR.texto, lineColor: COR.linha, lineWidth: 0.15 },
        headStyles: { fillColor: [244, 244, 245], textColor: [39, 39, 42], fontStyle: 'bold', lineWidth: 0.15, lineColor: COR.linha },
        alternateRowStyles: { fillColor: [252, 252, 253] },
        margin: { left: 14, right: 14 }
    };

    function rodape(doc, dados) {
        const total = doc.getNumberOfPages();
        for (let i = 1; i <= total; i++) {
            doc.setPage(i);
            doc.setDrawColor(...COR.linha);
            doc.setLineWidth(0.2);
            doc.line(14, 287, 196, 287);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7.5);
            doc.setTextColor(...COR.suave);
            doc.text('S.M.A.R. - Relatorio tecnico informativo (nao substitui avisos oficiais da APAC e Defesa Civil).', 14, 291);
            doc.text(`Pagina ${i} de ${total}`, 196, 291, { align: 'right' });
        }
    }

    async function gerar(dados) {
        if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('A biblioteca de PDF (jsPDF) nao carregou.');
        if (!dados || !Array.isArray(dados.bairros) || dados.bairros.length === 0) throw new Error('Nao ha dados carregados.');

        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ unit: 'mm', format: 'a4' });

        const bairros = dados.bairros;
        const historico = dados.historico || {};
        const janelas = Array.isArray(historico.janelas) ? historico.janelas : [];
        const limiares = { moderado: historico.limiar_moderado_24h, alto: historico.limiar_alto_24h };
        const meta = dados.metadados || {};

        desenharCabecalho(doc, dados);
        let y = 28;

        const falhas = falhasDeFonte(dados);
        const indisponiveis = falhas.filter(f => !f.ok).map(f => NOMES_FONTES[f.nome] || f.nome);
        const emCache = falhas.filter(f => f.ok && f.origem === 'cache').map(f => NOMES_FONTES[f.nome] || f.nome);
        if (indisponiveis.length) {
            y = desenharAviso(doc, `ATENCAO: Dados indisponiveis na APAC (${indisponiveis.join(', ')}). Risco calculado sem estes dados.`, y);
        }
        if (emCache.length) {
            y = desenharAviso(doc, `Aviso: Usando ultimos dados validos em cache para ${emCache.join(', ')}.`, y);
        }

        // ----- 1. Visão Geral -----
        y = tituloSecao(doc, 'Visao Geral do Cenario', y);
        y = desenharKpis(doc, dados, y);

        const mare = bairros.find(b => temValor(b.nivel_mar));
        const proximasMares = (dados.tendencia_mar_proximas_horas || []).slice(0, 4)
            .map(m => `${m.hora} ${m.tipo || ''} ${fmt(m.altura, 2)} m`.replace(/\s+/g, ' ').trim());
        const resumo = [
            `Status geral do sistema: ${dados.alerta_geral || '--'}.`,
            `Nivel atual do mar: ${mare ? fmt(mare.nivel_mar, 2) + ' m' : '--'}.` + (proximasMares.length ? ` Proximas mares: ${proximasMares.join('; ')}.` : ''),
            `Preset de analise em uso: ${meta.preset_risco || '--'}.`
        ];
        y = paragrafos(doc, resumo, y);

        // ----- 2. Comparativo Histórico (Chuva) -----
        y += 2;
        y = tituloSecao(doc, '2. Historico comparativo de precipitacao (ultimas 120 h)', y);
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
            y = garantirEspaco(doc, y, 55);
            tabela(doc, {
                ...ESTILO_TABELA,
                startY: y,
                head: [['Janela', 'Periodo', 'Media (mm)', 'Maximo (mm) e bairro', `Mod. (>=${fmt(limiares.moderado, 0)}mm)`, `Alto (>=${fmt(limiares.alto, 0)}mm)`, 'Cobertura']],
                body: linhasTabela,
                columnStyles: { 0: { cellWidth: 28 }, 1: { cellWidth: 35 }, 2: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
                didParseCell: d => {
                    if (d.section === 'body' && d.row.index === 0) { d.cell.styles.fontStyle = 'bold'; d.cell.styles.fillColor = [224, 242, 254]; }
                }
            });
            y = yFinal(doc, y) + 5;

            // Gráficos Operacionais Substituídos (Chuva Média + Intensidade ou RPA)
            if (window.Chart) {
                const imgMedia = graficoChuvaMedia(janelas);
                const imgRpa = graficoRiscoPorRpa(bairros);
                y = garantirEspaco(doc, y, 55);
                doc.addImage(imgMedia, 'PNG', 14, y, 89, 37.5);
                doc.addImage(imgRpa, 'PNG', 107, y, 89, 37.5);
                y += 42;
            }
        } else {
            y = paragrafos(doc, ['Historico de chuva indisponivel nesta atualizacao.'], y);
        }

        // ----- 3. Bairros com maior variação -----
        y += 2;
        y = tituloSecao(doc, '3. Bairros com maior incremento de chuva', y);
        const variacoes = bairrosComMaiorVariacao(bairros, 10);
        if (variacoes.length) {
            tabela(doc, {
                ...ESTILO_TABELA,
                startY: y,
                head: [['Bairro', 'RPA', 'Hoje (mm)', 'Media anterior (mm)', 'Variacao (mm)', 'Maior ant. (mm)']],
                body: variacoes.map(v => [v.nome, v.rpa ?? '--', fmt(v.hoje), fmt(v.mediaAnt), '+' + fmt(v.delta), fmt(v.maiorAnterior)]),
                columnStyles: { 1: { halign: 'center' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } }
            });
            y = yFinal(doc, y) + 5;
        } else {
            y = paragrafos(doc, ['Nenhum bairro com aumento expressivo de chuva em relacao aos dias anteriores.'], y);
        }

        // ----- 4. Bairros em Risco -----
        y += 2;
        y = tituloSecao(doc, '4. Areas prioritarias de risco atual', y);
        const topRisco = bairrosPorRisco(bairros, 12);
        tabela(doc, {
            ...ESTILO_TABELA,
            startY: y,
            // Substituindo por uma métrica garantida e útil: Variação em relação à média ou histórico recente
            head: [['Bairro', 'RPA', 'Nivel', 'Indice', 'Chuva 24 h (mm)', 'Historico Janela (-24h)']],
            body: topRisco.map(b => {
                // Pega o valor da segunda janela do histórico (24 a 48h atrás) se disponível
                const hist = b.historico_chuva || [];
                const chuvaOntem = hist[1] !== undefined ? hist[1] : null;

                return [
                    b.nome, 
                    b.rpa ?? '--', 
                    b.nivel_risco, 
                    fmt(b.probabilidade_alagamento, 0) + '%', 
                    fmt(b.precipitacao_24h),
                    temValor(chuvaOntem) ? fmt(chuvaOntem) + ' mm' : '--'
                ];
            }),
            columnStyles: { 
                1: { halign: 'center' }, 
                2: { halign: 'center', cellWidth: 24 }, 
                3: { halign: 'right' }, 
                4: { halign: 'right' }, 
                5: { halign: 'right' } 
            },
            didParseCell: d => { if (d.column.index === 2) estiloNivel(d); }
        });
        y = yFinal(doc, y) + 5;

        // ----- 5. Notas Técnicas e Fontes -----
        y = tituloSecao(doc, '5. Parametros e fontes tecnicas', y);
        const fontes = meta.fontes || {};
        const nomesFontes = Object.keys(fontes);
        if (nomesFontes.length) {
            tabela(doc, {
                ...ESTILO_TABELA,
                startY: y,
                head: [['Fonte de Dados (APAC)', 'Status', 'Registros', 'Detalhe']],
                body: nomesFontes.map(n => {
                    const s = fontes[n];
                    const situacao = !s.ok ? 'INDISPONIVEL' : (s.origem === 'cache' ? 'cache valido' : 'ativo');
                    return [NOMES_FONTES[n] || n, situacao, String(s.n ?? 0), s.erro || '--'];
                }),
                columnStyles: { 2: { halign: 'right' } }
            });
            y = yFinal(doc, y) + 4;
        }

        const notas = [
            'Metodologia: O comparativo emprega janelas moveis de 24 h retroativas (ate 120 h), estruturadas com base nos registros pluviometricos oficiais.',
            'Interpolacao espacial: Os totais pluviometricos por bairro sao calculados via Ponderacao pelo Inverso da Distancia (IDW) cobrindo um raio de 30 km.',
            `Modelagem: O indice de risco e uma metrica analitica integrada (0 a 100%), orientada pelo preset atual: ${meta.preset_risco || '--'}.`
        ];
        y = paragrafos(doc, notas, y, { tamanho: 7.5, cor: COR.suave, marcador: false });

        rodape(doc, dados);

        const agora = new Date();
        const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Recife', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(agora);
        const p = Object.fromEntries(partes.map(x => [x.type, x.value]));
        doc.save(`relatorio-executivo-smar-${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}.pdf`);
    }

    return { gerar, resumoComparativo, gerarInsights, bairrosComMaiorVariacao, bairrosPorRisco, falhasDeFonte, fmt };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = RelatorioPDF;