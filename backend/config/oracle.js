const oracledb = require('oracledb');
const { modoLocal, localPronto, abrirLocal, fecharLocal, getLocal } = require('./local');

let pool = null;

function getOracleConfig() {
  const host = process.env.ORACLE_HOST;
  const port = process.env.ORACLE_PORT || '1521';
  const service = process.env.ORACLE_SERVICE_NAME || process.env.ORACLE_SERVICE || process.env.ORACLE_SVC || process.env.ORACLE_SID;
  let connectString = process.env.ORACLE_CONNECTION_STRING;
  if (!connectString && host && (service || process.env.ORACLE_SID)) {
    connectString = `${host}:${port}/${service || process.env.ORACLE_SID}`;
  }
  return {
    user: process.env.ORACLE_USER || 'appuser',
    password: process.env.ORACLE_PASSWORD || 'apppassword',
    connectString: connectString || 'localhost:1521/FREEPDB1',
  };
}

function toOracleBinds(params) {
  if (!params) return {};
  const binds = {};
  params.forEach((val, i) => {
    const key = `b${i + 1}`;
    let v = val;
    if (typeof v === 'boolean') v = v ? 1 : 0;
    binds[key] = v;
  });
  return binds;
}

function convertSql(sql, params) {
  // Replace common Postgres/SQLite patterns with Oracle equivalents
  let outSql = sql;

  // Normalize boolean TRUE/FALSE to 1/0 comparisons
  outSql = outSql.replace(/=\s*TRUE/gi, '= 1').replace(/=\s*FALSE/gi, '= 0');

  // Handle LIMIT ? OFFSET ? -> OFFSET :bX ROWS FETCH NEXT :bY ROWS ONLY
  // Note: source order is LIMIT, OFFSET; Oracle expects OFFSET, FETCH NEXT
  const limitOffsetPattern = /\sLIMIT\s*\?\s*OFFSET\s*\?/i;
  let reorderedParams = params ? [...params] : [];
  if (limitOffsetPattern.test(outSql)) {
    // swap param order
    if (reorderedParams.length >= 2) {
      const [limit, offset] = reorderedParams;
      reorderedParams[0] = offset;
      reorderedParams[1] = limit;
    }
    outSql = outSql.replace(limitOffsetPattern, ' OFFSET :b1 ROWS FETCH NEXT :b2 ROWS ONLY');
  }

  // Replace positional ? with :bN
  let idx = 1;
  outSql = outSql.replace(/\?/g, () => `:b${idx++}`);

  return { sql: outSql, params: reorderedParams };
}

function envInt(name, def) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) ? v : def;
}

// Erros que indicam que a conexão (ou o socket) morreu e não deve voltar ao pool
const DEAD_CONNECTION_CODES = [
  'ORA-00028', 'ORA-01012', 'ORA-01033', 'ORA-01034', 'ORA-01089', 'ORA-02396',
  'ORA-03113', 'ORA-03114', 'ORA-03135', 'ORA-03156', 'ORA-12153', 'ORA-12170',
  'ORA-12514', 'ORA-12537', 'ORA-12541', 'ORA-12547', 'ORA-12571', 'ORA-25408',
  'DPI-1010', 'DPI-1067', 'DPI-1080',
  // NJS-040 (queueTimeout) NÃO entra aqui: é pool ocupado, não conexão morta.
  // Tratar como morta fazia o pool ser recriado (close(0)) justamente na hora de pico.
  'NJS-003', 'NJS-123', 'NJS-500', 'NJS-501', 'NJS-503', 'NJS-510', 'NJS-511', 'NJS-521',
];

function isDeadConnectionError(err) {
  if (!err) return false;
  const msg = `${err.code || ''} ${err.message || ''}`;
  return DEAD_CONNECTION_CODES.some(code => msg.includes(code)) ||
    /ECONNRESET|ETIMEDOUT|EPIPE|ECONNREFUSED|socket hang up/i.test(msg);
}

