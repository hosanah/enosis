const { filtroStatusReserva } = require('./status-reserva');
const { erro } = require('./automarcacao-config');

// Mesmas tabelas usadas pelos atendentes, uma dupla por evento
const TABELAS = {
  anonovo: { mesa: 'CM.ENOMARCACAOMESAANO', item: 'CM.ENOMARCACAOITEMANO' },
  natal: { mesa: 'CM.ENOMARCACAOMESA', item: 'CM.ENOMARCACAOITEM' }
};
const CALL_TIMEOUT_MS = Number(process.env.AUTOMARCACAO_CALL_TIMEOUT_MS) || 15000;
const DESCRICAO = 'Automarcação';
const CADEIRA_LIVRE = '(IDRESERVASFRONT IS NULL OR IDRESERVASFRONT = 0) AND (STATUS IS NULL OR STATUS <> 1)';

const campo = (r, nome) => r[nome] ?? r[nome.toLowerCase()];
const primeiroNome = (nome) => {
  const p = String(nome || '').trim().split(/\s+/)[0].toLowerCase();
  return p.charAt(0).toUpperCase() + p.slice(1);
};

// Só entram reservas cuja estadia inclui a noite do evento
async function selecionarReserva(condicao) {
  return `
    SELECT RV.IDRESERVASFRONT, RV.NUMRESERVA, RV.CODUH, H.NOME,
           (SELECT COUNT(MH2.IDHOSPEDE)
              FROM CM.MOVIMENTOHOSPEDES MH2
             WHERE MH2.IDRESERVASFRONT = RV.IDRESERVASFRONT) AS TOTALHOSPEDES
      FROM CM.RESERVASFRONT RV
      JOIN CM.MOVIMENTOHOSPEDES MH ON MH.IDRESERVASFRONT = RV.IDRESERVASFRONT AND MH.PRINCIPAL = 'S'
      JOIN CM.HOSPEDE H ON H.IDHOSPEDE = MH.IDHOSPEDE
     WHERE ${await filtroStatusReserva()}
       AND TRUNC(RV.DATACHEGPREVISTA) <= TO_DATE(?, 'YYYY-MM-DD')
       AND TRUNC(RV.DATAPARTPREVISTA) > TO_DATE(?, 'YYYY-MM-DD')
       AND ${condicao}`;
}

function mapearReserva(r) {
  return {
    idreservasfront: Number(campo(r, 'IDRESERVASFRONT')),
    numreserva: String(campo(r, 'NUMRESERVA') ?? ''),
    coduh: String(campo(r, 'CODUH') ?? '').trim(),
    nome: primeiroNome(campo(r, 'NOME')),
    totalHospedes: Math.max(1, Number(campo(r, 'TOTALHOSPEDES')) || 0)
  };
}

async function consultarReservas(db, condicao, params, dataEvento) {
  let rows;
  try {
    ({ rows } = await db.query(await selecionarReserva(condicao), [dataEvento, dataEvento, ...params], { callTimeout: CALL_TIMEOUT_MS }));
  } catch (e) {
    // Texto digitado onde a coluna é numérica: não existe reserva com esse valor
    if (/ORA-01722/.test(e.message)) return [];
    throw e;
  }
  // Uma linha por reserva, mesmo que o cadastro tenha mais de um hóspede principal
  return [...new Map((rows || []).map((r) => [campo(r, 'IDRESERVASFRONT'), mapearReserva(r)])).values()];
}

// O hóspede digita "101" e o cadastro pode ter "0101", "101 " ou "A-101": compara sem pontuação e sem zeros à esquerda
const SQL_UH = "LTRIM(UPPER(REPLACE(REPLACE(REPLACE(REPLACE(RV.CODUH, ' ', ''), '-', ''), '.', ''), '/', '')), '0')";
const normalizarUh = (uh) => String(uh).toUpperCase().replace(/[ \-./]/g, '').replace(/^0+/, '');

async function buscarPorApartamento(db, apartamento, dataEvento) {
  const achadas = await consultarReservas(db, `${SQL_UH} = ?`, [normalizarUh(apartamento)], dataEvento);
  const exatas = achadas.filter((r) => r.coduh.toUpperCase() === apartamento);
  return exatas.length ? exatas : achadas;
}

