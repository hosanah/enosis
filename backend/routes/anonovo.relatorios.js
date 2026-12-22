const express = require('express');
const router = express.Router();
const { getOracle } = require('../config/oracle');
const { filtroStatusReserva } = require('../services/status-reserva');
const PDFDocument = require('pdfkit');
const { COLORS, getEnotelLogoPath, drawReportHeader, drawTableHeaderBackground, drawSummaryCard } = require('../services/report-branding');

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const str = String(value).replace(/"/g, '""');
  return /[",;\n]/.test(str) ? `"${str}"` : str;
}

function enviarCsv(res, headers, rows, filename) {
  const linhas = [
    headers.map(csvEscape).join(';'),
    ...(rows || []).map((r) => (r || []).map(csvEscape).join(';'))
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(linhas.join('\r\n'));
}

async function getResumoVagas(db) {
  const resumoSql = `
    SELECT
      NVL((SELECT SUM(QUANTIDADE) FROM CM.ENOMARCACAOMESAANO), 0) AS TOTAL_VAGAS,
      NVL((SELECT COUNT(1) FROM CM.ENOMARCACAOITEMANO WHERE STATUS = 1), 0) AS TOTAL_OCUPADAS
    FROM DUAL
  `;
  const { rows } = await db.query(resumoSql, []);
  const resumo = (rows || [])[0] || {};

  const marcacoesSql = `
    SELECT
      TRUNC(UPDATE_AT) AS DIA,
      COUNT(1) AS TOTAL
    FROM CM.ENOMARCACAOITEMANO
    WHERE STATUS = 1
      AND UPDATE_AT IS NOT NULL
    GROUP BY TRUNC(UPDATE_AT)
    ORDER BY TRUNC(UPDATE_AT)
  `;
  const { rows: marcRows } = await db.query(marcacoesSql, []);
  const marcacoesPorDia = (marcRows || []).map((r) => ({
    dia: r.DIA ?? r.dia ?? null,
    total: r.TOTAL ?? r.total ?? 0
  }));

  return {
    totalVagas: resumo.TOTAL_VAGAS ?? resumo.total_vagas ?? 0,
    totalOcupadas: resumo.TOTAL_OCUPADAS ?? resumo.total_ocupadas ?? 0,
    marcacoesPorDia
  };
}

function desenharSumario(doc, totalVagas, totalOcupadas, marcacoesPorDia) {
  doc.addPage();
  drawReportHeader(doc, 'Resumo de vagas', 'Visão geral das marcações');
  drawSummaryCard(doc, 40, 126, 245, 'Total de vagas', totalVagas);
  drawSummaryCard(doc, 300, 126, 245, 'Vagas ocupadas', totalOcupadas);
  doc.font('Helvetica-Bold').fontSize(11).fillColor(COLORS.navy).text('Marcações por dia', 40, 205);
  let y = 229;
  (marcacoesPorDia || []).forEach((item) => {
    const diaValor = item.dia;
    const diaStr =
      diaValor instanceof Date
        ? diaValor.toLocaleDateString('pt-BR')
        : String(diaValor || '-');
    if (Math.floor((y - 229) / 22) % 2 === 0) doc.rect(40, y - 4, 505, 21).fill('#F8FAFC');
    doc.font('Helvetica').fontSize(9).fillColor(COLORS.text).text(diaStr, 52, y, { width: 300 });
    doc.font('Helvetica-Bold').fontSize(9).fillColor(COLORS.navy).text(String(item.total ?? 0), 450, y, { width: 80, align: 'right' });
    y += 22;
  });
}

async function getUhsSemMarcacao(db, idhotel) {
  const filtroStatus = await filtroStatusReserva();
  const buildSql = (telefoneExpr) => `
    WITH RESERVAS_BASE AS (
      SELECT
        RV.IDRESERVASFRONT,
        RV.NUMRESERVA,
        RV.CODUH,
        RV.IDHOTEL,
        H.NOME,
        H.SOBRENOME,
        ${telefoneExpr} AS TELEFONE,
        RV.DATACHEGPREVISTA,
        RV.DATAPARTPREVISTA,
        TRUNC(TO_DATE('31/12/' || EXTRACT(YEAR FROM RV.DATACHEGPREVISTA), 'DD/MM/YYYY')) AS TARGET_DIA
      FROM CM.RESERVASFRONT RV
      JOIN CM.MOVIMENTOHOSPEDES MH
        ON MH.IDRESERVASFRONT = RV.IDRESERVASFRONT
      JOIN CM.HOSPEDE H
        ON H.IDHOSPEDE = MH.IDHOSPEDE
      WHERE MH.PRINCIPAL = 'S'
        AND ${filtroStatus}
        AND RV.IDHOTEL = ?
        AND TRUNC(TO_DATE('31/12/' || EXTRACT(YEAR FROM RV.DATACHEGPREVISTA), 'DD/MM/YYYY')) >= TRUNC(RV.DATACHEGPREVISTA)
        AND TRUNC(TO_DATE('31/12/' || EXTRACT(YEAR FROM RV.DATACHEGPREVISTA), 'DD/MM/YYYY')) < TRUNC(RV.DATAPARTPREVISTA)
    )
    SELECT
      R.IDRESERVASFRONT,
      R.NUMRESERVA,
      R.CODUH,
      R.NOME,
      R.SOBRENOME,
      R.DATACHEGPREVISTA,
      R.DATAPARTPREVISTA,
      R.TELEFONE,
      'Nao' AS MARCACAO
    FROM RESERVAS_BASE R
    WHERE NOT EXISTS (
      SELECT 1
        FROM CM.ENOMARCACAOITEMANO EI
       WHERE EI.IDRESERVASFRONT = R.IDRESERVASFRONT
         AND EI.STATUS = 1
    )
    ORDER BY R.CODUH
  `;

  const telefoneVariacoes = ['H.TELEFONE', 'H.TELEFONE1', 'H.CELULAR', 'NULL'];

  for (const telExpr of telefoneVariacoes) {
    try {
      const { rows } = await db.query(buildSql(telExpr), [idhotel]);
      return rows || [];
    } catch (err) {
      const msg = (err && err.message) || '';
      if (msg.includes('ORA-00904') || msg.toUpperCase().includes('INVALID IDENTIFIER')) {
        console.warn(`Coluna de telefone indisponivel (${telExpr}), tentando variacao seguinte.`);
        continue;
      }
      throw err;
    }
  }

  return [];
}

function gerarPdfUhsSemMarcacao(res, data, nomeArquivo, titulo) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${nomeArquivo}.pdf"`);

  const doc = new PDFDocument({ margin: 40 });
  doc.pipe(res);

  const colWidths = [70, 60, 80, 80, 60, 100, 90];
  const headers = ['Reserva', 'UH', 'Check-in', 'Check-out', 'Marcacao', 'Nome', 'Sobrenome'];

  function drawHeader(showLogo = false) {
    let y = 40;

    if (showLogo) {
      try {
        const logoPath = getEnotelLogoPath();
        if (logoPath) doc.image(logoPath, 40, 28, { fit: [62, 62] });
      } catch (e) {
        console.log('Logo nao encontrada');
      }

      doc.font('Helvetica-Bold').fontSize(16).fillColor(COLORS.navy);
      doc.text(titulo, 150, 40, { align: 'left' });

      doc.font('Helvetica').fontSize(9).fillColor(COLORS.muted);
      doc.text(`Gerado em: ${new Date().toLocaleString('pt-BR')}`, 150, 60);

      y = 100;
    }

    doc.font('Helvetica-Bold').fontSize(10);
    drawTableHeaderBackground(doc, 40, y, 515, 25);
    doc.fillColor(COLORS.navy);

    let x = 40;
    headers.forEach((h, idx) => {
      doc.text(h, x + 6, y + 8, { width: colWidths[idx], continued: false });
      x += colWidths[idx];
    });

    doc.font('Helvetica');
    return y + 25;
  }

  let currentY = drawHeader(true);

  if (!data || data.length === 0) {
    doc.text('Nenhuma UH encontrada sem marcacao.', 40, currentY + 20);
    doc.end();
    return;
  }

  const bottomMargin = 60;
  const rowHeight = 22;

  data.forEach((r, index) => {
    if (currentY + rowHeight > doc.page.height - bottomMargin) {
      doc.addPage();
      currentY = drawHeader(false);
    }

    const reserva = r.NUMRESERVA ?? r.numreserva ?? '-';
    const uh = r.CODUH ?? r.coduh ?? '-';
    const marcacao = r.MARCACAO ?? r.marcacao ?? '-';
    const nome = r.NOME ?? r.nome ?? '-';
    const sobrenome = r.SOBRENOME ?? r.sobrenome ?? '-';
    const checkinVal = r.DATACHEGPREVISTA ?? r.datachegprevista ?? '';
    const checkoutVal = r.DATAPARTPREVISTA ?? r.datapartprevista ?? '';
    const checkin =
      checkinVal instanceof Date
        ? checkinVal.toLocaleDateString('pt-BR')
        : String(checkinVal || '');
    const checkout =
      checkoutVal instanceof Date
        ? checkoutVal.toLocaleDateString('pt-BR')
        : String(checkoutVal || '');

    doc.rect(40, currentY, 515, rowHeight).fillAndStroke(index % 2 ? '#FFFFFF' : '#F8FAFC', COLORS.line);

    let x = 40;
    const valores = [reserva, uh, checkin, checkout, marcacao, nome, sobrenome];
    valores.forEach((valor, idx) => {
      doc.text(String(valor || '-'), x + 6, currentY + 6, { width: colWidths[idx], continued: false });
      x += colWidths[idx];
    });

    currentY += rowHeight;
  });

  doc.end();
}

// GET /anonovo/relatorios/mesas-por-uh
// Relatório PDF: listagem de mesas por UH (Ano Novo)
router.get('/mesas-por-uh', async (req, res) => {
  try {
    const db = getOracle();
    const idhotel = Number(req.query.idhotel || 1);
    const formato = String(req.query.format || req.query.formato || '').toLowerCase();

    const sql = `
      -- 1) Mesas distintas
      WITH MESAS AS (
        SELECT DISTINCT
          RF.CODUH,
          RF.IDHOTEL,
          EM.NUMMESA,
          EI.DESCRICAO
        FROM CM.ENOMARCACAOMESAANO EM
        JOIN CM.ENOMARCACAOITEMANO EI 
          ON EI.IDMARCACAOMESA = EM.IDMARCACAOMESA
        JOIN CM.RESERVASFRONT RF 
          ON RF.IDRESERVASFRONT = EI.IDRESERVASFRONT
      ),

      -- 2) Contagem bruta
      CONTAGEM AS (
        SELECT 
          RF.CODUH,
          COUNT(*) AS QTD
        FROM CM.ENOMARCACAOMESAANO EM
        JOIN CM.ENOMARCACAOITEMANO EI 
          ON EI.IDMARCACAOMESA = EM.IDMARCACAOMESA
        JOIN CM.RESERVASFRONT RF 
          ON RF.IDRESERVASFRONT = EI.IDRESERVASFRONT
        GROUP BY RF.CODUH
      ),

      -- 3) Mesas numeradas
      MESAS_RN AS (
        SELECT
          CODUH,
          IDHOTEL,
          NUMMESA,
          DESCRICAO,
          ROW_NUMBER() OVER (
            PARTITION BY CODUH ORDER BY NUMMESA
          ) AS RN
        FROM MESAS
      )

      SELECT
        UH.CODUH,
        UH.IDHOTEL,

        MAX(CASE WHEN M.RN = 1 THEN M.NUMMESA END) AS MESA1,
        MAX(CASE WHEN M.RN = 2 THEN M.NUMMESA END) AS MESA2,
        MAX(CASE WHEN M.RN = 3 THEN M.NUMMESA END) AS MESA3,
        MAX(CASE WHEN M.RN = 4 THEN M.NUMMESA END) AS MESA4,
        MAX(CASE WHEN M.RN = 5 THEN M.NUMMESA END) AS MESA5,
        MAX(CASE WHEN M.RN = 6 THEN M.NUMMESA END) AS MESA6,

        C.QTD AS QUANTIDADE,

        MAX(CASE WHEN M.RN = 1 THEN M.DESCRICAO END) AS OBS1,
        MAX(CASE WHEN M.RN = 2 THEN M.DESCRICAO END) AS OBS2,
        MAX(CASE WHEN M.RN = 3 THEN M.DESCRICAO END) AS OBS3,
        MAX(CASE WHEN M.RN = 4 THEN M.DESCRICAO END) AS OBS4,
        MAX(CASE WHEN M.RN = 5 THEN M.DESCRICAO END) AS OBS5,
        MAX(CASE WHEN M.RN = 6 THEN M.DESCRICAO END) AS OBS6

      FROM CM.UH UH
      LEFT JOIN MESAS_RN M ON M.CODUH = UH.CODUH
      LEFT JOIN CONTAGEM  C ON C.CODUH = UH.CODUH

      WHERE UH.UHPOOL = 'S'
        AND UH.IDHOTEL = ?

      GROUP BY 
        UH.CODUH,
        UH.IDHOTEL,
        C.QTD

      ORDER BY UH.CODUH
    `;

    const { rows } = await db.query(sql, [idhotel]);
    const data = rows || [];
    const { totalVagas, totalOcupadas, marcacoesPorDia } = await getResumoVagas(db);

    if (formato === 'excel') {
      const csvRows = data.map((r) => {
        const coduh = r.CODUH ?? r.coduh ?? '';
        const mesas = [
          r.MESA1 ?? r.mesa1 ?? '',
          r.MESA2 ?? r.mesa2 ?? '',
          r.MESA3 ?? r.mesa3 ?? '',
          r.MESA4 ?? r.mesa4 ?? '',
          r.MESA5 ?? r.mesa5 ?? '',
          r.MESA6 ?? r.mesa6 ?? ''
        ]
          .filter((x) => x && x !== '')
          .join(', ');
        const quantidade = r.QUANTIDADE ?? r.quantidade ?? 0;
        const obsText = [
          r.OBS1 ?? r.obs1 ?? '',
          r.OBS2 ?? r.obs2 ?? '',
          r.OBS3 ?? r.obs3 ?? '',
          r.OBS4 ?? r.obs4 ?? '',
          r.OBS5 ?? r.obs5 ?? '',
          r.OBS6 ?? r.obs6 ?? ''
        ]
          .filter((x) => x && String(x).trim() !== '')
          .join(' | ');

        return [coduh, mesas || '-', quantidade || 0, '', obsText || ''];
      });

      return enviarCsv(
        res,
        ['UH', 'Mesas', 'Qtd', 'Compareceu', 'Obs'],
        csvRows,
        'relatorio-mesas-por-uh-anonovo.csv'
      );
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      'inline; filename="relatorio-mesas-por-uh-anonovo.pdf"'
    );

    const doc = new PDFDocument({ margin: 40 });
    doc.pipe(res);

    // Função para desenhar cabeçalho
    function drawHeader(showLogo = false) {
      let y = 40;

      if (showLogo) {
        try {
          const logoPath = getEnotelLogoPath();
          if (logoPath) doc.image(logoPath, 40, 28, { fit: [62, 62] });
        } catch (e) {
          console.log('Logo não encontrada');
        }

        doc.font('Helvetica-Bold').fontSize(16).fillColor(COLORS.navy);
        doc.text('Relatório - Mesas por UH (Ano Novo)', 150, 40, { align: 'left' });

        doc.font('Helvetica').fontSize(9).fillColor(COLORS.muted);
        doc.text(`Gerado em: ${new Date().toLocaleString('pt-BR')}`, 150, 60);

        y = 100;
      }

      // Cabeçalho da tabela
      doc.font('Helvetica-Bold').fontSize(10);

      // Fundo cinza do cabeçalho
      drawTableHeaderBackground(doc, 40, y, 515, 25);

      // Texto do cabeçalho
      doc.fillColor(COLORS.navy);
      doc.text('UH', 50, y + 8, { width: 60, continued: false });
      doc.text('Mesas', 120, y + 8, { width: 260, continued: false });
      doc.text('Qtd', 390, y + 8, { width: 60, align: 'center', continued: false });
      doc.text('Compareceu', 460, y + 8, { width: 85, align: 'center', continued: false });

      doc.font('Helvetica');
      return y + 25;
    }

    // Desenha primeira página com logo
    let currentY = drawHeader(true);

    const bottomMargin = 60;
    const lineHeight = 15;

    // Loop dos dados
    data.forEach((r, index) => {
      const coduh = r.CODUH ?? r.coduh ?? '';
      
      // Concatena mesas
      const mesas = [
        r.MESA1 ?? r.mesa1 ?? '',
        r.MESA2 ?? r.mesa2 ?? '',
        r.MESA3 ?? r.mesa3 ?? '',
        r.MESA4 ?? r.mesa4 ?? '',
        r.MESA5 ?? r.mesa5 ?? '',
        r.MESA6 ?? r.mesa6 ?? ''
      ].filter(x => x && x !== '').join(', ');

      const quantidade = r.QUANTIDADE ?? r.quantidade ?? 0;

      // Observações
      const obsText = [
        r.OBS1 ?? r.obs1 ?? '',
        r.OBS2 ?? r.obs2 ?? '',
        r.OBS3 ?? r.obs3 ?? '',
        r.OBS4 ?? r.obs4 ?? '',
        r.OBS5 ?? r.obs5 ?? '',
        r.OBS6 ?? r.obs6 ?? ''
      ].filter(x => x && String(x).trim() !== '').join(' | ');

      // Calcula altura do texto de mesas
      doc.fontSize(10);
      const mesasTextHeight = doc.heightOfString(mesas || '-', { 
        width: 260 
      });

      // Calcula altura das observações
      let obsTextHeight = 0;
      if (obsText) {
        doc.fontSize(8);
        obsTextHeight = doc.heightOfString(`Obs: ${obsText}`, { 
          width: 420 
        }) + 6;
      }

      // Altura total necessária para o registro
      const rowHeight = Math.max(lineHeight, mesasTextHeight + 6) + obsTextHeight;

      // Verifica se precisa de nova página
      if (currentY + rowHeight > doc.page.height - bottomMargin) {
        doc.addPage();
        currentY = drawHeader(false);
      }

      const rowStartY = currentY;

      // Desenha bordas da linha
      doc.rect(40, rowStartY, 515, rowHeight).fillAndStroke(index % 2 ? '#FFFFFF' : '#F8FAFC', COLORS.line);

      // Linhas verticais para separar colunas
      doc.moveTo(110, rowStartY).lineTo(110, rowStartY + rowHeight).stroke(COLORS.line);
      doc.moveTo(380, rowStartY).lineTo(380, rowStartY + rowHeight).stroke(COLORS.line);
      doc.moveTo(450, rowStartY).lineTo(450, rowStartY + rowHeight).stroke(COLORS.line);

      // Escreve conteúdo da linha
      doc.fillColor('#000000').fontSize(10);
      
      // UH
      doc.text(String(coduh), 50, rowStartY + 5, { 
        width: 60, 
        continued: false 
      });

      // Mesas
      doc.text(mesas || '-', 120, rowStartY + 5, { 
        width: 260, 
        continued: false 
      });

      // Observações (se existirem) - logo abaixo das mesas
      if (obsText) {
        const obsY = rowStartY + mesasTextHeight + 8;
        doc.fontSize(8).fillColor('#555555');
        doc.text(`Obs: ${obsText}`, 120, obsY, { 
          width: 260, 
          continued: false 
        });
      }

      // Quantidade
      doc.text(String(quantidade || '0'), 390, rowStartY + 5, { 
        width: 60, 
        align: 'center', 
        continued: false 
      });

      // Coluna Compareceu (vazia)
      doc.text('', 460, rowStartY + 5, { 
        width: 85, 
        align: 'center', 
        continued: false 
      });

      // Move para próxima linha
      currentY += rowHeight;
    });

    desenharSumario(doc, totalVagas, totalOcupadas, marcacoesPorDia);

    doc.end();

  } catch (err) {
    console.error('Erro ao gerar relatorio mesas-por-uh (Ano Novo):', err);
    res
      .status(500)
      .json({ error: 'Falha ao gerar relatório de mesas por UH (Ano Novo).' });
  }
});

// GET /anonovo/relatorios/uh-por-mesa
// Relatório PDF: listagem de UHs por mesa (Ano Novo)
router.get('/uh-por-mesa', async (req, res) => {
  try {
    const db = getOracle();
    const idhotel = Number(req.query.idhotel || 1);
    const formato = String(req.query.format || req.query.formato || '').toLowerCase();

    const sql = `
      -- 1) UHs distintas por mesa
      WITH UHS AS (
          SELECT DISTINCT
              EM.NUMMESA,
              EM.ORDEM,
              RF.CODUH,
              EI.DESCRICAO
          FROM CM.ENOMARCACAOMESAANO EM
          JOIN CM.ENOMARCACAOITEMANO EI 
            ON EI.IDMARCACAOMESA = EM.IDMARCACAOMESA
          JOIN CM.RESERVASFRONT RF 
            ON RF.IDRESERVASFRONT = EI.IDRESERVASFRONT
          WHERE RF.IDHOTEL = ?
      ),

      -- 2) Contagem de UHs por mesa
      CONTAGEM AS (
          SELECT 
              EM.NUMMESA,
              EM.ORDEM,
              COUNT(DISTINCT RF.CODUH) AS QTD
          FROM CM.ENOMARCACAOMESAANO EM
          JOIN CM.ENOMARCACAOITEMANO EI 
            ON EI.IDMARCACAOMESA = EM.IDMARCACAOMESA
          JOIN CM.RESERVASFRONT RF 
            ON RF.IDRESERVASFRONT = EI.IDRESERVASFRONT
          WHERE RF.IDHOTEL = ?
          GROUP BY EM.NUMMESA, EM.ORDEM
      ),

      -- 3) UHs numeradas dentro de cada mesa
      UHS_RN AS (
          SELECT
              NUMMESA,
              ORDEM,
              CODUH,
              DESCRICAO,
              ROW_NUMBER() OVER (
                  PARTITION BY NUMMESA ORDER BY CODUH
              ) AS RN
          FROM UHS
      )
      SELECT
          M.NUMMESA,
          M.ORDEM,

          MAX(CASE WHEN U.RN = 1 THEN U.CODUH END) AS UH1,
          MAX(CASE WHEN U.RN = 2 THEN U.CODUH END) AS UH2,
          MAX(CASE WHEN U.RN = 3 THEN U.CODUH END) AS UH3,
          MAX(CASE WHEN U.RN = 4 THEN U.CODUH END) AS UH4,
          MAX(CASE WHEN U.RN = 5 THEN U.CODUH END) AS UH5,
          MAX(CASE WHEN U.RN = 6 THEN U.CODUH END) AS UH6,
          C.QTD AS QUANTIDADE,
          MAX(CASE WHEN U.RN = 1 THEN U.DESCRICAO END) AS OBS1,
          MAX(CASE WHEN U.RN = 2 THEN U.DESCRICAO END) AS OBS2,
          MAX(CASE WHEN U.RN = 3 THEN U.DESCRICAO END) AS OBS3,
          MAX(CASE WHEN U.RN = 4 THEN U.DESCRICAO END) AS OBS4,
          MAX(CASE WHEN U.RN = 5 THEN U.DESCRICAO END) AS OBS5,
          MAX(CASE WHEN U.RN = 6 THEN U.DESCRICAO END) AS OBS6
      FROM CM.ENOMARCACAOMESAANO M
      LEFT JOIN UHS_RN U ON U.NUMMESA = M.NUMMESA
      LEFT JOIN CONTAGEM C ON C.NUMMESA = M.NUMMESA AND C.ORDEM = M.ORDEM
      GROUP BY 
          M.NUMMESA,
          M.ORDEM,
          C.QTD

      ORDER BY 
          M.ORDEM,
          M.NUMMESA
    `;

    const { rows } = await db.query(sql, [idhotel, idhotel]);
    const data = rows || [];
    const { totalVagas, totalOcupadas, marcacoesPorDia } = await getResumoVagas(db);

    if (formato === 'excel') {
      const csvRows = data.map((r) => {
        const mesa = r.NUMMESA ?? r.nummesa ?? '';
        const uhsText = [
          r.UH1 ?? r.uh1 ?? '',
          r.UH2 ?? r.uh2 ?? '',
          r.UH3 ?? r.uh3 ?? '',
          r.UH4 ?? r.uh4 ?? '',
          r.UH5 ?? r.uh5 ?? '',
          r.UH6 ?? r.uh6 ?? ''
        ]
          .filter((x) => x && String(x).trim() !== '')
          .join(', ');
        const quantidade = r.QUANTIDADE ?? r.quantidade ?? 0;
        const obsText = [
          r.OBS1 ?? r.obs1 ?? '',
          r.OBS2 ?? r.obs2 ?? '',
          r.OBS3 ?? r.obs3 ?? '',
          r.OBS4 ?? r.obs4 ?? '',
          r.OBS5 ?? r.obs5 ?? '',
          r.OBS6 ?? r.obs6 ?? ''
        ]
          .filter((x) => x && String(x).trim() !== '')
          .join(' | ');

        return [mesa, uhsText || '-', quantidade || 0, obsText || ''];
      });

      return enviarCsv(
        res,
        ['Mesa', 'UHs', 'Qtd UHs', 'Observacoes'],
        csvRows,
        'relatorio-uh-por-mesa-anonovo.csv'
      );
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      'inline; filename="relatorio-uh-por-mesa-anonovo.pdf"'
    );

    const doc = new PDFDocument({ margin: 40 });
    doc.pipe(res);

    function drawHeader(showLogo = false) {
      let y = 40;

      if (showLogo) {
        try {
          const logoPath = getEnotelLogoPath();
          if (logoPath) doc.image(logoPath, 40, 28, { fit: [62, 62] });
        } catch (e) {
          console.log('Logo não encontrada');
        }

        doc.font('Helvetica-Bold').fontSize(16).fillColor(COLORS.navy);
        doc.text('Relatório - UHs por Mesa (Ano Novo)', 150, 40, { align: 'left' });

        doc.font('Helvetica').fontSize(9).fillColor(COLORS.muted);
        doc.text(`Gerado em: ${new Date().toLocaleString('pt-BR')}`, 150, 60);

        y = 100;
      }

      doc.font('Helvetica-Bold').fontSize(10);
      drawTableHeaderBackground(doc, 40, y, 515, 25);

      doc.fillColor(COLORS.navy);
      doc.text('Mesa', 50, y + 8, { width: 60, continued: false });
      doc.text('UHs', 120, y + 8, { width: 220, continued: false });
      doc.text('Qtd UHs', 360, y + 8, { width: 70, align: 'center', continued: false });
      doc.text('Observações', 440, y + 8, { width: 100, align: 'center', continued: false });

      doc.font('Helvetica');
      return y + 25;
    }

    let currentY = drawHeader(true);
    const bottomMargin = 60;
    const lineHeight = 15;

    data.forEach((r, index) => {
      const mesa = r.NUMMESA ?? r.nummesa ?? '';

      const uhsText = [
        r.UH1 ?? r.uh1 ?? '',
        r.UH2 ?? r.uh2 ?? '',
        r.UH3 ?? r.uh3 ?? '',
        r.UH4 ?? r.uh4 ?? '',
        r.UH5 ?? r.uh5 ?? '',
        r.UH6 ?? r.uh6 ?? ''
      ].filter((x) => x && String(x).trim() !== '').join(', ');

      const quantidade = r.QUANTIDADE ?? r.quantidade ?? 0;

      const obsText = [
        r.OBS1 ?? r.obs1 ?? '',
        r.OBS2 ?? r.obs2 ?? '',
        r.OBS3 ?? r.obs3 ?? '',
        r.OBS4 ?? r.obs4 ?? '',
        r.OBS5 ?? r.obs5 ?? '',
        r.OBS6 ?? r.obs6 ?? ''
      ].filter((x) => x && String(x).trim() !== '').join(' | ');

      doc.fontSize(10);
      const uhsHeight = doc.heightOfString(uhsText || '-', { width: 220 });

      let obsHeight = 0;
      if (obsText) {
        doc.fontSize(8);
        obsHeight = doc.heightOfString(`Obs: ${obsText}`, { width: 100 }) + 6;
      }

      const rowHeight = Math.max(lineHeight, uhsHeight + 6) + obsHeight;

      if (currentY + rowHeight > doc.page.height - bottomMargin) {
        doc.addPage();
        currentY = drawHeader(false);
      }

      const rowStartY = currentY;
      doc.rect(40, rowStartY, 515, rowHeight).fillAndStroke(index % 2 ? '#FFFFFF' : '#F8FAFC', COLORS.line);

      doc.moveTo(110, rowStartY).lineTo(110, rowStartY + rowHeight).stroke(COLORS.line);
      doc.moveTo(360, rowStartY).lineTo(360, rowStartY + rowHeight).stroke(COLORS.line);
      doc.moveTo(430, rowStartY).lineTo(430, rowStartY + rowHeight).stroke(COLORS.line);

      doc.fillColor('#000000').fontSize(10);
      doc.text(String(mesa), 50, rowStartY + 5, { width: 60, continued: false });
      doc.text(uhsText || '-', 120, rowStartY + 5, { width: 230, continued: false });
      doc.text(String(quantidade || '0'), 365, rowStartY + 5, { width: 60, align: 'center', continued: false });

      if (obsText) {
        const obsY = rowStartY + uhsHeight + 8;
        doc.fontSize(8).fillColor('#555555');
        doc.text(`Obs: ${obsText}`, 440, obsY, { width: 100, continued: false });
      }

      currentY += rowHeight;
    });

    desenharSumario(doc, totalVagas, totalOcupadas, marcacoesPorDia);

    doc.end();

  } catch (err) {
    console.error('Erro ao gerar relatorio uh-por-mesa (Ano Novo):', err);
    res
      .status(500)
      .json({ error: 'Falha ao gerar Relatório de UH por mesa (Ano Novo).' });
  }
});

// GET /anonovo/relatorios/uhs-sem-marcacao
// Relatorio PDF: UHs sem marcacao de mesa (Ano Novo)
router.get('/uhs-sem-marcacao', async (req, res) => {
  try {
    const db = getOracle();
    const idhotel = Number(req.query.idhotel || 1);
    const formato = String(req.query.format || req.query.formato || '').toLowerCase();
    const data = await getUhsSemMarcacao(db, idhotel);

    if (formato === 'excel') {
      const csvRows = (data || []).map((r) => [
        r.NUMRESERVA ?? r.numreserva ?? '-',
        r.CODUH ?? r.coduh ?? '-',
        r.DATACHEGPREVISTA ?? r.datachegprevista ?? '',
        r.DATAPARTPREVISTA ?? r.datapartprevista ?? '',
        r.MARCACAO ?? r.marcacao ?? 'Nao',
        r.NOME ?? r.nome ?? '-',
        r.SOBRENOME ?? r.sobrenome ?? '-'
      ]);

      return enviarCsv(
        res,
        ['Reserva', 'UH', 'Data Checkin', 'Data Checkout', 'Marcacao', 'Nome', 'Sobrenome'],
        csvRows,
        'relatorio-uhs-sem-marcacao-anonovo.csv'
      );
    }

    gerarPdfUhsSemMarcacao(
      res,
      data,
      'relatorio-uhs-sem-marcacao-anonovo',
      'Relatorio - UHs sem marcacao (Ano Novo)'
    );
  } catch (err) {
    console.error('Erro ao gerar relatorio uhs-sem-marcacao (Ano Novo):', err);
    res
      .status(500)
      .json({ error: 'Falha ao gerar Relatorio de UHs sem marcacao (Ano Novo).' });
  }
});

module.exports = router;
