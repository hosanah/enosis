const crypto = require('crypto');

const DEFAULT_TEMPLATES = {
  natal: `🎄✨ *Seu Natal está confirmado!* ✨🎄

Olá, *{{hospede}}*! 👋😊

É com muita alegria que confirmamos sua reserva para a nossa *Celebração de Natal*! 🎅🎁

📋 *Detalhes da sua reserva:*

🍽️ *Mesa:* {{mesa}}
🏨 *Apartamento:* {{apartamento}}
👨‍👩‍👧‍👦 *Quantidade de pessoas:* {{quantidade}}
🔖 *Nº da reserva:* {{reserva}}

✨ Estamos preparando uma noite especial, repleta de encanto, alegria e momentos inesquecíveis para você e sua família! ❤️

💚 *Agradecemos pela confiança e por escolher celebrar essa data tão especial conosco!*

🎅🎄 Desejamos a você e sua família um *Feliz Natal!* 🌟`,
  anonovo: `🥂✨ *Seu Réveillon está confirmado!* ✨🎆

Olá, *{{hospede}}*! 👋😊

É com muita alegria que confirmamos sua reserva para a nossa *Celebração de Ano-Novo*! 🎉🍾

📋 *Detalhes da sua reserva:*

🍽️ *Mesa:* {{mesa}}
🏨 *Apartamento:* {{apartamento}}
👨‍👩‍👧‍👦 *Quantidade de pessoas:* {{quantidade}}
🔖 *Nº da reserva:* {{reserva}}

✨ Estamos preparando uma noite inesquecível para celebrar a chegada de um novo ano, com muita alegria, boas energias e momentos especiais! 🌟

💚 *Agradecemos pela confiança e por escolher começar o novo ano conosco!*

🥂🎆 Que 2027 seja um ano de *paz, saúde, felicidade e muitas realizações!* ✨`
};
const PREVIOUS_DEFAULT_TEMPLATES = {
  natal: 'Olá {{hospede}}! Sua marcação de Natal foi confirmada. Mesa {{mesa}}, apartamento {{apartamento}}, para {{quantidade}} pessoa(s). Reserva {{reserva}}.',
  anonovo: 'Olá {{hospede}}! Sua marcação de Ano-Novo foi confirmada. Mesa {{mesa}}, apartamento {{apartamento}}, para {{quantidade}} pessoa(s). Reserva {{reserva}}.'
};
// Frase que encerra todo template: convida o hóspede a responder, o que deixa a
// conversa de duas vias (sinal de uso legítimo para o WhatsApp).
const CLOSING_LINE = 'Pode responder *OK* se confirma a marcação. ✅';

// Variações da mensagem padrão. Na hora do envio um template é sorteado, para o
// número não mandar sempre o mesmo texto.
const TEMPLATE_VARIATIONS = {
  natal: [
    `🎄 *Reserva de Natal confirmada!*

Oi, *{{hospede}}*! Que alegria ter você com a gente na nossa *Celebração de Natal*. 🎅

Confira os dados da sua reserva:
🍽️ Mesa: *{{mesa}}*
🏨 Apartamento: *{{apartamento}}*
👨‍👩‍👧‍👦 Pessoas: *{{quantidade}}*
🔖 Reserva nº *{{reserva}}*

Estamos preparando uma noite cheia de encanto para você e sua família. 💚

Feliz Natal! 🌟`,
    `Olá, *{{hospede}}*! 😊

Sua mesa para a nossa *Celebração de Natal* está garantida. 🎄✨

• Mesa {{mesa}}
• Apartamento {{apartamento}}
• {{quantidade}} pessoa(s)
• Reserva {{reserva}}

Obrigado por escolher celebrar essa data tão especial conosco. Desejamos a você e sua família um *Feliz Natal*! 🎁`,
    `✨ *{{hospede}}, seu Natal com a gente está confirmado!* ✨

📋 *Sua reserva*
Mesa: {{mesa}}
Apartamento: {{apartamento}}
Quantidade de pessoas: {{quantidade}}
Nº da reserva: {{reserva}}

Será uma noite de alegria e momentos inesquecíveis. Agradecemos pela confiança! 🎅🎄`
  ],
  anonovo: [
    `🥂 *Reserva de Réveillon confirmada!*

Oi, *{{hospede}}*! Que alegria ter você na nossa *Celebração de Ano-Novo*. 🎆

Confira os dados da sua reserva:
🍽️ Mesa: *{{mesa}}*
🏨 Apartamento: *{{apartamento}}*
👨‍👩‍👧‍👦 Pessoas: *{{quantidade}}*
🔖 Reserva nº *{{reserva}}*

Estamos preparando uma virada inesquecível, com muita alegria e boas energias. 🌟

Feliz 2027! 🎉`,
    `Olá, *{{hospede}}*! 😊

Sua mesa para a nossa *Celebração de Ano-Novo* está garantida. 🎆✨

• Mesa {{mesa}}
• Apartamento {{apartamento}}
• {{quantidade}} pessoa(s)
• Reserva {{reserva}}

Obrigado por escolher começar o novo ano conosco. Que 2027 traga *paz, saúde e muitas realizações*! 🥂`,
    `✨ *{{hospede}}, seu Réveillon com a gente está confirmado!* ✨

📋 *Sua reserva*
Mesa: {{mesa}}
Apartamento: {{apartamento}}
Quantidade de pessoas: {{quantidade}}
Nº da reserva: {{reserva}}

Vamos celebrar juntos a chegada de 2027. Agradecemos pela confiança! 🍾🎉`
  ]
};
const MAX_TEMPLATES_PER_EVENT = 10;

