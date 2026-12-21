const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePhone, renderTemplate, buildVoucherText, sendEvolutionMessage } = require('../services/whatsapp');

test('normaliza telefone brasileiro com DDI e remove máscara', () => {
  assert.equal(normalizePhone('(81) 99999-1234'), '5581999991234');
  assert.equal(normalizePhone('+55 81 99999-1234'), '5581999991234');
});

test('mantém DDI estrangeiro sem acrescentar 55', () => {
  assert.equal(normalizePhone('+54 9 3329 69-5170'), '5493329695170');
  assert.equal(normalizePhone('+5393329695170'), '5393329695170');
  assert.equal(normalizePhone('0054 9 3329 695170'), '5493329695170');
  assert.equal(normalizePhone('5493329695170'), '5493329695170');
  assert.equal(normalizePhone('+1 305 555 1234'), '13055551234');
});

test('completa 55 apenas para número brasileiro sem DDI', () => {
  assert.equal(normalizePhone('81 3333-1234'), '558133331234');
  assert.equal(normalizePhone('5581999991234'), '5581999991234');
});

test('rejeita telefone sem número suficiente', () => {
  assert.throws(() => normalizePhone('123'), /telefone/i);
});

test('renderiza placeholders sem alterar placeholders desconhecidos', () => {
  assert.equal(renderTemplate('Olá {{hospede}}, mesa {{mesa}} / {{x}}', { hospede: 'Ana', mesa: 4 }), 'Olá Ana, mesa 4 / {{x}}');
});

test('monta voucher com dados principais da marcação', () => {
  const voucher = buildVoucherText({ evento: 'Natal', nome_hospede: 'Ana', coduh: 'A12', nummesa: 8, quantidade: 3 });
  assert.match(voucher, /Natal/i);
  assert.match(voucher, /Mesa: 8/);
  assert.match(voucher, /Apartamento: A12/);
});

test('envia texto à Evolution Go com o token da instância', async () => {
  let request;
  const result = await sendEvolutionMessage({ baseUrl: 'https://evolution.local', instance: 'hotel', apiKey: 'secret', phone: '5581999991234', text: 'Olá' }, async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({ message: 'success', data: { Info: { ID: 'm1' } } }) };
  });
  assert.equal(request.url, 'https://evolution.local/send/text');
  assert.equal(request.options.headers.apikey, 'secret');
  assert.deepEqual(JSON.parse(request.options.body), { number: '5581999991234', text: 'Olá' });
  assert.equal(result.data.Info.ID, 'm1');
});

test('propaga erro HTTP da Evolution sem fingir envio bem-sucedido', async () => {
  await assert.rejects(() => sendEvolutionMessage({ baseUrl: 'https://evolution.local', instance: 'hotel', apiKey: 'secret', phone: '5581999991234', text: 'Olá' }, async () => ({ ok: false, status: 503, text: async () => 'indisponível' })), /503/);
});

test('telefone já normalizado com + não ganha 55 de novo (número dos EUA)', () => {
  const { normalizePhone } = require('../services/whatsapp');
  const primeira = normalizePhone('+12487590437');
  assert.equal(primeira, '12487590437');
  assert.equal(normalizePhone(`+${primeira}`), '12487590437');
  assert.equal(normalizePhone(`+${normalizePhone('11987654321')}`), '5511987654321');
});

test('fila de envio respeita o intervalo mínimo entre conversas', async () => {
  const { enqueueSend } = require('../services/whatsapp');
  process.env.WHATSAPP_MIN_INTERVAL_MS = '150';
  const starts = [];
  await Promise.all([1, 2, 3].map(() => enqueueSend(async () => { starts.push(Date.now()); })));
  delete process.env.WHATSAPP_MIN_INTERVAL_MS;
  assert.equal(starts.length, 3);
  assert.ok(starts[1] - starts[0] >= 140);
  assert.ok(starts[2] - starts[1] >= 140);
});

test('sorteia o índice do template dentro da lista', () => {
  const { pickTemplateIndex } = require('../services/whatsapp');
  assert.equal(pickTemplateIndex(['a', 'b', 'c'], () => 0), 0);
  assert.equal(pickTemplateIndex(['a', 'b', 'c'], () => 0.99), 2);
  assert.equal(pickTemplateIndex([], () => 0.5), -1);
});

test('migração preserva o template salvo e acrescenta variações com o convite para responder OK', async () => {
  const sqlite3 = require('sqlite3').verbose();
  const { initWhatsApp, getWhatsAppSettings, TEMPLATE_VARIATIONS } = require('../services/whatsapp');
  const db = new sqlite3.Database(':memory:');
  const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, (error) => error ? reject(error) : resolve()));
  await run(`CREATE TABLE whatsapp_settings (id INTEGER PRIMARY KEY CHECK (id = 1), action TEXT NOT NULL DEFAULT 'print',
    template_natal TEXT NOT NULL, template_anonovo TEXT NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
  await run(`INSERT INTO whatsapp_settings (id, action, template_natal, template_anonovo) VALUES (1, 'send', 'Texto personalizado {{hospede}}', 'Réveillon {{hospede}}')`);
  await initWhatsApp(db);
  await initWhatsApp(db); // segunda subida não duplica
  const settings = await getWhatsAppSettings(db);
  db.close();
  assert.equal(settings.action, 'send');
  assert.equal(settings.templates.natal.length, 1 + TEMPLATE_VARIATIONS.natal.length);
  assert.equal(settings.templates.natal[0], 'Texto personalizado {{hospede}}\n\nPode responder *OK* se confirma a marcação. ✅');
  assert.ok(settings.templates.anonovo.every((template) => template.endsWith('Pode responder *OK* se confirma a marcação. ✅')));
});

test('initWhatsApp termina com o wrapper do authdb (run/get/all sempre com params)', async () => {
  const sqlite3 = require('sqlite3').verbose();
  const { initWhatsApp, getWhatsAppSettings } = require('../services/whatsapp');
  const raw = new sqlite3.Database(':memory:');
  // Mesmo formato de getAuthDb(): o 2º argumento é sempre params, o callback é o 3º.
  const wrapper = {
    get(sql, params = [], cb) { raw.get(sql, params, cb); },
    all(sql, params = [], cb) { raw.all(sql, params, cb); },
    run(sql, params = [], cb) { raw.run(sql, params, cb); }
  };
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('initWhatsApp travou')), 3000));
  await Promise.race([initWhatsApp(wrapper), timeout]);
  await Promise.race([initWhatsApp(wrapper), timeout]);
  const settings = await getWhatsAppSettings(wrapper);
  raw.close();
  assert.equal(settings.templates.natal.length, 4);
});