function isReadOnlySql(sql) {
  return /^\s*(SELECT|WITH)\b/i.test(sql || '');
}

let initPromise = null;
let retryTimer = null;
let consecutiveFailures = 0;

function scheduleReconnect(delayMs) {
  if (retryTimer) return;
  const delay = delayMs ?? envInt('ORACLE_RECONNECT_INTERVAL_MS', 15000);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    initOracle().catch(() => {});
  }, delay);
  if (retryTimer.unref) retryTimer.unref();
}

// ORACLE_CONEXAO_DIRETA=1: sem pool. Cada consulta abre uma conexão nova e fecha ao
// terminar. Evita reaproveitar conexões ociosas que a rede derrubou (no modo thick o
// pool do Oracle Client trava nelas). Custa abrir uma conexão por consulta.
function createDirectPool(cfg) {
  const max = envInt('ORACLE_POOL_MAX', 10);
  const timeoutMs = envInt('ORACLE_CONNECT_WAIT_MS', 20000);
  let abertas = 0;
  const fila = [];
  const liberar = () => {
    abertas -= 1;
    const prox = fila.shift();
    if (prox) prox();
  };
  return {
    direta: true,
    poolMax: max,
    get connectionsOpen() { return abertas; },
    get connectionsInUse() { return abertas; },
    async getConnection() {
      if (abertas >= max) await new Promise((r) => fila.push(r));
      abertas += 1;
      let timer;
      try {
        const conn = await Promise.race([
          oracledb.getConnection(cfg),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`Conexão Oracle não abriu em ${timeoutMs} ms`)), timeoutMs); }),
        ]);
        let fechada = false;
        const fecharOriginal = conn.close.bind(conn);
        conn.close = async () => {
          if (fechada) return;
          fechada = true;
          try { await fecharOriginal(); } finally { liberar(); }
        };
        return conn;
      } catch (err) {
        liberar();
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
    async close() {},
  };
}

async function createPoolAndTest() {
  const cfg = getOracleConfig();
  if (process.env.ORACLE_CONEXAO_DIRETA === '1') {
    const direto = createDirectPool(cfg);
    const conn = await direto.getConnection();
    try { await conn.execute('SELECT 1 FROM dual'); } finally { await conn.close(); }
    return direto;
  }
  // ORACLE_POOL_SIMPLES=1 volta à configuração de antes de hoje: só os dados de
  // conexão e os padrões do node-oracledb (sem keepalive, ping curto e timeouts de conexão).
  const simples = process.env.ORACLE_POOL_SIMPLES === '1';
  const newPool = simples ? await oracledb.createPool({
    ...cfg,
    poolMax: envInt('ORACLE_POOL_MAX', 10),
    poolPingInterval: oracledb.thin ? 60 : -1,
  }) : await oracledb.createPool({
    ...cfg,
    poolMin: envInt('ORACLE_POOL_MIN', 1),
    poolMax: envInt('ORACLE_POOL_MAX', 10),
    poolIncrement: 1,
    // Fecha conexões ociosas antes que firewall/servidor as derrube em silêncio
    poolTimeout: envInt('ORACLE_POOL_TIMEOUT', 60),
    // Testa a conexão ao tirá-la do pool se ficou ociosa por mais de N segundos
    // Em modo thick o ping interno do pool (OCI) não respeita tempo limite: numa
    // conexão morta pela rede ele trava até estourar o queueTimeout (NJS-040).
    // Por isso, no thick o ping do pool fica desligado e a validação é feita em
    // acquire() com conn.ping() limitado por callTimeout.
    poolPingInterval: oracledb.thin ? envInt('ORACLE_POOL_PING_INTERVAL', 30) : -1,
    poolPingTimeout: envInt('ORACLE_POOL_PING_TIMEOUT_MS', 5000),
    // Não deixar requisições presas para sempre esperando conexão livre
    queueTimeout: envInt('ORACLE_QUEUE_TIMEOUT_MS', 30000),
    // Keepalive de rede (minutos): evita que firewall corte conexões ociosas
    expireTime: envInt('ORACLE_EXPIRE_TIME_MIN', 2),
    connectTimeout: envInt('ORACLE_CONNECT_TIMEOUT', 20),
    transportConnectTimeout: envInt('ORACLE_TRANSPORT_CONNECT_TIMEOUT', 10),
    retryCount: envInt('ORACLE_RETRY_COUNT', 2),
    retryDelay: envInt('ORACLE_RETRY_DELAY', 2),
  });
  try {
    const conn = await newPool.getConnection();
    try {
      await conn.execute('SELECT 1 FROM dual');
    } finally {
      await conn.close();
    }
  } catch (err) {
    try { await newPool.close(0); } catch (_) { /* ignore */ }
    throw err;
  }
  return newPool;
}

