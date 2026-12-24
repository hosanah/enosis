const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

process.env.AUTH_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'enosis-sessao-')), 'auth.db');
process.env.JWT_SECRET = 'teste';

const { initAuthDatabase, getAuthDb } = require('../config/authdb');

test('sessão: renova o token, estende a validade e respeita sair, vencer e desativar', async (t) => {
  await initAuthDatabase();
  const app = express();
  app.use(express.json());
  app.use('/auth', require('../routes/auth'));
  app.use(require('../middleware/errorHandler').errorHandler);
  const server = app.listen(0);
  t.after(() => server.close());
  const post = async (rota, body, token) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/auth/${rota}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body)
    });
    return { status: r.status, ...(await r.json()) };
  };
  const entrar = () => post('login', { username: 'admin', password: 'admin123' });
  const db = getAuthDb();

  const s = await entrar();
  await db.query('UPDATE sessions SET expires_at = ?', [Date.now() + 60000]);
  const renovado = await post('refresh', { refreshToken: s.refreshToken });
  assert.equal(renovado.status, 200);
  assert.equal((await post('validate', { token: renovado.token })).valid, true);
  const [{ expires_at }] = (await db.query('SELECT expires_at FROM sessions')).rows;
  assert.ok(expires_at > Date.now() + 6 * 24 * 3600 * 1000);

  assert.equal((await post('logout', { refreshToken: s.refreshToken }, renovado.token)).status, 200);
  assert.equal((await post('refresh', { refreshToken: s.refreshToken })).status, 401);

  const vencida = await entrar();
  await db.query('UPDATE sessions SET expires_at = ? WHERE revoked_at IS NULL', [Date.now() - 1]);
  assert.equal((await post('refresh', { refreshToken: vencida.refreshToken })).status, 401);

  const desativado = await entrar();
  await db.query('UPDATE users SET is_active = 0');
  assert.equal((await post('refresh', { refreshToken: desativado.refreshToken })).status, 401);
});
