// Modo local (MODO_LOCAL=1): as tabelas CM.* ficam num arquivo SQLite do próprio Enosis,
// alimentado pelo n8n (routes/integracao.js), e nenhuma consulta vai ao Oracle do hotel.
// Expõe a mesma interface de getOracle(), então as rotas não mudam.
const fs = require('fs');
const path = require('path');

const EVENTOS = {
  natal: { mesa: 'ENOMARCACAOMESA', item: 'ENOMARCACAOITEM' },
  anonovo: { mesa: 'ENOMARCACAOMESAANO', item: 'ENOMARCACAOITEMANO' }
};

let db = null;
let fila = Promise.resolve();

function caminhoBanco() {
  if (process.env.LOCAL_DB_PATH) return process.env.LOCAL_DB_PATH;
  const auth = process.env.AUTH_DB_PATH || path.join(__dirname, '..', 'database', 'auth.db');
  return path.join(path.dirname(auth), 'local.db');
}

const p2 = (n) => String(n).padStart(2, '0');
// DATE do Oracle não tem fuso: guarda o horário local como texto, que também ordena certo
function dataTexto(d) {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

function toDate(texto, formato) {
  if (texto === null || texto === undefined) return null;
  const t = String(texto);
  let m;
  if (formato === 'YYYY-MM-DD' && (m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) return `${m[1]}-${m[2]}-${m[3]} 00:00:00`;
  if (formato === 'DD/MM/YYYY' && (m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t))) return `${m[3]}-${m[2]}-${m[1]} 00:00:00`;
  throw new Error(`TO_DATE não suportado no modo local: ${t} (${formato})`);
}

function criarTabelas() {
  // Sem tipo em NUMMESA: a ordenação segue o tipo que veio do Oracle (número ou texto)
  db.exec(`
    CREATE TABLE IF NOT EXISTS CM.RESERVASFRONT (
      IDRESERVASFRONT INTEGER PRIMARY KEY, NUMRESERVA TEXT, CODUH TEXT, STATUSRESERVA INTEGER,
      DATACHEGPREVISTA TEXT, DATAPARTPREVISTA TEXT, IDHOTEL INTEGER);
    CREATE TABLE IF NOT EXISTS CM.HOSPEDE (IDHOSPEDE INTEGER PRIMARY KEY, NOME TEXT, SOBRENOME TEXT);
    CREATE TABLE IF NOT EXISTS CM.MOVIMENTOHOSPEDES (IDRESERVASFRONT INTEGER, IDHOSPEDE INTEGER, PRINCIPAL TEXT);
    CREATE INDEX IF NOT EXISTS CM.IX_MOV_RESERVA ON MOVIMENTOHOSPEDES (IDRESERVASFRONT);
    CREATE TABLE IF NOT EXISTS CM.VWENDERECO (IDPESSOA INTEGER PRIMARY KEY, IDENDERECO INTEGER);
    CREATE TABLE IF NOT EXISTS CM.TELENDPESS (IDENDERECO INTEGER PRIMARY KEY, DDI TEXT, DDD TEXT, NUMERO TEXT);
    CREATE TABLE IF NOT EXISTS CM.UH (CODUH TEXT, IDHOTEL INTEGER, UHPOOL TEXT, PRIMARY KEY (IDHOTEL, CODUH));
    CREATE TABLE IF NOT EXISTS CM.CARGAS (TIPO TEXT PRIMARY KEY, RECEBIDA_EM TEXT, LINHAS INTEGER);
    CREATE TEMP TABLE DUAL (DUMMY TEXT);
    INSERT INTO DUAL VALUES ('X');
  `);
  for (const { mesa, item } of Object.values(EVENTOS)) {
    // ORA_*: último estado conhecido da cadeira no Oracle. ENV_*: estado entregue ao n8n e ainda
    // não confirmado. CONFLITO: reserva que ocupou a mesma cadeira direto no Oracle.
    db.exec(`
      CREATE TABLE IF NOT EXISTS CM.${mesa} (IDMARCACAOMESA INTEGER PRIMARY KEY, NUMMESA, ORDEM, QUANTIDADE INTEGER);
      CREATE TABLE IF NOT EXISTS CM.${item} (
        IDMARCACAOITEM INTEGER PRIMARY KEY, IDMARCACAOMESA INTEGER, IDRESERVASFRONT INTEGER, STATUS INTEGER,
        DESCRICAO TEXT, UPDATE_AT TEXT,
        ORA_RES INTEGER, ORA_STATUS INTEGER, ORA_DESC TEXT,
        ENV_EM INTEGER, ENV_RES INTEGER, ENV_STATUS INTEGER, ENV_DESC TEXT,
        CONFLITO INTEGER, TOCADA_EM INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS CM.IX_${item}_MESA ON ${item} (IDMARCACAOMESA);
      CREATE INDEX IF NOT EXISTS CM.IX_${item}_RESERVA ON ${item} (IDRESERVASFRONT);
      CREATE TRIGGER IF NOT EXISTS CM.TG_${item} AFTER UPDATE OF IDRESERVASFRONT, STATUS, DESCRICAO ON ${item}
      BEGIN
        UPDATE ${item} SET UPDATE_AT = datetime('now', 'localtime'),
               TOCADA_EM = CAST(unixepoch('subsec') * 1000 AS INTEGER)
         WHERE IDMARCACAOITEM = NEW.IDMARCACAOITEM;
      END;
    `);
  }
}

function abrirLocal() {
  if (db) return;
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (e) {
    throw new Error('MODO_LOCAL=1 precisa do Node 22.13 ou mais novo.');
  }
  const arquivo = caminhoBanco();
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  db = new DatabaseSync(':memory:');
  try {
    db.prepare('ATTACH DATABASE ? AS CM').run(arquivo);
    db.exec('PRAGMA CM.journal_mode = WAL; PRAGMA CM.synchronous = FULL');
    const pura = { deterministic: true };
    db.function('NVL', pura, (a, b) => a ?? b);
    db.function('TO_CHAR', pura, (a) => (a === null ? null : String(a)));
    db.function('TO_DATE', pura, toDate);
    db.function('TRUNC', pura, (d) => (d === null ? null : `${String(d).slice(0, 10)} 00:00:00`));
    // O UPPER nativo do SQLite só trata letras sem acento
    db.function('UPPER', pura, (a) => (a === null ? null : String(a).toUpperCase()));
    criarTabelas();
  } catch (e) {
    fecharLocal();
    throw e;
  }
}

function fecharLocal() {
  if (db) db.close();
  db = null;
}

function converterSql(sql) {
  let n = 0;
  return sql
    .replace(/\?/g, () => `?${++n}`)
    .replace(/OFFSET (\?\d+) ROWS FETCH NEXT (\?\d+) ROWS ONLY/gi, 'LIMIT $2 OFFSET $1')
    .replace(/EXTRACT\(YEAR FROM ([\w.]+)\)/gi, 'SUBSTR($1, 1, 4)')
    .replace(/\sFOR UPDATE(\s+WAIT\s+\d+)?/gi, '');
}

function converterParametro(v) {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return dataTexto(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

const COLUNA_DATA = /^(DATA|DIA$|TARGET_DIA$|UPDATE_AT$)/i;
function converterLinha(linha) {
  for (const [coluna, valor] of Object.entries(linha)) {
    if (typeof valor === 'string' && COLUNA_DATA.test(coluna) && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(valor)) {
      linha[coluna] = new Date(valor.replace(' ', 'T'));
    }
  }
  return linha;
}

function executar(sql, params = []) {
  try {
    const comando = db.prepare(converterSql(sql));
    const valores = (params || []).map(converterParametro);
    if (/^(\s|--[^\n]*\n)*(SELECT|WITH)\b/i.test(sql)) {
      const rows = comando.all(...valores).map(converterLinha);
      return { rows, rowCount: 0 };
    }
    return { rows: [], rowCount: Number(comando.run(...valores).changes) };
  } catch (e) {
    // Os relatórios testam variações de coluna pelo código do Oracle
    if (/no such column/i.test(e.message)) e.message = `ORA-00904: ${e.message}`;
    throw e;
  }
}

// Há uma conexão só: tudo passa em fila, senão uma consulta de fora entraria na transação aberta
function naFila(fn) {
  const vez = fila.then(fn);
  fila = vez.catch(() => {});
  return vez;
}

const local = {
  query: (sql, params) => naFila(() => executar(sql, params)),
  transaction: (fn) => naFila(async () => {
    db.exec('BEGIN');
    try {
      const resultado = await fn(async (sql, params) => executar(sql, params));
      db.exec('COMMIT');
      return resultado;
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw e;
    }
  }),
  asyncAll: (sql, params) => local.query(sql, params).then((r) => r.rows),
  all(sql, params, callback) {
    local.query(sql, params).then((r) => callback(null, r.rows), callback);
  },
  get(sql, params, callback) {
    local.query(sql, params).then((r) => callback(null, r.rows[0]), callback);
  },
  run(sql, params, callback = () => {}) {
    local.query(sql, params).then((r) => callback.call({ lastID: null, changes: r.rowCount }, null), callback);
  }
};

module.exports = {
  EVENTOS,
  modoLocal: () => process.env.MODO_LOCAL === '1',
  localPronto: () => !!db,
  abrirLocal,
  fecharLocal,
  getLocal() {
    if (!db) throw new Error('Banco local não inicializado');
    return local;
  }
};