// Textos do voucher impresso (título e mensagem final), editáveis na tela do WhatsApp.
const DEFAULT_VOUCHER_TEXTS = {
  natal: { titulo: 'Voucher de Mesa', mensagem: 'A família Enotel deseja um Feliz Natal!' },
  anonovo: { titulo: 'Voucher de Mesa - Ano Novo', mensagem: 'A família Enotel deseja um Feliz 2027!' }
};
const VOUCHER_COLUMNS = { natal: ['voucher_natal_titulo', 'voucher_natal_mensagem'], anonovo: ['voucher_anonovo_titulo', 'voucher_anonovo_mensagem'] };

function withClosingLine(template) {
  const text = String(template || '').trim();
  if (!text || /responder\s+\*?ok\*?/i.test(text)) return text;
  return `${text}\n\n${CLOSING_LINE}`;
}

function pickTemplateIndex(templates = [], random = Math.random) {
  if (!templates.length) return -1;
  return Math.min(templates.length - 1, Math.floor(random() * templates.length));
}

const MANAGED_INSTANCE_NAME = 'enosis-whatsapp';

function normalizePhone(value) {
  const raw = String(value || '').trim();
  let digits = raw.replace(/\D/g, '');
  const hasExplicitDdi = raw.startsWith('+') || digits.startsWith('00');
  if (digits.startsWith('00')) digits = digits.slice(2);
  // Só completa com 55 quando é claramente um número brasileiro sem DDI (DDD + número, 10 ou 11 dígitos).
  // Números com "+"/"00" ou já com 12+ dígitos mantêm o DDI informado (ex.: +54 Argentina).
  if (!hasExplicitDdi && (digits.length === 10 || digits.length === 11)) digits = `55${digits}`;
  if (digits.length < 11 || digits.length > 15) throw new Error('Informe um telefone válido com DDI e DDD.');
  return digits;
}

function renderTemplate(template, values = {}) {
  return String(template || '').replace(/\{\{\s*([\w]+)\s*\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key] ?? '') : match
  );
}