async function initOracle() {
  if (modoLocal()) {
    abrirLocal();
    console.log('ℹ MODO_LOCAL=1: marcações no banco do próprio Enosis, sem consultar o Oracle');
    return;
  }
  if (pool) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
      if (process.env.ORACLE_CLIENT_LIB_DIR) {
        try {
          oracledb.initOracleClient({ libDir: process.env.ORACLE_CLIENT_LIB_DIR });
        } catch (e) {
          // Segue em modo thin, que pode ser recusado pelo banco (NJS-116)
          console.warn('⚠ Oracle Instant Client não carregou:', e.message);
        }
      }
      pool = await createPoolAndTest();
      consecutiveFailures = 0;
      const threads = Number(process.env.UV_THREADPOOL_SIZE) || 4;
      if (!oracledb.thin && threads < pool.poolMax) {
        console.warn(`⚠ UV_THREADPOOL_SIZE (${threads}) menor que poolMax (${pool.poolMax}) em modo thick: só ${threads} consultas rodam ao mesmo tempo. Inicie com "npm run dev" (nodemon.json) ou defina UV_THREADPOOL_SIZE=16 antes de iniciar o Node.`);
      }
      if (process.env.ORACLE_POOL_SIMPLES === '1') console.log('ℹ Pool Oracle em modo simples (ORACLE_POOL_SIMPLES=1)');
      if (pool.direta) console.log('ℹ Oracle SEM pool: uma conexão nova por consulta (ORACLE_CONEXAO_DIRETA=1)');
      console.log(`✓ Oracle conectado (modo ${oracledb.thin ? 'thin' : 'thick'}, poolMax ${pool.poolMax}, UV_THREADPOOL_SIZE ${process.env.UV_THREADPOOL_SIZE || 4})`);
    } catch (err) {
      console.error('✗ Erro ao conectar Oracle:', err.message, '- nova tentativa em breve');
      pool = null;
      // Não interromper a aplicação; tentar reconectar em segundo plano
      scheduleReconnect();
    } finally {
      initPromise = null;
    }
  })();
  return initPromise;
}

// Recria o pool quando conexões morrem em sequência (ex.: banco reiniciou, rede caiu)
async function resetPool(reason) {
  const old = pool;
  if (!old) return;
  pool = null;
  console.warn('⚠ Recriando pool Oracle:', reason);
  try { await old.close(0); } catch (_) { /* ignore */ }
  await initOracle();
}

function noteFailure(err) {
  if (!isDeadConnectionError(err)) return;
  consecutiveFailures += 1;
  if (consecutiveFailures >= envInt('ORACLE_RESET_AFTER_FAILURES', 3)) {
    consecutiveFailures = 0;
    resetPool(err.message).catch(() => {});
  }
}

