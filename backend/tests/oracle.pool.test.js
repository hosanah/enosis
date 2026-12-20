const test = require('node:test');
const assert = require('node:assert/strict');
const oracledb = require('oracledb');

function makeFakePool(behaviour) {
  const state = { closed: [], created: 0 };
  oracledb.createPool = async (cfg) => {
    state.created += 1;
    state.cfg = cfg;
    return {
      async getConnection() {
        return {
          async execute(sql) { return behaviour(sql, state); },
          async close(opts) { state.closed.push(opts || null); },
        };
      },
      async close() {},
    };
  };
  return state;
}

function freshOracle() {
  delete require.cache[require.resolve('../config/oracle')];
  return require('../config/oracle');
}

test('pool é criado com keepalive, ping e timeouts', async () => {
  const state = makeFakePool(() => ({ rows: [] }));
  const ora = freshOracle();
  await ora.initOracle();
  assert.equal(ora.isOracleReady(), true);
  assert.ok(state.cfg.expireTime > 0);
  assert.ok(state.cfg.poolPingInterval > 0);
  assert.ok(state.cfg.queueTimeout > 0);
  await ora.closeOracle();
});

test('SELECT é repetido e conexão morta é descartada do pool', async () => {
  let calls = 0;
  const state = makeFakePool((sql) => {
    if (/dual/i.test(sql)) return { rows: [] };
    calls += 1;
    if (calls === 1) { const e = new Error('NJS-500: connection to the Oracle Database was broken'); throw e; }
    return { rows: [{ X: 1 }] };
  });
  const ora = freshOracle();
  await ora.initOracle();
  const r = await ora.getOracle().query('SELECT ? FROM t', [1]);
  assert.deepEqual(r.rows, [{ X: 1 }]);
  assert.deepEqual(state.closed.at(-2), { drop: true });
  await ora.closeOracle();
});

test('erro de SQL comum não é repetido nem descarta conexão', async () => {
  let calls = 0;
  const state = makeFakePool((sql) => {
    if (/dual/i.test(sql)) return { rows: [] };
    calls += 1;
    throw new Error('ORA-00942: table or view does not exist');
  });
  const ora = freshOracle();
  await ora.initOracle();
  await assert.rejects(ora.getOracle().query('SELECT 1 FROM x'), /ORA-00942/);
  assert.equal(calls, 1);
  assert.equal(state.closed.at(-1), null);
  await ora.closeOracle();
});

test('falha no início agenda reconexão em vez de ficar parado', async () => {
  process.env.ORACLE_RECONNECT_INTERVAL_MS = '20';
  let fail = true;
  makeFakePool((sql) => { if (fail) throw new Error('NJS-503: connection incomplete'); return { rows: [] }; });
  const ora = freshOracle();
  await ora.initOracle();
  assert.equal(ora.isOracleReady(), false);
  fail = false;
  await new Promise(r => setTimeout(r, 80));
  assert.equal(ora.isOracleReady(), true);
  await ora.closeOracle();
  delete process.env.ORACLE_RECONNECT_INTERVAL_MS;
});

test('run() devolve erro ao callback quando não consegue conexão', async () => {
  makeFakePool(() => ({ rows: [] }));
  const ora = freshOracle();
  await ora.initOracle();
  const db = ora.getOracle();
  await ora.closeOracle();
  process.env.ORACLE_RECONNECT_INTERVAL_MS = '100000';
  oracledb.createPool = async () => { throw new Error('NJS-503: down'); };
  const err = await new Promise(resolve => db.run('UPDATE t SET a = ?', [1], e => resolve(e)));
  assert.ok(err);
  await ora.closeOracle();
  delete process.env.ORACLE_RECONNECT_INTERVAL_MS;
});

test('conexão que não responde ao ping é descartada e outra é usada', async () => {
  const state = { closed: [], pings: 0 };
  oracledb.createPool = async (cfg) => {
    state.cfg = cfg;
    return {
      connectionsOpen: 2,
      connectionsInUse: 0,
      async getConnection() {
        const n = ++state.pings;
        return {
          async ping() { if (n === 2) throw Object.assign(new Error('DPI-1067: call timeout of 3000 ms exceeded'), { code: 'DPI-1067' }); },
          async execute() { return { rows: [{ OK: n }] }; },
          async close(opts) { state.closed.push(opts || null); },
        };
      },
      async close() {},
    };
  };
  const ora = freshOracle();
  await ora.initOracle(); // conexão 1: teste do pool
  const r = await ora.getOracle().query('SELECT 1 FROM t', []);
  assert.deepEqual(r.rows, [{ OK: 3 }]);
  assert.ok(state.closed.some((o) => o && o.drop === true), 'conexão morta descartada');
  await ora.closeOracle();
});