function buildVoucherText(data = {}) {
  const evento = data.evento === 'anonovo' ? 'Ano-Novo' : 'Natal';
  return [
    `VOUCHER ${evento.toUpperCase()}`,
    `Hóspede: ${data.nome_hospede || '-'}`,
    `Apartamento: ${data.coduh || '-'}`,
    `Reserva: ${data.numreserva || '-'}`,
    `Mesa: ${data.nummesa || '-'}`,
    `Pessoas: ${data.quantidade || 0}`,
    data.observacoes ? `Observação: ${data.observacoes}` : ''
  ].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------------------
// Evolution Go (https://github.com/EvolutionAPI/evolution-go)
// - Rotas administrativas (/instance/create, /instance/delete/:id, /instance/all)
//   usam a GLOBAL_API_KEY do servidor Evolution Go (EVOLUTION_API_KEY aqui).
// - Rotas da instância (/send/*, /instance/status, /instance/qr, /user/check...)
//   usam o token da própria instância, gerado na criação e guardado no SQLite.
// ---------------------------------------------------------------------------

function evolutionError(status, detail) {
  const error = new Error(`Evolution Go respondeu ${status}${detail ? `: ${detail}` : ''}`);
  error.status = status;
  return error;
}

async function evolutionGoFetch(config, path, options = {}, fetchImpl = globalThis.fetch) {
  if (!config.baseUrl || !config.apiKey) throw new Error('Evolution Go não configurada ou instância não criada.');
  if (typeof fetchImpl !== 'function') throw new Error('Cliente HTTP indisponível para Evolution Go.');
  const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = { apikey: config.apiKey, ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(options.headers || {}) };
  const response = await fetchImpl(`${String(config.baseUrl).replace(/\/+$/, '')}${path}`, { ...options, headers });
  if (!response.ok) {
    const detail = typeof response.text === 'function' ? await response.text() : '';
    throw evolutionError(response.status, detail);
  }
  if (response.status === 204) return {};
  return response.json();
}

function messageIdFrom(result) {
  return result?.data?.Info?.ID || result?.data?.info?.id || result?.data?.key?.id || result?.key?.id || null;
}

function randomBetween(min, max) {
  const low = Math.max(0, Number(min) || 0);
  const high = Math.max(low, Number(max) || low);
  return Math.round(low + Math.random() * (high - low));
}

// Tempo (ms) em que a Evolution Go mostra "digitando..." antes de entregar a mensagem.
function typingDelayMs() {
  return randomBetween(process.env.WHATSAPP_TYPING_MIN_MS ?? 1500, process.env.WHATSAPP_TYPING_MAX_MS ?? 4000);
}

// Confere se o número tem WhatsApp antes de enviar. Mandar para números
// inexistentes é um dos sinais que o WhatsApp usa para restringir contas.
async function checkWhatsAppNumber(config, fetchImpl = globalThis.fetch) {
  const number = normalizePhone(config.phone);
  const result = await evolutionGoFetch({ baseUrl: config.baseUrl, apiKey: config.apiKey }, '/user/check', {
    method: 'POST',
    body: JSON.stringify({ number: [number] })
  }, fetchImpl);
  const users = result?.data?.Users || result?.data?.users || [];
  const user = users[0];
  return { number, exists: !!(user && (user.IsInWhatsapp ?? user.isInWhatsapp)) };
}

async function sendEvolutionMessage(config, fetchImpl = globalThis.fetch) {
  if (!config.baseUrl || !config.apiKey) throw new Error('Evolution Go não configurada ou instância não criada.');
  const body = { number: normalizePhone(config.phone), text: config.text };
  if (config.delay) body.delay = config.delay;
  return evolutionGoFetch(config, '/send/text', { method: 'POST', body: JSON.stringify(body) }, fetchImpl);
}

// Fila única de envio: garante um intervalo mínimo entre uma conversa e outra
// para o número não disparar mensagens em rajada (ex.: vários atendentes
// confirmando mesas ao mesmo tempo).
let sendQueue = Promise.resolve();
let lastSendAt = 0;
function minSendIntervalMs() {
  const value = Number(process.env.WHATSAPP_MIN_INTERVAL_MS);
  return process.env.WHATSAPP_MIN_INTERVAL_MS !== undefined && Number.isFinite(value) && value >= 0 ? value : 12000;
}
function enqueueSend(task) {
  const run = sendQueue.then(async () => {
    const wait = lastSendAt + minSendIntervalMs() - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    try { return await task(); }
    finally { lastSendAt = Date.now(); }
  });
  sendQueue = run.catch(() => {});
  return run;
}

function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => db.run(sql, params, function (error) { error ? reject(error) : resolve(this); }));
}
function dbGet(db, sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row)));
}

