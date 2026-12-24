const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

process.env.AUTH_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'enosis-exposto-')), 'auth.db');
process.env.JWT_SECRET = 'teste';
process.env.API_KEY = 'publica';
process.env.EXPOSTO_INTERNET = '1';

const { initAuthDatabase } = require('../config/authdb');

test('exposto na internet: sem senha padrão, sem cadastro nem troca de senha anônimos', async (t) => {
  delete process.env.ADMIN_PASSWORD;
  await assert.rejects(initAuthDatabase(), /ADMIN_PASSWORD/);
  // Nova tentativa, como o container reiniciando já com a variável
  delete require.cache[require.resolve('../config/authdb')];
  process.env.ADMIN_PASSWORD = 'Outra#Senha1';
  const novo = require('../config/authdb');
  await novo.initAuthDatabase();

  const app = express();
  app.use(express.json());
  app.use('/auth', require('../routes/auth'));
  app.use(require('../middleware/errorHandler').errorHandler);
  const server = app.listen(0);
  t.after(() => server.close());
  const post = async (rota, body, token) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/auth/${rota}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'publica', ...(token && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body)
    });
    return { status: r.status, ...(await r.json()) };
  };

  const email = 'admin@example.com';
  assert.equal((await post('login', { username: 'admin', password: 'admin123' })).status, 401);
  assert.equal((await post('reset-password', { email, password: 'invasor' })).status, 403);
  assert.equal((await post('register', { username: 'x', email: 'x@x.xx', password: 'Abcdefg#1' })).status, 403);
  const { token } = await post('login', { username: 'admin', password: 'Outra#Senha1' });
  assert.equal((await post('reset-password', { email: 'outro@example.com', password: 'invasor' }, token)).status, 403);
  assert.equal((await post('reset-password', { email, password: 'Minha#Senha2' }, token)).status, 200);
});
