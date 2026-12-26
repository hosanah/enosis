// Troca de dados com o hotel no modo local (o n8n lê e grava no Oracle):
//   carga      Oracle -> Enosis: hóspedes, UHs, mesas e cadeiras
//   pendentes  Enosis -> Oracle: cadeiras marcadas ou canceladas aqui
//   confirmar  Oracle -> Enosis: como as cadeiras ficaram depois da gravação
const { EVENTOS } = require('../config/local');
const { erro } = require('./automarcacao-config');

const LOTE = 300;
const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());

// Uma cadeira é comparada pelo par reserva + ocupada. "Livre" segue a regra de CADEIRA_LIVRE.
const chave = (reserva, status) => `${Number(reserva) || 0}|${Number(status) === 1 ? 1 : 0}`;
const LIVRE = '0|0';

function inteiro(linha, coluna, i) {
  const n = Number(linha[coluna]);
  if (texto(linha[coluna]) === '' || !Number.isSafeInteger(n)) throw erro(400, `Linha ${i + 1}: ${coluna} inválido.`, 'DADOS_INVALIDOS');
  return n;
}
const inteiroOuNulo = (linha, coluna, i) => (texto(linha[coluna]) === '' ? null : inteiro(linha, coluna, i));

function data(linha, coluna, i) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(texto(linha[coluna]));
  if (!m) throw erro(400, `Linha ${i + 1}: ${coluna} deve vir como AAAA-MM-DD.`, 'DADOS_INVALIDOS');
  return `${m[1]} 00:00:00`;
}

// O nó Oracle do n8n devolve {success: true} quando a consulta não traz nada. Uma carga vazia é
// recusada: apagar todos os hóspedes por causa de uma consulta que falhou seria pior.
function lerLinhas(corpo, colunaId) {
  if (!Array.isArray(corpo?.linhas)) throw erro(400, 'Envie "linhas" com a lista de registros.', 'DADOS_INVALIDOS');
  const linhas = corpo.linhas
    .map((l) => Object.fromEntries(Object.entries(l || {}).map(([k, v]) => [k.toUpperCase(), v])))
    .filter((l) => colunaId in l);
  if (!linhas.length) throw erro(400, `Carga vazia: nenhuma linha com ${colunaId}. Nada foi alterado.`, 'CARGA_VAZIA');
  return linhas;
}

async function registrarCarga(query, tipo, linhas) {
  await query('INSERT OR REPLACE INTO CM.CARGAS (TIPO, RECEBIDA_EM, LINHAS) VALUES (?, ?, ?)', [tipo, new Date().toISOString(), linhas]);
}