// Pega conexão do pool e confirma que ela responde, com tempo limite curto.
// Conexão que não responde (morta por firewall/rede) é descartada e troca-se por outra.
async function getValidConnection() {
  const tentativas = envInt('ORACLE_VALIDATE_ATTEMPTS', 3);
  const limite = envInt('ORACLE_VALIDATE_TIMEOUT_MS', 3000);
  let ultimoErro;
  for (let i = 0; i < tentativas; i++) {
    const conn = await pool.getConnection();
    // Conexão direta é sempre nova: não precisa testar
    if (pool.direta || limite <= 0 || typeof conn.ping !== 'function') return conn;
    try {
      conn.callTimeout = limite;
      await conn.ping();
      return conn;
    } catch (err) {
      ultimoErro = err;
      console.warn(`⚠ Conexão Oracle não respondeu ao ping (${err.code || err.message}); descartando e pegando outra`);
      try { await conn.close({ drop: true }); } catch (_) { /* já inutilizada */ }
    }
  }
  throw ultimoErro;
}

async function acquire(opts = {}) {
  if (!pool) {
    await initOracle();
    if (!pool) throw new Error('Oracle não inicializado');
  }
  const abertasAntes = pool.connectionsOpen;
  const inicio = Date.now();
  let conn;
  let ok = false;
  try {
    conn = await getValidConnection();
    ok = true;
  } finally {
    const ms = Date.now() - inicio;
    if (ms >= envInt('ORACLE_SLOW_ACQUIRE_MS', 2000)) {
      const abertasDepois = pool ? pool.connectionsOpen : 0;
      console.warn(`⚠ Pegar conexão Oracle levou ${ms} ms (${ok ? 'conseguiu' : 'falhou'}; abertas antes ${abertasAntes}, depois ${abertasDepois}; emUso ${pool ? pool.connectionsInUse : 0})`);
    }
  }
  const callTimeout = opts.callTimeout ?? envInt('ORACLE_CALL_TIMEOUT_MS', 120000);
  if (callTimeout > 0) conn.callTimeout = callTimeout;
  return conn;
}

async function release(conn, err) {
  if (!conn) return;
  try {
    // Conexão quebrada é descartada em vez de voltar ao pool
    // close(undefined) é recusado pelo node-oracledb (NJS-005) e a conexão nunca voltava ao pool
    if (isDeadConnectionError(err)) await conn.close({ drop: true });
    else await conn.close();
  } catch (closeErr) {
    // Ignorar: a conexão já estava inutilizada
  }
}

// Executa SQL com conexão do pool; SELECTs são repetidos uma vez se a conexão caiu
function poolStats() {
  if (modoLocal()) return { pronto: localPronto(), modo: 'local' };
  if (!pool) return { pronto: false };
  return {
    pronto: true,
    modo: oracledb.thin ? 'thin' : 'thick',
    poolMax: pool.poolMax,
    abertas: pool.connectionsOpen,
    emUso: pool.connectionsInUse,
    consultasEmAndamento: [...emAndamento.values()].map((c) => ({
      sql: c.sql,
      segundos: Math.round((Date.now() - c.inicio) / 1000)
    }))
  };
}

// Consultas em execução, para saber quem está segurando as conexões quando o pool enche
const emAndamento = new Map();
let seqConsulta = 0;
const SLOW_MS = envInt('ORACLE_SLOW_QUERY_MS', 5000);