async function initWhatsApp(db) {
  await dbRun(db, `CREATE TABLE IF NOT EXISTS whatsapp_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1), action TEXT NOT NULL DEFAULT 'print',
    template_natal TEXT NOT NULL, template_anonovo TEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  await dbRun(db, `INSERT OR IGNORE INTO whatsapp_settings (id, action, template_natal, template_anonovo)
    VALUES (1, 'print', ?, ?)`, [DEFAULT_TEMPLATES.natal, DEFAULT_TEMPLATES.anonovo]);
  await dbRun(db, `UPDATE whatsapp_settings
    SET template_natal = CASE WHEN template_natal = ? THEN ? ELSE template_natal END,
        template_anonovo = CASE WHEN template_anonovo = ? THEN ? ELSE template_anonovo END
    WHERE id = 1`, [
    PREVIOUS_DEFAULT_TEMPLATES.natal, DEFAULT_TEMPLATES.natal,
    PREVIOUS_DEFAULT_TEMPLATES.anonovo, DEFAULT_TEMPLATES.anonovo
  ]);
  await dbRun(db, `CREATE TABLE IF NOT EXISTS whatsapp_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    evento TEXT NOT NULL CHECK (evento IN ('natal', 'anonovo')),
    ordem INTEGER NOT NULL DEFAULT 0,
    conteudo TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  const settingsColumns = await dbAll(db, 'PRAGMA table_info(whatsapp_settings)');
  for (const [evento, [tituloCol, mensagemCol]] of Object.entries(VOUCHER_COLUMNS)) {
    if (!settingsColumns.some((column) => column.name === tituloCol)) await dbRun(db, `ALTER TABLE whatsapp_settings ADD COLUMN ${tituloCol} TEXT`);
    if (!settingsColumns.some((column) => column.name === mensagemCol)) await dbRun(db, `ALTER TABLE whatsapp_settings ADD COLUMN ${mensagemCol} TEXT`);
    await dbRun(db, `UPDATE whatsapp_settings SET ${tituloCol} = COALESCE(${tituloCol}, ?), ${mensagemCol} = COALESCE(${mensagemCol}, ?) WHERE id = 1`,
      [DEFAULT_VOUCHER_TEXTS[evento].titulo, DEFAULT_VOUCHER_TEXTS[evento].mensagem]);
  }
  await seedWhatsAppTemplates(db);
  await dbRun(db, `CREATE TABLE IF NOT EXISTS whatsapp_instance (
    id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'creating', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  // Evolution Go: cada instância tem id (UUID) e token próprios.
  const instanceColumns = await new Promise((resolve, reject) => db.all('PRAGMA table_info(whatsapp_instance)', (error, rows) => error ? reject(error) : resolve(rows || [])));
  if (!instanceColumns.some((column) => column.name === 'instance_id')) await dbRun(db, 'ALTER TABLE whatsapp_instance ADD COLUMN instance_id TEXT');
  if (!instanceColumns.some((column) => column.name === 'token')) await dbRun(db, 'ALTER TABLE whatsapp_instance ADD COLUMN token TEXT');
  // Registro antigo da Evolution API (sem token) não serve na Evolution Go: a instância deve ser criada de novo.
  await dbRun(db, 'DELETE FROM whatsapp_instance WHERE token IS NULL');
  await dbRun(db, `CREATE TABLE IF NOT EXISTS whatsapp_send_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    evento TEXT NOT NULL,
    hospede TEXT NOT NULL DEFAULT '',
    telefone TEXT NOT NULL DEFAULT '',
    reserva TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('pending', 'success', 'error')),
    detalhe TEXT NOT NULL,
    message_id TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
}

async function getManagedInstance(db) {
  return dbGet(db, 'SELECT name, status, instance_id AS instanceId, token FROM whatsapp_instance WHERE id = 1');
}

async function reserveManagedInstance(db) {
  return dbRun(db, 'INSERT INTO whatsapp_instance (id, name, status) VALUES (1, ?, ?)', [MANAGED_INSTANCE_NAME, 'creating']);
}

async function updateManagedInstance(db, status) {
  return dbRun(db, 'UPDATE whatsapp_instance SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1', [status]);
}

async function saveManagedInstanceCredentials(db, instanceId, token) {
  return dbRun(db, 'UPDATE whatsapp_instance SET instance_id = ?, token = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1', [instanceId, token]);
}

async function removeManagedInstance(db) {
  return dbRun(db, 'DELETE FROM whatsapp_instance WHERE id = 1');
}

function getEvolutionConfig() {
  const config = { baseUrl: process.env.EVOLUTION_API_URL, apiKey: process.env.EVOLUTION_API_KEY };
  if (!config.baseUrl || !config.apiKey) throw new Error('Configure EVOLUTION_API_URL e EVOLUTION_API_KEY (GLOBAL_API_KEY da Evolution Go) no backend/.env.');
  return config;
}

// Chamada administrativa (chave global da Evolution Go).
async function evolutionRequest(path, options = {}, fetchImpl = globalThis.fetch) {
  return evolutionGoFetch(getEvolutionConfig(), path, options, fetchImpl);
}

// Chamada em nome da instância (token da instância).
async function instanceRequest(row, path, options = {}, fetchImpl = globalThis.fetch) {
  const { baseUrl } = getEvolutionConfig();
  return evolutionGoFetch({ baseUrl, apiKey: row.token }, path, options, fetchImpl);
}

function isLoggedIn(data = {}) { return !!(data.LoggedIn ?? data.loggedIn); }
function isConnected(data = {}) { return !!(data.Connected ?? data.connected); }

async function fetchQrCode(row) {
  try {
    const result = await instanceRequest(row, '/instance/qr');
    return result?.data?.qrcode || null;
  } catch (error) {
    // Logo após conectar o QR pode ainda não ter sido gerado; basta consultar de novo.
    if (error.status === 400 || error.status === 404) return null;
    throw error;
  }
}

async function startAndGetQr(row) {
  await instanceRequest(row, '/instance/connect', { method: 'POST', body: JSON.stringify({ subscribe: ['MESSAGE'], immediate: true }) });
  return fetchQrCode(row);
}

async function findRemoteInstanceByName(name) {
  const result = await evolutionRequest('/instance/all');
  const list = Array.isArray(result?.data) ? result.data : [];
  return list.find((item) => item?.name === name) || null;
}

async function createManagedInstance(db) {
  try {
    await reserveManagedInstance(db);
  } catch (error) {
    if (String(error.message || '').includes('UNIQUE') || String(error.message || '').includes('PRIMARY KEY')) {
      const conflict = new Error('A instância WhatsApp única da aplicação já existe.');
      conflict.status = 409;
      throw conflict;
    }
    throw error;
  }
  try {
    let remote;
    try {
      const result = await evolutionRequest('/instance/create', {
        method: 'POST',
        body: JSON.stringify({ name: MANAGED_INSTANCE_NAME, token: crypto.randomUUID() })
      });
      remote = result?.data;
    } catch (error) {
      // A instância já existe na Evolution Go (ex.: o SQLite foi recriado): reaproveita.
      if (!/already exists/i.test(String(error.message))) throw error;
      remote = await findRemoteInstanceByName(MANAGED_INSTANCE_NAME);
      if (!remote) throw error;
    }
    if (!remote?.id || !remote?.token) throw new Error('A Evolution Go não devolveu o id e o token da instância.');
    await saveManagedInstanceCredentials(db, remote.id, remote.token);
    const qrcode = await startAndGetQr({ name: MANAGED_INSTANCE_NAME, instanceId: remote.id, token: remote.token });
    await updateManagedInstance(db, 'created');
    return { name: MANAGED_INSTANCE_NAME, status: 'created', qrcode };
  } catch (error) {
    await removeManagedInstance(db);
    throw error;
  }
}

async function getManagedInstanceStatus(db) {
  const row = await getManagedInstance(db);
  if (!row || !row.token) {
    if (row && row.status !== 'creating') await removeManagedInstance(db);
    return { exists: false, name: null, status: 'not_created', qrcode: null };
  }
  try {
    const result = await instanceRequest(row, '/instance/status');
    const data = result?.data || {};
    let status;
    let qrcode = null;
    if (isLoggedIn(data)) {
      status = isConnected(data) ? 'open' : 'connecting';
    } else {
      // Sem sessão: (re)inicia o cliente se estiver parado e devolve o QR para leitura.
      qrcode = isConnected(data) ? await fetchQrCode(row) : await startAndGetQr(row);
      status = 'created';
    }
    await updateManagedInstance(db, status);
    return { exists: true, name: row.name, status, qrcode };
  } catch (error) {
    // 401 = token desconhecido: a instância foi apagada direto na Evolution Go.
    if (error.status === 401 || error.status === 404) {
      await removeManagedInstance(db);
      return { exists: false, name: null, status: 'not_created', qrcode: null };
    }
    throw error;
  }
}

async function deleteManagedInstance(db) {
  const row = await getManagedInstance(db);
  if (!row) return { ok: true, deleted: false };
  if (row.instanceId) {
    try {
      await evolutionRequest(`/instance/delete/${encodeURIComponent(row.instanceId)}`, { method: 'DELETE' });
    } catch (error) {
      if (error.status !== 404 && !/not found/i.test(String(error.message))) throw error;
    }
  }
  await removeManagedInstance(db);
  return { ok: true, deleted: true };
}

// Evita reenviar a mesma confirmação em sequência (duplo clique, atendente
// repetindo o envio). Mensagens repetidas para a mesma pessoa aumentam o
// risco de denúncia/bloqueio.
async function findRecentSuccessfulSend(db, evento, reserva, minutes = 10) {
  if (!reserva) return null;
  return dbGet(db, `SELECT id, created_at AS createdAt FROM whatsapp_send_log
    WHERE status = 'success' AND evento = ? AND reserva = ? AND created_at >= datetime('now', ?)
    ORDER BY id DESC LIMIT 1`, [String(evento || ''), String(reserva), `-${Number(minutes) || 10} minutes`]);
}

function dbAll(db, sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows || [])));
}