// Uma linha por hóspede da reserva. Substitui a lista inteira, mas nunca apaga reserva com mesa marcada.
async function cargaHospedes(db, corpo) {
  const linhas = lerLinhas(corpo, 'IDRESERVASFRONT').map((l, i) => ({
    reserva: inteiro(l, 'IDRESERVASFRONT', i),
    numreserva: texto(l.NUMRESERVA),
    coduh: texto(l.CODUH),
    idhotel: inteiro(l, 'IDHOTEL', i),
    status: inteiro(l, 'STATUSRESERVA', i),
    checkin: data(l, 'CHECKIN', i),
    checkout: data(l, 'CHECKOUT', i),
    hospede: inteiro(l, 'IDHOSPEDE', i),
    nome: texto(l.NOME),
    sobrenome: texto(l.SOBRENOME),
    principal: texto(l.PRINCIPAL).toUpperCase() === 'S' ? 'S' : 'N',
    telefone: texto(l.TELEFONE)
  }));
  const reservas = new Set(linhas.map((l) => l.reserva));

  await db.transaction(async (query) => {
    const comMesa = Object.values(EVENTOS).map(({ item }) => `SELECT IDRESERVASFRONT FROM CM.${item} WHERE IDRESERVASFRONT IS NOT NULL`).join(' UNION ');
    await query(`DELETE FROM CM.MOVIMENTOHOSPEDES WHERE IDRESERVASFRONT NOT IN (${comMesa})`);
    await query(`DELETE FROM CM.RESERVASFRONT WHERE IDRESERVASFRONT NOT IN (${comMesa})`);
    for (const id of reservas) await query('DELETE FROM CM.MOVIMENTOHOSPEDES WHERE IDRESERVASFRONT = ?', [id]);
    for (const l of linhas) {
      await query('INSERT OR REPLACE INTO CM.RESERVASFRONT (IDRESERVASFRONT, NUMRESERVA, CODUH, STATUSRESERVA, DATACHEGPREVISTA, DATAPARTPREVISTA, IDHOTEL) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [l.reserva, l.numreserva, l.coduh, l.status, l.checkin, l.checkout, l.idhotel]);
      await query('INSERT OR REPLACE INTO CM.HOSPEDE (IDHOSPEDE, NOME, SOBRENOME) VALUES (?, ?, ?)', [l.hospede, l.nome, l.sobrenome]);
      await query('INSERT INTO CM.MOVIMENTOHOSPEDES (IDRESERVASFRONT, IDHOSPEDE, PRINCIPAL) VALUES (?, ?, ?)', [l.reserva, l.hospede, l.principal]);
      if (l.telefone) {
        // O telefone já chega montado; as consultas só acrescentam "+" quando há DDI
        const comMais = l.telefone.startsWith('+');
        await query('INSERT OR REPLACE INTO CM.VWENDERECO (IDPESSOA, IDENDERECO) VALUES (?, ?)', [l.hospede, l.hospede]);
        await query('INSERT OR REPLACE INTO CM.TELENDPESS (IDENDERECO, DDI, DDD, NUMERO) VALUES (?, ?, NULL, ?)',
          [l.hospede, comMais ? l.telefone : null, comMais ? null : l.telefone]);
      }
    }
    for (const [tabela, coluna] of [['HOSPEDE', 'IDHOSPEDE'], ['VWENDERECO', 'IDPESSOA'], ['TELENDPESS', 'IDENDERECO']]) {
      await query(`DELETE FROM CM.${tabela} WHERE ${coluna} NOT IN (SELECT IDHOSPEDE FROM CM.MOVIMENTOHOSPEDES)`);
    }
    await registrarCarga(query, 'hospedes', reservas.size);
  });
  return { reservas: reservas.size, hospedes: linhas.length };
}

async function cargaUhs(db, corpo) {
  const linhas = lerLinhas(corpo, 'CODUH').map((l, i) => [texto(l.CODUH), inteiro(l, 'IDHOTEL', i)]);
  await db.transaction(async (query) => {
    await query('DELETE FROM CM.UH');
    for (const l of linhas) await query("INSERT OR REPLACE INTO CM.UH (CODUH, IDHOTEL, UHPOOL) VALUES (?, ?, 'S')", l);
    await registrarCarga(query, 'uhs', linhas.length);
  });
  return { uhs: linhas.length };
}

async function gravarBase(query, item, id, o) {
  await query(`UPDATE CM.${item} SET ORA_RES = ?, ORA_STATUS = ?, ORA_DESC = ? WHERE IDMARCACAOITEM = ?`, [o.reserva, o.status, o.descricao, id]);
}

// A cadeira local passa a ser igual à do Oracle
async function adotar(query, item, id, o) {
  await query(`UPDATE CM.${item} SET IDRESERVASFRONT = ?, STATUS = ?, DESCRICAO = ?, CONFLITO = NULL WHERE IDMARCACAOITEM = ?`, [o.reserva, o.status, o.descricao, id]);
  if (o.updateAt) await query(`UPDATE CM.${item} SET UPDATE_AT = ? WHERE IDMARCACAOITEM = ?`, [o.updateAt, id]);
  await gravarBase(query, item, id, o);
}

// Marcação daqui x cadeira ocupada por outra reserva no Oracle: ninguém é sobrescrito, o atendente resolve
async function conferirComPendente(query, item, c, o) {
  const local = chave(c.IDRESERVASFRONT, c.STATUS);
  const oracle = chave(o.reserva, o.status);
  const anterior = chave(c.ORA_RES, c.ORA_STATUS);
  if (oracle === anterior || oracle === LIVRE || oracle === local) {
    // Com a mesma ocupação, a observação daqui continua pendente até o n8n gravar
    await gravarBase(query, item, c.IDMARCACAOITEM, o);
    await query(`UPDATE CM.${item} SET CONFLITO = NULL WHERE IDMARCACAOITEM = ?`, [c.IDMARCACAOITEM]);
    return 'pendente';
  }
  if (local === LIVRE) {
    await adotar(query, item, c.IDMARCACAOITEM, o);
    return 'adotada';
  }
  await query(`UPDATE CM.${item} SET CONFLITO = ? WHERE IDMARCACAOITEM = ?`, [Number(o.reserva) || 0, c.IDMARCACAOITEM]);
  return 'conflito';
}

const estaPendente = (c) => {
  const local = chave(c.IDRESERVASFRONT, c.STATUS);
  return local !== chave(c.ORA_RES, c.ORA_STATUS) || (local !== LIVRE && texto(c.DESCRICAO) !== texto(c.ORA_DESC));
};

const eventoValido = (l, i) => {
  const evento = texto(l.EVENTO).toLowerCase();
  if (!Object.hasOwn(EVENTOS, evento)) throw erro(400, `Linha ${i + 1}: EVENTO deve ser natal ou anonovo.`, 'DADOS_INVALIDOS');
  return evento;
};

// Uma linha por cadeira, com os dados da mesa. "inicio" vem de GET /integracao/inicio, pedido antes da
// consulta ao Oracle: cadeira mexida aqui depois disso não pode ser trocada por uma leitura mais velha.
async function cargaMesas(db, corpo) {
  const inicio = Number(corpo?.inicio);
  if (!Number.isSafeInteger(inicio) || inicio <= 0 || inicio > Date.now()) {
    throw erro(400, 'Envie "inicio" com o valor recebido de /integracao/inicio.', 'DADOS_INVALIDOS');
  }
  const linhas = lerLinhas(corpo, 'IDMARCACAOMESA').map((l, i) => ({
    evento: eventoValido(l, i),
    mesa: inteiro(l, 'IDMARCACAOMESA', i),
    nummesa: l.NUMMESA ?? null,
    ordem: l.ORDEM ?? null,
    quantidade: inteiroOuNulo(l, 'QUANTIDADE', i),
    id: inteiroOuNulo(l, 'IDMARCACAOITEM', i),
    reserva: inteiroOuNulo(l, 'IDRESERVASFRONT', i),
    status: inteiroOuNulo(l, 'STATUS', i),
    descricao: texto(l.DESCRICAO) || null,
    updateAt: /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(texto(l.UPDATE_AT)) ? l.UPDATE_AT : null
  }));
  const resumo = { mesas: 0, cadeiras: 0, atualizadas: 0, conflitos: 0 };

  await db.transaction(async (query) => {
    const vistas = new Set();
    for (const l of linhas) {
      const { mesa, item } = EVENTOS[l.evento];
      if (!vistas.has(`${l.evento}:${l.mesa}`)) {
        vistas.add(`${l.evento}:${l.mesa}`);
        await query(`INSERT OR REPLACE INTO CM.${mesa} (IDMARCACAOMESA, NUMMESA, ORDEM, QUANTIDADE) VALUES (?, ?, ?, ?)`, [l.mesa, l.nummesa, l.ordem, l.quantidade]);
      }
      if (l.id === null) continue;
      resumo.cadeiras++;
      const { rows: [c] } = await query(`SELECT * FROM CM.${item} WHERE IDMARCACAOITEM = ?`, [l.id]);
      if (!c) {
        await query(`INSERT INTO CM.${item} (IDMARCACAOITEM, IDMARCACAOMESA, IDRESERVASFRONT, STATUS, DESCRICAO, UPDATE_AT, ORA_RES, ORA_STATUS, ORA_DESC)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [l.id, l.mesa, l.reserva, l.status, l.descricao, l.updateAt, l.reserva, l.status, l.descricao]);
        resumo.atualizadas++;
        continue;
      }
      if (c.IDMARCACAOMESA !== l.mesa) await query(`UPDATE CM.${item} SET IDMARCACAOMESA = ? WHERE IDMARCACAOITEM = ?`, [l.mesa, l.id]);
      if (c.ENV_EM !== null || c.TOCADA_EM >= inicio) continue;
      if (estaPendente(c) || c.CONFLITO !== null) {
        if (await conferirComPendente(query, item, c, l) === 'conflito') resumo.conflitos++;
      } else if (chave(c.IDRESERVASFRONT, c.STATUS) !== chave(l.reserva, l.status) || texto(c.DESCRICAO) !== texto(l.descricao)) {
        await adotar(query, item, l.id, l);
        resumo.atualizadas++;
      }
    }
    resumo.mesas = vistas.size;
    await registrarCarga(query, 'mesas', resumo.cadeiras);
  });
  return resumo;
}

// Entrega o que falta gravar no Oracle. Uma cadeira entregue é repetida igual até ser confirmada,
// mesmo que mude aqui nesse meio tempo: assim uma confirmação perdida não vira conflito.
async function pendentes(db) {
  const cadeiras = [];
  await db.transaction(async (query) => {
    for (const [evento, { mesa, item }] of Object.entries(EVENTOS)) {
      const { rows } = await query(`SELECT I.*, M.NUMMESA FROM CM.${item} I JOIN CM.${mesa} M ON M.IDMARCACAOMESA = I.IDMARCACAOMESA
        WHERE I.CONFLITO IS NULL ORDER BY I.TOCADA_EM, I.IDMARCACAOITEM`);
      for (const c of rows) {
        if (cadeiras.length >= LOTE) break;
        if (c.ENV_EM === null) {
          if (!estaPendente(c)) continue;
          Object.assign(c, { ENV_RES: c.IDRESERVASFRONT, ENV_STATUS: c.STATUS, ENV_DESC: c.DESCRICAO });
          await query(`UPDATE CM.${item} SET ENV_EM = ?, ENV_RES = ?, ENV_STATUS = ?, ENV_DESC = ? WHERE IDMARCACAOITEM = ?`,
            [Date.now(), c.ENV_RES, c.ENV_STATUS, c.ENV_DESC, c.IDMARCACAOITEM]);
        }
        cadeiras.push({
          evento,
          idmarcacaoitem: c.IDMARCACAOITEM,
          nummesa: c.NUMMESA,
          idreservasfront: Number(c.ENV_RES) || 0, // 0 = liberar a cadeira
          status: Number(c.ENV_STATUS) === 1 ? 1 : 0,
          descricao: c.ENV_DESC ?? '',
          anterior: Number(c.ORA_RES) || 0
        });
      }
    }
  });
  return { cadeiras };
}

// Recebe as cadeiras relidas do Oracle depois da gravação: vale o que está lá, não o que o n8n acha que gravou
async function confirmar(db, corpo) {
  const linhas = lerLinhas(corpo, 'IDMARCACAOITEM').map((l, i) => ({
    evento: eventoValido(l, i),
    id: inteiro(l, 'IDMARCACAOITEM', i),
    reserva: inteiroOuNulo(l, 'IDRESERVASFRONT', i),
    status: inteiroOuNulo(l, 'STATUS', i),
    descricao: texto(l.DESCRICAO) || null
  }));
  const resumo = { gravadas: 0, naoGravadas: 0, conflitos: 0 };
  await db.transaction(async (query) => {
    for (const l of linhas) {
      const { item } = EVENTOS[l.evento];
      const { rows: [c] } = await query(`SELECT * FROM CM.${item} WHERE IDMARCACAOITEM = ?`, [l.id]);
      if (!c || c.ENV_EM === null) continue;
      const oracle = chave(l.reserva, l.status);
      const encerrar = () => query(`UPDATE CM.${item} SET ENV_EM = NULL, TOCADA_EM = ? WHERE IDMARCACAOITEM = ?`, [Date.now(), l.id]);
      if (oracle === chave(c.ENV_RES, c.ENV_STATUS)) {
        await gravarBase(query, item, l.id, { reserva: c.ENV_RES, status: c.ENV_STATUS, descricao: c.ENV_DESC });
        await encerrar();
        resumo.gravadas++;
      } else if (oracle === LIVRE || oracle === chave(c.ORA_RES, c.ORA_STATUS)) {
        await gravarBase(query, item, l.id, l);
        resumo.naoGravadas++;
      } else {
        if (await conferirComPendente(query, item, c, l) === 'conflito') resumo.conflitos++;
        await encerrar();
      }
    }
  });
  return resumo;
}

async function situacaoIntegracao(db) {
  const { rows: cargas } = await db.query('SELECT TIPO, RECEBIDA_EM, LINHAS FROM CM.CARGAS');
  const conflitos = [];
  let aguardando = 0;
  for (const [evento, { mesa, item }] of Object.entries(EVENTOS)) {
    const { rows } = await db.query(`SELECT I.*, M.NUMMESA, R.CODUH, R.NUMRESERVA FROM CM.${item} I
      JOIN CM.${mesa} M ON M.IDMARCACAOMESA = I.IDMARCACAOMESA
      LEFT JOIN CM.RESERVASFRONT R ON R.IDRESERVASFRONT = I.IDRESERVASFRONT`);
    const porMesa = new Map();
    for (const c of rows) {
      if (c.CONFLITO !== null) {
        if (chave(c.IDRESERVASFRONT, c.STATUS) === LIVRE) continue;
        const k = `${c.IDMARCACAOMESA}:${c.IDRESERVASFRONT}`;
        const atual = porMesa.get(k) || { evento, nummesa: c.NUMMESA, coduh: c.CODUH, numreserva: c.NUMRESERVA, cadeiras: 0 };
        atual.cadeiras++;
        porMesa.set(k, atual);
      } else if (c.ENV_EM !== null || estaPendente(c)) aguardando++;
    }
    conflitos.push(...porMesa.values());
  }
  return {
    cargas: Object.fromEntries(cargas.map((c) => [c.TIPO, { recebidaEm: c.RECEBIDA_EM, linhas: c.LINHAS }])),
    aguardando,
    conflitos
  };
}

module.exports = { cargaHospedes, cargaUhs, cargaMesas, pendentes, confirmar, situacaoIntegracao };
