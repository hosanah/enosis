const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enosis-status-'));
process.env.AUTH_DB_PATH = path.join(dir, 'auth.db');

// Troca o Oracle por um registro das consultas executadas
const consultas = [];
let linhas = [];
const oracle = require('../config/oracle');
oracle.getOracle = () => ({ query: async (sql) => { consultas.push(sql); return { rows: linhas }; } });

const { initAuthDatabase } = require('../config/authdb');
const CODE = 'INCLUIR_RESERVAS_STATUS_1';

test('a diretriz de status 1 controla as consultas de Natal e Ano Novo', async (t) => {
  await initAuthDatabase();
  const app = express();
  app.use(express.json());
  app.use('/diretrizes', require('../routes/diretrizes'));
  for (const evento of ['natal', 'anonovo']) {
    app.use(`/${evento}`, require(`../routes/${evento}.routes`));
    app.use(`/${evento}/relatorios`, require(`../routes/${evento}.relatorios`));
  }
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const conferir = async (esperado) => {
    for (const evento of ['natal', 'anonovo']) {
      for (const rota of ['reservas?nome=a', 'relatorios/uhs-sem-marcacao']) {
        consultas.length = 0;
        const res = await fetch(`${base}/${evento}/${rota}`);
        assert.equal(res.status, 200, `${evento}/${rota}`);
        await res.arrayBuffer();
        const comStatus = consultas.filter((sql) => sql.includes('STATUSRESERVA'));
        assert.ok(comStatus.length > 0, `${evento}/${rota} deve filtrar por status`);
        for (const sql of comStatus) assert.ok(sql.includes(esperado), sql);
      }
    }
  };
  const alternar = (habilitado) => fetch(`${base}/diretrizes/${CODE}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ habilitado })
  });

  const { data } = await (await fetch(`${base}/diretrizes`)).json();
  assert.equal(data.length, 3);
  assert.equal(data.find((d) => d.code === CODE).habilitado, 1);
  await conferir('RV.STATUSRESERVA IN (1,2)');

  assert.equal((await alternar(false)).status, 200);
  // Listar de novo não pode apagar nem religar a diretriz
  const depois = await (await fetch(`${base}/diretrizes`)).json();
  assert.equal(depois.data.find((d) => d.code === CODE).habilitado, 0);
  await conferir('RV.STATUSRESERVA = 2');

  // A lista devolve o status de cada reserva
  linhas = [{ IDRESERVASFRONT: 10, STATUS: 1, TOTAL: 1 }];
  for (const evento of ['natal', 'anonovo']) {
    consultas.length = 0;
    const lista = await (await fetch(`${base}/${evento}/reservas?nome=a`)).json();
    assert.equal(lista.data[0].status, 1);
    assert.match(consultas.at(-1), /GROUP BY[^)]*RV\.STATUSRESERVA/);
  }
});