// Primeira subida com a tabela de templates: o template atual de cada evento
// (o que estava salvo em whatsapp_settings) vira o primeiro, seguido das
// variações. Todos terminam com o convite para responder OK.
async function seedWhatsAppTemplates(db) {
  const count = await dbGet(db, 'SELECT COUNT(*) AS total FROM whatsapp_templates');
  if (Number(count?.total || 0) > 0) return;
  const row = await dbGet(db, 'SELECT template_natal, template_anonovo FROM whatsapp_settings WHERE id = 1');
  const current = { natal: row?.template_natal || DEFAULT_TEMPLATES.natal, anonovo: row?.template_anonovo || DEFAULT_TEMPLATES.anonovo };
  for (const evento of ['natal', 'anonovo']) {
    const list = [current[evento], ...TEMPLATE_VARIATIONS[evento]].map(withClosingLine);
    for (const [ordem, conteudo] of list.entries()) {
      await dbRun(db, 'INSERT INTO whatsapp_templates (evento, ordem, conteudo) VALUES (?, ?, ?)', [evento, ordem, conteudo]);
    }
  }
}

async function getWhatsAppTemplates(db) {
  const rows = await dbAll(db, 'SELECT evento, conteudo FROM whatsapp_templates ORDER BY evento, ordem, id');
  const templates = { natal: [], anonovo: [] };
  rows.forEach((row) => { if (templates[row.evento]) templates[row.evento].push(row.conteudo); });
  return templates;
}