function resumoSql(sql) {
  return String(sql || '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

async function withConnection(sql, fn, opts = {}) {
  const attempts = isReadOnlySql(sql) ? 2 : 1;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    let conn = null;
    let err = null;
    try {
      try {
        conn = await acquire(opts);
      } catch (e) {
        if (String(e && e.message).includes('NJS-040')) {
          console.error('⚠ Pool Oracle cheio (NJS-040). Situação:', JSON.stringify(poolStats()));
        }
        throw e;
      }
      const id = ++seqConsulta;
      const inicio = Date.now();
      emAndamento.set(id, { sql: resumoSql(sql), inicio });
      let result;
      try {
        result = await fn(conn);
      } finally {
        emAndamento.delete(id);
        const ms = Date.now() - inicio;
        if (ms >= SLOW_MS) console.warn(`⚠ Consulta Oracle lenta (${ms} ms): ${resumoSql(sql)}`);
      }
      consecutiveFailures = 0;
      return result;
    } catch (e) {
      err = e;
      lastErr = e;
      noteFailure(e);
      if (!isDeadConnectionError(e)) throw e;
    } finally {
      await release(conn, err);
    }
  }
  throw lastErr;
}

function getOracle() {
  if (modoLocal()) return getLocal();
  if (!pool) throw new Error('Oracle não inicializado');

  return {
    // opts.callTimeout (ms): limite próprio para consultas que não podem segurar conexão por muito tempo
    async query(sql, params = [], opts = {}) {
      const { sql: q, params: p } = convertSql(sql, params);
      const binds = toOracleBinds(p);
      return withConnection(q, async (conn) => {
        const res = await conn.execute(q, binds, { autoCommit: true });
        return { rows: res.rows || [], rowCount: res.rowsAffected || 0 };
      }, opts);
    },
    // Executa várias instruções na mesma conexão: grava tudo ou nada.
    // fn recebe uma função query(sql, params); se fn lançar erro, desfaz com rollback.
    async transaction(fn, opts = {}) {
      return withConnection('TRANSACTION', async (conn) => {
        const query = async (sql, params = []) => {
          const { sql: q, params: p } = convertSql(sql, params);
          const res = await conn.execute(q, toOracleBinds(p), { autoCommit: false });
          return { rows: res.rows || [], rowCount: res.rowsAffected || 0 };
        };
        try {
          const resultado = await fn(query);
          await conn.commit();
          return resultado;
        } catch (err) {
          try { await conn.rollback(); } catch (_) { /* fechar a conexão também desfaz */ }
          throw err;
        }
      }, opts);
    },
    get(sql, params = [], callback) {
      this.all(sql, params, (err, rows) => {
        if (err) return callback(err);
        callback(null, rows[0]);
      });
    },
    asyncAll(sql, params = []) {
      return this.query(sql, params).then(r => r.rows);
    },
    all(sql, params = [], callback) {
      this.query(sql, params).then(
        r => callback(null, r.rows),
        e => callback(e)
      );
    },
    run(sql, params = [], callback) {
      let outBindName = null;
      let q = sql;
      const bindsArray = Array.isArray(params) ? [...params] : [];
      // Detect pattern RETURNING id
      if (/RETURNING\s+id/i.test(q)) {
        outBindName = 'out_id';
        q = q.replace(/RETURNING\s+id/i, 'RETURNING id INTO :out_id');
      }
      const { sql: conv, params: p } = convertSql(q, bindsArray);
      const binds = toOracleBinds(p);
      if (outBindName) {
        binds[outBindName] = { dir: oracledb.BIND_OUT, type: oracledb.NUMBER };
      }
      withConnection(conv, conn => conn.execute(conv, binds, { autoCommit: true })).then(
        (res) => {
          const ctx = { lastID: null, changes: res.rowsAffected || 0 };
          if (outBindName && res.outBinds && res.outBinds[outBindName] !== undefined) {
            const val = Array.isArray(res.outBinds[outBindName]) ? res.outBinds[outBindName][0] : res.outBinds[outBindName];
            ctx.lastID = val;
          }
          if (callback) callback.call(ctx, null);
        },
        (e) => { if (callback) callback(e); }
      );
    }
  };
}

async function closeOracle() {
  if (modoLocal()) return fecharLocal();
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  const old = pool;
  pool = null;
  if (old) {
    try { await old.close(10); } catch (_) { /* ignore */ }
  }
}

module.exports = {
  initOracle,
  getOracle,
  closeOracle,
  isOracleReady: () => (modoLocal() ? localPronto() : !!pool),
  poolStats,
  _internal: { isDeadConnectionError, isReadOnlySql, convertSql },
};
