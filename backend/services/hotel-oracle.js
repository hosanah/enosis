// Lado do hotel na troca de dados do modo local: lê e grava no Oracle o que o n8n leva e traz.
// O formato das linhas é o que services/integracao.js espera.
const { EVENTOS } = require('../config/local');
const { erro } = require('./automarcacao-config');

const MAX_CADEIRAS = 500;

const SQL_HOSPEDES = `
  SELECT RV.IDRESERVASFRONT, RV.NUMRESERVA, RV.CODUH, NVL(RV.IDHOTEL, 0) AS IDHOTEL, RV.STATUSRESERVA,
         TO_CHAR(RV.DATACHEGPREVISTA, 'YYYY-MM-DD') AS CHECKIN,
         TO_CHAR(RV.DATAPARTPREVISTA, 'YYYY-MM-DD') AS CHECKOUT,
         H.IDHOSPEDE, H.NOME, H.SOBRENOME, MH.PRINCIPAL,
         CASE WHEN MH.PRINCIPAL = 'S' THEN (
           SELECT MAX(CASE
                    WHEN TEL.DDI IS NULL THEN NULL
                    WHEN SUBSTR(TRIM(TO_CHAR(TEL.DDI)), 1, 1) = '+' THEN TRIM(TO_CHAR(TEL.DDI))
                    ELSE '+' || TRIM(TO_CHAR(TEL.DDI))
                  END || TRIM(TO_CHAR(TEL.DDD)) || TRIM(TO_CHAR(TEL.NUMERO)))
             FROM CM.VWENDERECO VE
             JOIN CM.TELENDPESS TEL ON TEL.IDENDERECO = VE.IDENDERECO
            WHERE VE.IDPESSOA = H.IDHOSPEDE) END AS TELEFONE
    FROM CM.RESERVASFRONT RV
    JOIN CM.MOVIMENTOHOSPEDES MH ON MH.IDRESERVASFRONT = RV.IDRESERVASFRONT
    JOIN CM.HOSPEDE H ON H.IDHOSPEDE = MH.IDHOSPEDE
   WHERE RV.DATACHEGPREVISTA IS NOT NULL
     AND RV.DATAPARTPREVISTA IS NOT NULL
     AND ((RV.STATUSRESERVA IN (1, 2)
           AND RV.DATAPARTPREVISTA >= TRUNC(SYSDATE)
           AND RV.DATACHEGPREVISTA < TRUNC(SYSDATE) + ?)
       OR EXISTS (SELECT 1 FROM CM.ENOMARCACAOITEM I WHERE I.IDRESERVASFRONT = RV.IDRESERVASFRONT)
       OR EXISTS (SELECT 1 FROM CM.ENOMARCACAOITEMANO I WHERE I.IDRESERVASFRONT = RV.IDRESERVASFRONT))`;

const SQL_MESAS = Object.entries(EVENTOS).map(([evento, { mesa, item }]) => `
  SELECT '${evento}' AS EVENTO, EM.IDMARCACAOMESA, EM.NUMMESA, EM.ORDEM, EM.QUANTIDADE,
         EI.IDMARCACAOITEM, EI.IDRESERVASFRONT, EI.STATUS, EI.DESCRICAO,
         TO_CHAR(EI.UPDATE_AT, 'YYYY-MM-DD HH24:MI:SS') AS UPDATE_AT
    FROM CM.${mesa} EM
    LEFT JOIN CM.${item} EI ON EI.IDMARCACAOMESA = EM.IDMARCACAOMESA`).join('\n  UNION ALL');

const linhas = async (db, sql, params = []) => ({ linhas: (await db.query(sql, params)).rows });

const lerHospedes = (db, dias = 15) => linhas(db, SQL_HOSPEDES, [dias]);
const lerMesas = (db) => linhas(db, SQL_MESAS);
const lerUhs = (db) => linhas(db, "SELECT CODUH, IDHOTEL FROM CM.UH WHERE UHPOOL = 'S'");

function lerCadeiras(corpo) {
  const cadeiras = corpo?.cadeiras;
  if (!Array.isArray(cadeiras) || !cadeiras.length || cadeiras.length > MAX_CADEIRAS) {
    throw erro(400, `Envie "cadeiras" com 1 a ${MAX_CADEIRAS} itens.`, 'DADOS_INVALIDOS');
  }
  return cadeiras.map((c, i) => {
    const naoNegativo = (v) => Number.isSafeInteger(v) && v >= 0;
    if (!c || !Object.hasOwn(EVENTOS, c.evento) || !naoNegativo(c.idmarcacaoitem) || !naoNegativo(c.idreservasfront)
      || !naoNegativo(c.anterior) || ![0, 1].includes(c.status)) {
      throw erro(400, `Cadeira ${i + 1} inválida.`, 'DADOS_INVALIDOS');
    }
    return { ...c, descricao: String(c.descricao ?? '') || null };
  });
}

// Só troca a cadeira que ainda está como o Enosis conhecia ("anterior") ou já com o valor novo.
// Devolve as cadeiras relidas do Oracle: é por elas que o Enosis sabe o que ficou gravado.
async function gravarCadeiras(db, corpo) {
  const cadeiras = lerCadeiras(corpo);
  await db.transaction(async (query) => {
    for (const c of cadeiras) {
      try {
        await query(`UPDATE CM.${EVENTOS[c.evento].item}
            SET IDRESERVASFRONT = NULLIF(?, 0), STATUS = ?, DESCRICAO = ?
          WHERE IDMARCACAOITEM = ? AND NVL(IDRESERVASFRONT, 0) IN (?, ?)`,
        [c.idreservasfront, c.status, c.descricao, c.idmarcacaoitem, c.anterior, c.idreservasfront]);
      } catch (e) {
        // Uma cadeira recusada não segura as outras. Ela volta na próxima rodada.
        console.error(`Cadeira ${c.idmarcacaoitem} (${c.evento}) não gravada no Oracle:`, e.message);
      }
    }
  });
  const relidas = [];
  for (const [evento, { item }] of Object.entries(EVENTOS)) {
    const ids = cadeiras.filter((c) => c.evento === evento).map((c) => c.idmarcacaoitem);
    if (!ids.length) continue;
    const { rows } = await db.query(`SELECT '${evento}' AS EVENTO, IDMARCACAOITEM, IDRESERVASFRONT, STATUS, DESCRICAO
      FROM CM.${item} WHERE IDMARCACAOITEM IN (${ids.map(() => '?').join(', ')})`, ids);
    relidas.push(...rows);
  }
  return { linhas: relidas };
}

module.exports = { lerHospedes, lerMesas, lerUhs, gravarCadeiras };