async function getWhatsAppSettings(db) {
  const row = await dbGet(db, 'SELECT * FROM whatsapp_settings WHERE id = 1');
  const templates = await getWhatsAppTemplates(db);
  const voucher = {};
  for (const [evento, [tituloCol, mensagemCol]] of Object.entries(VOUCHER_COLUMNS)) {
    voucher[evento] = { titulo: row?.[tituloCol] || DEFAULT_VOUCHER_TEXTS[evento].titulo, mensagem: row?.[mensagemCol] || DEFAULT_VOUCHER_TEXTS[evento].mensagem };
  }
  return {
    action: row?.action || 'print',
    voucher,
    templates: {
      natal: templates.natal.length ? templates.natal : [withClosingLine(DEFAULT_TEMPLATES.natal)],
      anonovo: templates.anonovo.length ? templates.anonovo : [withClosingLine(DEFAULT_TEMPLATES.anonovo)]
    }
  };
}

function normalizeTemplateList(value, label) {
  const list = (Array.isArray(value) ? value : [value]).map((item) => String(item || '').trim()).filter(Boolean);
  if (!list.length) throw new Error(`Informe ao menos um template de ${label}.`);
  if (list.length > MAX_TEMPLATES_PER_EVENT) throw new Error(`Use no máximo ${MAX_TEMPLATES_PER_EVENT} templates de ${label}.`);
  if (list.some((item) => item.length > 2000)) throw new Error(`Cada template de ${label} deve ter até 2000 caracteres.`);
  return list;
}

async function createWhatsAppSendLog(db, input = {}) {
  const result = await dbRun(db, `INSERT INTO whatsapp_send_log
    (evento, hospede, telefone, reserva, status, detalhe)
    VALUES (?, ?, ?, ?, 'pending', 'Envio em andamento.')`, [
    String(input.evento || 'desconhecido').slice(0, 30),
    String(input.hospede || '').slice(0, 200),
    String(input.telefone || '').slice(0, 40),
    String(input.reserva || '').slice(0, 80)
  ]);
  return result.lastID;
}

async function updateWhatsAppSendLog(db, id, status, detalhe, messageId = null) {
  await dbRun(db, `UPDATE whatsapp_send_log
    SET status = ?, detalhe = ?, message_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?`, [status, String(detalhe || '').slice(0, 500), messageId ? String(messageId).slice(0, 200) : null, id]);
}

