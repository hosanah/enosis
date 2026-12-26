const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const oracledb = require('oracledb');

process.env.AUTH_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'enosis-auto-')), 'auth.db');
process.env.JWT_SECRET = 'teste';

// Oracle simulado: uma mesa de 8 cadeiras e gravação que só vale no commit
const reservas = { 48213: { IDRESERVASFRONT: 1, NUMRESERVA: 48213, CODUH: '1207', NOME: 'MARINA', TOTALHOSPEDES: 4 },
  48214: { IDRESERVASFRONT: 2, NUMRESERVA: 48214, CODUH: '1208', NOME: 'PAULO', TOTALHOSPEDES: 4 } };
let cadeiras;
let roubarAntesDoUpdate = 0; // cadeiras que um atendente ocupa no meio da marcação
const novaMesa = () => { cadeiras = Array.from({ length: 8 }, (_, i) => ({ IDMARCACAOITEM: i + 1, reserva: null })); };

oracledb.createPool = async () => ({
  async getConnection() {
    let pendentes = [];
    return {
      async execute(sql, binds) {
        const b = Object.values(binds || {});
        if (/dual/i.test(sql)) return { rows: [] };
        if (/FROM CM\.RESERVASFRONT/.test(sql)) {
          const achadas = Object.values(reservas).filter((r) => (/RV\.NUMRESERVA =/.test(sql) ? String(r.NUMRESERVA) === b[2]
            : /RV\.IDRESERVASFRONT = :/.test(sql) ? r.IDRESERVASFRONT === b[2] : r.CODUH === b[2]));
          return { rows: achadas };
        }
        if (/^\s*UPDATE/.test(sql)) {
          for (const c of cadeiras.filter((x) => !x.reserva).slice(0, roubarAntesDoUpdate)) c.reserva = 999;
          const alvo = cadeiras.filter((c) => !c.reserva && b.slice(2).includes(c.IDMARCACAOITEM));
          pendentes = alvo.map((c) => [c, b[0]]);
          return { rowsAffected: alvo.length };
        }
        if (/FOR UPDATE/.test(sql)) return { rows: b[0] === 10 ? [{ NUMMESA: '166' }] : [] };
        if (/COUNT\(EI\.IDMARCACAOITEM\) AS QUANTIDADE/.test(sql)) {
          const n = cadeiras.filter((c) => c.reserva === b[0]).length;
          return { rows: n ? [{ NUMMESA: '166', QUANTIDADE: n }] : [] };
        }
        if (/AS LIVRES/.test(sql)) return { rows: [{ IDMARCACAOMESA: 10, NUMMESA: '166', TOTAL: 8, LIVRES: cadeiras.filter((c) => !c.reserva).length }] };
        if (/AS DISPONIVEIS/.test(sql)) return { rows: [{ DISPONIVEIS: cadeiras.filter((c) => !c.reserva).length }] };
        return { rows: cadeiras.filter((c) => !c.reserva) };
      },
      async commit() { pendentes.forEach(([c, r]) => { c.reserva = r; }); pendentes = []; },
      async rollback() { pendentes = []; },
      async close() {}
    };
  },
  async close() {}
});

const { initAuthDatabase, getAuthDb } = require('../config/authdb');
const { initOracle, closeOracle } = require('../config/oracle');
const { initAutomarcacao, situacao, listarRegistros } = require('../services/automarcacao-config');