// Não achou: escreve no log o que existe com esse apartamento ou reserva, sem nome de hóspede,
// para saber se foi data, status, código da UH ou cadastro sem hóspede principal
async function registrarBuscaVazia(db, dados, dataEvento) {
  const porReserva = !!dados.numreserva;
  const digitado = porReserva ? dados.numreserva : dados.apartamento;
  const nucleo = porReserva ? digitado : normalizarUh(digitado) || digitado;
  const { rows } = await db.query(`
    SELECT RV.CODUH, RV.NUMRESERVA, RV.STATUSRESERVA, RV.DATACHEGPREVISTA, RV.DATAPARTPREVISTA,
           (SELECT COUNT(MH.IDHOSPEDE) FROM CM.MOVIMENTOHOSPEDES MH
             WHERE MH.IDRESERVASFRONT = RV.IDRESERVASFRONT AND MH.PRINCIPAL = 'S') AS PRINCIPAIS
      FROM CM.RESERVASFRONT RV
     WHERE ${porReserva ? "TRIM(TO_CHAR(RV.NUMRESERVA))" : 'UPPER(RV.CODUH)'} LIKE ?
     ORDER BY RV.DATAPARTPREVISTA DESC
     OFFSET ? ROWS FETCH NEXT ? ROWS ONLY`, [`%${nucleo}%`, 0, 10], { callTimeout: CALL_TIMEOUT_MS });
  const dia = (d) => (d instanceof Date ? d.toLocaleDateString('pt-BR') : '-');
  const linhas = (rows || []).map((r) => `  UH "${campo(r, 'CODUH') ?? ''}", reserva ${campo(r, 'NUMRESERVA')}, status ${campo(r, 'STATUSRESERVA')}, ${dia(campo(r, 'DATACHEGPREVISTA'))} a ${dia(campo(r, 'DATAPARTPREVISTA'))}, hóspedes principais: ${campo(r, 'PRINCIPAIS')}`);
  console.warn(`Automarcação não achou ${porReserva ? 'a reserva' : 'o apartamento'} "${digitado}" para a noite de ${dataEvento}. ${linhas.length ? 'Parecidas no cadastro:' : 'Nada parecido no cadastro.'}${linhas.map((l) => `\n${l}`).join('')}`);
}

// Identificação: número da reserva ou apartamento
async function identificar(db, dados, dataEvento) {
  const reservas = dados.numreserva
    ? await consultarReservas(db, 'RV.NUMRESERVA = ?', [dados.numreserva], dataEvento)
    : await buscarPorApartamento(db, dados.apartamento, dataEvento);
  if (!reservas.length) {
    await registrarBuscaVazia(db, dados, dataEvento).catch((e) => console.error('Automarcação: falha ao registrar a busca vazia:', e.message));
    throw erro(404, 'Não encontramos uma reserva com esses dados para a noite do evento. Confira ou fale com o atendente.', 'RESERVA_NAO_ENCONTRADA');
  }
  if (reservas.length > 1) {
    throw erro(409, dados.numreserva
      ? 'Este número tem mais de um apartamento. Entre pelo apartamento.'
      : 'Este apartamento tem mais de uma reserva. Entre pelo número da reserva.', 'RESERVA_DUPLICADA');
  }
  return reservas[0];
}

async function buscarReservaPorId(db, id, dataEvento) {
  const [reserva] = await consultarReservas(db, 'RV.IDRESERVASFRONT = ?', [id], dataEvento);
  if (!reserva) throw erro(404, 'A reserva não está mais disponível para marcação. Fale com o atendente.', 'RESERVA_NAO_ENCONTRADA');
  return reserva;
}

async function buscarMarcacoes(query, evento, idreservasfront) {
  const t = TABELAS[evento];
  const { rows } = await query(`
    SELECT EM.NUMMESA, COUNT(EI.IDMARCACAOITEM) AS QUANTIDADE
      FROM ${t.item} EI
      JOIN ${t.mesa} EM ON EM.IDMARCACAOMESA = EI.IDMARCACAOMESA
     WHERE EI.IDRESERVASFRONT = ?
     GROUP BY EM.NUMMESA
     ORDER BY EM.NUMMESA`, [idreservasfront]);
  return (rows || []).map((r) => ({ nummesa: campo(r, 'NUMMESA'), quantidade: Number(campo(r, 'QUANTIDADE')) }));
}