async function listWhatsAppSendLogs(db, page = 1, limit = 20) {
  const safePage = Math.max(Number.parseInt(page, 10) || 1, 1);
  const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 100);
  const offset = (safePage - 1) * safeLimit;
  const [count, data] = await Promise.all([
    dbGet(db, 'SELECT COUNT(*) AS total FROM whatsapp_send_log'),
    new Promise((resolve, reject) => db.all(
      `SELECT id, evento, hospede, telefone, reserva, status, detalhe, message_id AS messageId, created_at AS createdAt
         FROM whatsapp_send_log ORDER BY id DESC LIMIT ? OFFSET ?`,
      [safeLimit, offset],
      (error, rows) => error ? reject(error) : resolve(rows || [])
    ))
  ]);
  const total = Number(count?.total || 0);
  return { data, pagination: { page: safePage, pageSize: safeLimit, total, totalPages: Math.ceil(total / safeLimit) } };
}

async function saveWhatsAppSettings(db, input = {}) {
  const action = ['print', 'send', 'both'].includes(input.action) ? input.action : null;
  if (!action) throw new Error('Ação inválida. Use print, send ou both.');
  const templates = input.templates || {};
  const lists = { natal: normalizeTemplateList(templates.natal, 'Natal'), anonovo: normalizeTemplateList(templates.anonovo, 'Ano-Novo') };
  // Voucher é opcional no payload (telas antigas não mandam): mantém o que está salvo.
  const current = await getWhatsAppSettings(db);
  const voucher = {};
  for (const evento of ['natal', 'anonovo']) {
    const label = evento === 'natal' ? 'Natal' : 'Ano-Novo';
    const titulo = String(input.voucher?.[evento]?.titulo ?? current.voucher[evento].titulo).trim();
    const mensagem = String(input.voucher?.[evento]?.mensagem ?? current.voucher[evento].mensagem).trim();
    if (!titulo || titulo.length > 120) throw new Error(`Informe o título do voucher de ${label} com até 120 caracteres.`);
    if (mensagem.length > 1000) throw new Error(`A mensagem do voucher de ${label} deve ter até 1000 caracteres.`);
    voucher[evento] = { titulo, mensagem };
  }
  await dbRun(db, 'BEGIN TRANSACTION');
  try {
    await dbRun(db, `UPDATE whatsapp_settings SET voucher_natal_titulo = ?, voucher_natal_mensagem = ?, voucher_anonovo_titulo = ?, voucher_anonovo_mensagem = ? WHERE id = 1`,
      [voucher.natal.titulo, voucher.natal.mensagem, voucher.anonovo.titulo, voucher.anonovo.mensagem]);
    // As colunas antigas guardam o primeiro template, por compatibilidade.
    await dbRun(db, `UPDATE whatsapp_settings SET action = ?, template_natal = ?, template_anonovo = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`,
      [action, lists.natal[0], lists.anonovo[0]]);
    await dbRun(db, 'DELETE FROM whatsapp_templates');
    for (const evento of ['natal', 'anonovo']) {
      for (const [ordem, conteudo] of lists[evento].entries()) {
        await dbRun(db, 'INSERT INTO whatsapp_templates (evento, ordem, conteudo) VALUES (?, ?, ?)', [evento, ordem, conteudo]);
      }
    }
    await dbRun(db, 'COMMIT');
  } catch (error) {
    await dbRun(db, 'ROLLBACK').catch(() => {});
    throw error;
  }
  return getWhatsAppSettings(db);
}

module.exports = { DEFAULT_TEMPLATES, DEFAULT_VOUCHER_TEXTS, TEMPLATE_VARIATIONS, CLOSING_LINE, withClosingLine, pickTemplateIndex, getWhatsAppTemplates, MANAGED_INSTANCE_NAME, normalizePhone, renderTemplate, buildVoucherText, sendEvolutionMessage, checkWhatsAppNumber, typingDelayMs, enqueueSend, messageIdFrom, findRecentSuccessfulSend, initWhatsApp, getWhatsAppSettings, saveWhatsAppSettings, createWhatsAppSendLog, updateWhatsAppSendLog, listWhatsAppSendLogs, getEvolutionConfig, evolutionRequest, getManagedInstance, createManagedInstance, getManagedInstanceStatus, deleteManagedInstance };