test('automarcação', async (t) => {
  await initAuthDatabase();
  await initAutomarcacao(getAuthDb(), new Date('2026-12-24T12:00:00Z'));
  await initOracle();
  novaMesa();
  const app = express();
  app.use(express.json());
  app.use('/automarcacao', require('../routes/automarcacao'));
  app.use('/natal', require('../routes/natal.routes'));
  app.use('/publico/automarcacao', require('../routes/automarcacao-publico'));
  const server = app.listen(0);
  t.after(async () => { server.close(); await closeOracle(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const chamar = async (rota, body, method = body ? 'POST' : 'GET') => {
    const r = await fetch(`${base}${rota}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const PUB = '/publico/automarcacao/anonovo';
  const marcar = (token, extra) => chamar(`${PUB}/marcar`, { token, mesa: 10, quantidade: 4, aceite: true, ...extra });
  const entrar = async (numreserva) => (await chamar(`${PUB}/identificar`, { numreserva })).data.token;

  await t.test('começa desligada e só liga com WhatsApp do atendente', async () => {
    assert.equal((await chamar(PUB)).data.situacao, 'desligada');
    assert.equal((await chamar(`${PUB}/identificar`, { numreserva: '48213' })).status, 403);
    const { data } = await chamar('/automarcacao/anonovo/config');
    assert.equal(data.dataEvento, '2026-12-31');
    assert.equal((await chamar('/automarcacao/anonovo/config', { ...data, ativa: true }, 'PUT')).status, 400);
    // Data distante para o teste não vencer com o calendário
    const salvo = await chamar('/automarcacao/anonovo/config', { ...data, ativa: true, dataEvento: '2099-12-31', whatsapp: '81 99999-0000' }, 'PUT');
    assert.equal(salvo.data.whatsapp, '+5581999990000');
    assert.equal((await chamar(PUB)).data.situacao, 'aberta');
  });

  await t.test('identifica por reserva ou só pelo apartamento', async () => {
    const r = await chamar(`${PUB}/identificar`, { numreserva: '48213' });
    assert.deepEqual(r.data.reserva, { numreserva: '48213', coduh: '1207', nome: 'Marina', totalHospedes: 4 });
    assert.equal((await chamar(`${PUB}/identificar`, { numreserva: '1' })).status, 404);
    assert.equal((await chamar(`${PUB}/identificar`, { numreserva: "1' OR 1=1" })).status, 400);
    assert.equal((await chamar(`${PUB}/identificar`, { apartamento: '1207' })).status, 200);
    assert.equal((await chamar(`${PUB}/identificar`, { apartamento: '9999' })).status, 404);
    assert.equal((await chamar(`${PUB}/identificar`, {})).status, 400);
  });

  await t.test('exige aceite, sessão e respeita o número de hóspedes', async () => {
    const token = await entrar('48213');
    assert.equal((await marcar(token, { aceite: false })).code, 'SEM_ACEITE');
    assert.equal((await marcar('x')).code, 'SESSAO_EXPIRADA');
    assert.equal((await marcar(token, { quantidade: 5 })).code, 'ACIMA_DOS_HOSPEDES');
    assert.equal((await marcar(token, { mesa: 11 })).code, 'MESA_NAO_ENCONTRADA');
  });

  await t.test('se um atendente ocupar as cadeiras no meio, não grava nenhuma', async () => {
    roubarAntesDoUpdate = 2;
    assert.equal((await marcar(await entrar('48213'))).code, 'SEM_LUGAR');
    roubarAntesDoUpdate = 0;
    assert.equal(cadeiras.filter((c) => c.reserva === 1).length, 0);
    novaMesa();
  });

  await t.test('atendente também grava todas as cadeiras ou nenhuma', async () => {
    const pedido = { idreservasfront: 7, idmarcacaomesa: 10, quantidade: 7 };
    roubarAntesDoUpdate = 2;
    const disputada = await chamar('/natal/marcacoes', pedido);
    roubarAntesDoUpdate = 0;
    assert.equal(disputada.status, 409);
    assert.equal(cadeiras.filter((c) => c.reserva === 7).length, 0);
    novaMesa();
    const ok = await chamar('/natal/marcacoes', pedido);
    assert.deepEqual([ok.status, ok.atualizados], [200, 7]);
    assert.equal(cadeiras.filter((c) => c.reserva === 7).length, 7);
    novaMesa();
  });

  await t.test('marca uma vez só por reserva e divide a mesa com outra família', async () => {
    const token = await entrar('48213');
    const duplo = await Promise.all([marcar(token), marcar(token)]);
    assert.deepEqual(duplo.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await marcar(token)).code, 'JA_MARCADA');
    assert.equal((await chamar(`${PUB}/mesas`)).data[0].livres, 4);
    assert.equal((await marcar(await entrar('48214'))).status, 200);
    assert.equal(cadeiras.filter((c) => c.reserva).length, 8);
    assert.deepEqual((await chamar(`${PUB}/identificar`, { numreserva: '48213' })).data.marcacoes, [{ nummesa: 166, quantidade: 4 }]);
    assert.equal((await listarRegistros(getAuthDb(), 'anonovo')).length, 2);
  });
});

test('o prazo segue o horário do hotel', () => {
  const c = { ativa: true, dataEvento: '2026-12-31', prazo: '2026-12-31T18:00' };
  assert.equal(situacao(c, Date.parse('2026-12-31T20:59:00Z')), 'aberta');
  assert.equal(situacao(c, Date.parse('2026-12-31T21:01:00Z')), 'encerrada');
  assert.equal(situacao({ ...c, prazo: '' }, Date.parse('2027-01-01T02:00:00Z')), 'aberta');
});