// Lugares livres contados pelas cadeiras que a gravação consegue ocupar de fato
async function consultarMesas(db, evento) {
  const t = TABELAS[evento];
  const { rows } = await db.query(`
    SELECT EM.IDMARCACAOMESA, EM.NUMMESA,
           COUNT(EI.IDMARCACAOITEM) AS TOTAL,
           SUM(CASE WHEN EI.IDMARCACAOITEM IS NOT NULL
                     AND (EI.IDRESERVASFRONT IS NULL OR EI.IDRESERVASFRONT = 0)
                     AND (EI.STATUS IS NULL OR EI.STATUS <> 1) THEN 1 ELSE 0 END) AS LIVRES
      FROM ${t.mesa} EM
      LEFT JOIN ${t.item} EI ON EI.IDMARCACAOMESA = EM.IDMARCACAOMESA
     GROUP BY EM.IDMARCACAOMESA, EM.NUMMESA`, [], { callTimeout: CALL_TIMEOUT_MS });
  return (rows || []).map((r) => ({
    id: Number(campo(r, 'IDMARCACAOMESA')),
    nummesa: campo(r, 'NUMMESA'),
    total: Number(campo(r, 'TOTAL')) || 0,
    livres: Number(campo(r, 'LIVRES')) || 0
  }));
}

const emAndamento = new Set(); // evita duas marcações simultâneas da mesma reserva

// Ocupa exatamente a quantidade pedida ou nenhuma cadeira
// Ocupa todas as cadeiras pedidas ou nenhuma. Usada pelo hóspede e pelos atendentes: a mesa
// fica travada até o fim da transação, então duas marcações nela passam uma de cada vez.
async function ocuparCadeiras(db, evento, { idmarcacaomesa, idreservasfront, quantidade, descricao }, validar) {
  const t = TABELAS[evento];
  try {
    return await db.transaction(async (query) => {
      const { rows: mesas } = await query(
        `SELECT NUMMESA FROM ${t.mesa} WHERE IDMARCACAOMESA = ? FOR UPDATE WAIT 5`, [idmarcacaomesa]);
      if (!mesas.length) throw erro(404, 'Mesa não encontrada.', 'MESA_NAO_ENCONTRADA');
      if (validar) await validar(query);

      const { rows: livres } = await query(
        `SELECT IDMARCACAOITEM FROM ${t.item} WHERE IDMARCACAOMESA = ? AND ${CADEIRA_LIVRE} ORDER BY IDMARCACAOITEM`, [idmarcacaomesa]);
      const ids = livres.slice(0, quantidade).map((r) => campo(r, 'IDMARCACAOITEM'));
      const semLugar = () => erro(409, 'Esses lugares acabaram de ser ocupados. Escolha outra mesa.', 'SEM_LUGAR');
      if (ids.length < quantidade) throw semLugar();

      const { rowCount } = await query(
        `UPDATE ${t.item} SET IDRESERVASFRONT = ?, STATUS = 1, DESCRICAO = ?
          WHERE IDMARCACAOITEM IN (${ids.map(() => '?').join(', ')}) AND ${CADEIRA_LIVRE}`,
        [idreservasfront, descricao, ...ids]);
      // Outro sistema pode ter ocupado parte das cadeiras sem travar a mesa: desfaz tudo
      if (rowCount !== quantidade) throw semLugar();
      return { nummesa: campo(mesas[0], 'NUMMESA'), quantidade };
    }, { callTimeout: CALL_TIMEOUT_MS });
  } catch (e) {
    if (/ORA-30006|ORA-00054/.test(e.message)) throw erro(409, 'Outra pessoa está marcando nesta mesa. Tente de novo em instantes.', 'MESA_EM_USO');
    throw e;
  }
}

async function marcar(db, evento, reserva, { idmarcacaomesa, quantidade }) {
  if (quantidade > reserva.totalHospedes) {
    throw erro(422, `Sua reserva tem ${reserva.totalHospedes} hóspede(s). Para mais lugares, fale com o atendente.`, 'ACIMA_DOS_HOSPEDES');
  }
  const chave = `${evento}:${reserva.idreservasfront}`;
  if (emAndamento.has(chave)) throw erro(409, 'Sua marcação já está sendo feita. Aguarde um instante.', 'EM_ANDAMENTO');
  emAndamento.add(chave);
  try {
    return await ocuparCadeiras(db, evento,
      { idmarcacaomesa, idreservasfront: reserva.idreservasfront, quantidade, descricao: DESCRICAO },
      async (query) => {
        if ((await buscarMarcacoes(query, evento, reserva.idreservasfront)).length) {
          throw erro(409, 'Sua reserva já tem mesa marcada. Para trocar, fale com o atendente.', 'JA_MARCADA');
        }
      });
  } finally {
    emAndamento.delete(chave);
  }
}

module.exports = { identificar, buscarReservaPorId, buscarMarcacoes, consultarMesas, marcar, ocuparCadeiras };
