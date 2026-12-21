const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const authDb = require('../config/authdb');
const { initWhatsApp } = require('../services/whatsapp');

test('rotas cobrem configuração, prévia e envio simulado pela Evolution Go', async (t) => {
  const db = new sqlite3.Database(':memory:');
  await initWhatsApp(db);
  authDb.getAuthDb = () => db;
  process.env.EVOLUTION_API_URL = 'https://evolution.test';
  process.env.EVOLUTION_API_KEY = 'test-key';
  process.env.WHATSAPP_MIN_INTERVAL_MS = '0';
  process.env.WHATSAPP_TYPING_MIN_MS = '0';
  process.env.WHATSAPP_TYPING_MAX_MS = '0';
  const originalFetch = global.fetch;
  const sent = [];
  const checked = [];
  let createCalls = 0;
  let createdToken = null;
  let loggedIn = false;
  global.fetch = async (url, options = {}) => {
    const json = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url.endsWith('/instance/create')) {
      createCalls++;
      assert.equal(options.headers.apikey, 'test-key');
      createdToken = JSON.parse(options.body).token;
      return json({ message: 'success', data: { id: 'uuid-1', name: 'enosis-whatsapp', token: createdToken } });
    }
    if (url.endsWith('/instance/connect')) { assert.equal(options.headers.apikey, createdToken); return json({ message: 'success', data: {} }); }
    if (url.endsWith('/instance/qr')) return json({ message: 'success', data: { qrcode: 'data:image/png;base64,qr', code: 'x' } });
    if (url.endsWith('/instance/status')) return json({ message: 'success', data: { Connected: true, LoggedIn: loggedIn, Name: 'Hotel' } });
    if (url.endsWith('/instance/delete/uuid-1')) { assert.equal(options.headers.apikey, 'test-key'); return json({ message: 'success' }); }
    if (url.endsWith('/user/check')) {
      const number = JSON.parse(options.body).number[0];
      checked.push(number);
      return json({ message: 'success', data: { Users: [{ Query: number, IsInWhatsapp: number !== '5581900000000' }] } });
    }
    assert.equal(options.headers.apikey, createdToken);
    const body = options.body instanceof FormData ? Object.fromEntries(options.body.entries()) : JSON.parse(options.body);
    sent.push({ url, options, body });
    return json({ message: 'success', data: { Info: { ID: `msg-${sent.length}` } } });
  };
  const app = express();
  app.use(express.json());
  app.use('/whatsapp', require('../routes/whatsapp'));
  const server = app.listen(0);
  t.after(() => { server.close(); db.close(); global.fetch = originalFetch; });
  const base = `http://127.0.0.1:${server.address().port}/whatsapp`;
  const request = (path, options) => originalFetch(`${base}${path}`, options);

  const initial = await request('/config').then((response) => response.json());
  assert.equal(initial.data.action, 'print');
  assert.equal(initial.data.templates.natal.length, 4);
  assert.equal(initial.data.templates.anonovo.length, 4);
  for (const template of [...initial.data.templates.natal, ...initial.data.templates.anonovo]) {
    assert.match(template, /Pode responder \*OK\* se confirma a marcação/);
    assert.match(template, /\{\{hospede\}\}/);
  }
  assert.match(initial.data.templates.natal[0], /Seu Natal está confirmado/);
  assert.equal(initial.data.voucher.natal.mensagem, 'A família Enotel deseja um Feliz Natal!');
  assert.equal(initial.data.voucher.anonovo.titulo, 'Voucher de Mesa - Ano Novo');
  assert.equal(initial.data.evolutionConfigured, true);

  const created = await request('/instance', { method: 'POST' }).then((response) => response.json());
  assert.equal(created.data.name, 'enosis-whatsapp');
  assert.equal(created.data.qrcode, 'data:image/png;base64,qr');
  assert.equal(createCalls, 1);

  const waiting = await request('/instance/status').then((response) => response.json());
  assert.equal(waiting.data.status, 'created');
  assert.equal(waiting.data.qrcode, 'data:image/png;base64,qr');

  loggedIn = true;
  const status = await request('/instance/status').then((response) => response.json());
  assert.equal(status.data.status, 'open');
  assert.equal(status.data.name, 'enosis-whatsapp');
  assert.equal(status.data.qrcode, null);

  const duplicate = await request('/instance', { method: 'POST' });
  assert.equal(duplicate.status, 409);
  assert.equal(createCalls, 1);

  const updated = await request('/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'both', templates: { natal: ['Olá {{hospede}}', 'Oi {{hospede}}, mesa {{mesa}}'], anonovo: ['Oi {{hospede}}'] } }) }).then((response) => response.json());
  assert.equal(updated.data.action, 'both');
  assert.deepEqual(updated.data.templates.natal, ['Olá {{hospede}}', 'Oi {{hospede}}, mesa {{mesa}}']);
  assert.equal(updated.data.voucher.natal.titulo, 'Voucher de Mesa');
  const voucherSalvo = await request('/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'both', templates: updated.data.templates, voucher: { natal: { titulo: 'Seu lugar no Natal', mensagem: 'Linha 1\nLinha 2' }, anonovo: { titulo: 'Réveillon', mensagem: 'Feliz 2027!' } } }) }).then((response) => response.json());
  assert.deepEqual(voucherSalvo.data.voucher, { natal: { titulo: 'Seu lugar no Natal', mensagem: 'Linha 1\nLinha 2' }, anonovo: { titulo: 'Réveillon', mensagem: 'Feliz 2027!' } });
  const voucherSemTitulo = await request('/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'both', templates: updated.data.templates, voucher: { natal: { titulo: ' ', mensagem: '' } } }) });
  assert.equal(voucherSemTitulo.status, 400);
  const semTemplate = await request('/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'both', templates: { natal: [], anonovo: ['x'] } }) });
  assert.equal(semTemplate.status, 400);

  const payload = { evento: 'natal', telefone: '(81) 99999-1234', data: { nome_hospede: 'Ana', coduh: 'A12', numreserva: '42', nummesa: 8, quantidade: 3 } };
  const preview = await request('/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, templateIndex: 1 }) }).then((response) => response.json());
  assert.equal(preview.data.telefone, '(81) 99999-1234');
  assert.equal(preview.data.templateIndex, 1);
  assert.equal(preview.data.totalTemplates, 2);
  assert.equal(preview.data.mensagem, 'Oi Ana, mesa 8');
  assert.match(preview.data.voucher, /Mesa: 8/);

  const previewWithoutPhone = await request('/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, telefone: '+55' }) });
  assert.equal(previewWithoutPhone.status, 200);
  assert.match((await previewWithoutPhone.json()).data.mensagem, /Ana/);

  const sentResult = await request('/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, templateIndex: 1 }) }).then((response) => response.json());
  assert.equal(sentResult.messageId, 'msg-1');
  assert.equal(sentResult.templateIndex, 1);
  assert.equal(sent.length, 1);
  assert.deepEqual(checked, ['5581999991234']);
  assert.equal(sent[0].url, 'https://evolution.test/send/text');
  assert.equal(sent[0].body.number, '5581999991234');
  assert.equal(sent[0].body.text, 'Oi Ana, mesa 8');
  assert.ok(!sent.some((item) => item.url.endsWith('/send/media')));

  const repeated = await request('/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal(repeated.status, 409);
  assert.equal(sent.length, 1);

  const semWhatsapp = await request('/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, telefone: '81 90000-0000', data: { ...payload.data, numreserva: '43' } }) });
  assert.equal(semWhatsapp.status, 422);
  assert.match((await semWhatsapp.json()).error, /não tem WhatsApp/);
  assert.equal(sent.length, 1);

  const sorteado = await request('/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, data: { ...payload.data, numreserva: '44' } }) }).then((response) => response.json());
  assert.ok([0, 1].includes(sorteado.templateIndex));
  assert.equal(sent.length, 2);

  const deleted = await request('/instance', { method: 'DELETE' }).then((response) => response.json());
  assert.equal(deleted.ok, true);
  const finalStatus = await request('/instance/status').then((response) => response.json());
  assert.equal(finalStatus.data.exists, false);
});
