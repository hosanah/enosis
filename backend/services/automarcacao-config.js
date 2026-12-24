const { normalizePhone } = require('./whatsapp');

// Configuração da automarcação por evento (SQLite). Começa desligada.
const EVENTOS = ['natal', 'anonovo'];
const DATA_PADRAO = { natal: '12-24', anonovo: '12-31' };

const DIRETRIZES_PADRAO = [
  {
    titulo: 'Como funciona a marcação',
    texto: [
      'Você marca lugares na mesa, não a mesa inteira.',
      'Os lugares que sobram podem ser usados por outras famílias.',
      'Cada reserva pode fazer uma marcação, com até o número de hóspedes da reserva.',
      'Se o seu grupo não couber em uma mesa, fale com o atendente.',
      'Para trocar ou cancelar, fale com o atendente.'
    ].join('\n')
  }
];

function erro(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

function validarEvento(evento) {
  if (!EVENTOS.includes(evento)) throw erro(404, 'Evento inválido.', 'EVENTO_INVALIDO');
  return evento;
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => db.run(sql, params, (err) => (err ? reject(err) : resolve())));
}

async function initAutomarcacao(db, agora = new Date()) {
  await run(db, `CREATE TABLE IF NOT EXISTS automarcacao_config (
    evento TEXT PRIMARY KEY,
    ativa INTEGER NOT NULL DEFAULT 0,
    data_evento TEXT NOT NULL,
    prazo TEXT,
    whatsapp TEXT,
    diretrizes TEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  // Registro de quem marcou sozinho e aceitou as diretrizes
  await run(db, `CREATE TABLE IF NOT EXISTS automarcacao_registros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    evento TEXT NOT NULL,
    idreservasfront INTEGER NOT NULL,
    numreserva TEXT,
    coduh TEXT,
    nummesa TEXT NOT NULL,
    quantidade INTEGER NOT NULL,
    diretrizes TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  for (const evento of EVENTOS) {
    await run(db, 'INSERT OR IGNORE INTO automarcacao_config (evento, data_evento, diretrizes) VALUES (?, ?, ?)',
      [evento, `${agora.getFullYear()}-${DATA_PADRAO[evento]}`, JSON.stringify(DIRETRIZES_PADRAO)]);
  }
}

async function getConfig(db, evento) {
  validarEvento(evento);
  const { rows } = await db.query('SELECT * FROM automarcacao_config WHERE evento = ?', [evento]);
  const row = rows[0];
  if (!row) throw erro(500, 'Automarcação não inicializada.');
  return {
    evento,
    ativa: !!row.ativa,
    dataEvento: row.data_evento,
    prazo: row.prazo || '',
    whatsapp: row.whatsapp || '',
    diretrizes: JSON.parse(row.diretrizes)
  };
}

function dataValida(valor) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const d = new Date(`${valor}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valor;
}

// O prazo é digitado no horário do hotel (Pernambuco, UTC-3, sem horário de verão)
function prazoEmMs(prazo) {
  return prazo ? Date.parse(`${prazo}:00-03:00`) : null;
}

function situacao(config, agora = Date.now()) {
  if (!config.ativa) return 'desligada';
  // Sem prazo definido, encerra no fim do dia do evento
  const limite = prazoEmMs(config.prazo || `${config.dataEvento}T23:59`);
  return agora > limite ? 'encerrada' : 'aberta';
}

async function saveConfig(db, evento, input = {}) {
  validarEvento(evento);
  const dataEvento = String(input.dataEvento || '').trim();
  const prazo = String(input.prazo || '').trim();
  const telefone = String(input.whatsapp || '').trim();
  const ativa = input.ativa === true;
  if (!dataValida(dataEvento)) throw erro(400, 'Informe a data do evento.');
  if (prazo && (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(prazo) || !dataValida(prazo.slice(0, 10)))) {
    throw erro(400, 'Prazo inválido.');
  }
  if (!Array.isArray(input.diretrizes) || input.diretrizes.length > 20) throw erro(400, 'Envie até 20 diretrizes.');
  const diretrizes = input.diretrizes.map((d) => ({
    titulo: String(d?.titulo || '').trim(),
    texto: String(d?.texto || '').trim()
  }));
  for (const d of diretrizes) {
    if (!d.titulo || d.titulo.length > 120) throw erro(400, 'Cada diretriz precisa de um título com até 120 caracteres.');
    if (!d.texto || d.texto.length > 5000) throw erro(400, `Escreva o texto da diretriz "${d.titulo}" (até 5000 caracteres).`);
  }
  let whatsapp = '';
  if (telefone) {
    try { whatsapp = `+${normalizePhone(telefone)}`; } catch (e) { throw erro(400, e.message); }
  }
  if (ativa && !whatsapp) throw erro(400, 'Informe o WhatsApp do atendente antes de ligar a automarcação.');
  if (ativa && !diretrizes.length) throw erro(400, 'Cadastre ao menos uma diretriz antes de ligar a automarcação.');
  await run(db, `UPDATE automarcacao_config SET ativa = ?, data_evento = ?, prazo = ?, whatsapp = ?, diretrizes = ?,
    updated_at = CURRENT_TIMESTAMP WHERE evento = ?`,
    [ativa ? 1 : 0, dataEvento, prazo || null, whatsapp || null, JSON.stringify(diretrizes), evento]);
  return getConfig(db, evento);
}

async function registrarMarcacao(db, r) {
  await run(db, `INSERT INTO automarcacao_registros (evento, idreservasfront, numreserva, coduh, nummesa, quantidade, diretrizes)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [r.evento, r.idreservasfront, r.numreserva, r.coduh, String(r.nummesa), r.quantidade, JSON.stringify(r.diretrizes)]);
}

async function listarRegistros(db, evento, limite = 200) {
  validarEvento(evento);
  const { rows } = await db.query(`SELECT id, numreserva, coduh, nummesa, quantidade, created_at FROM automarcacao_registros
    WHERE evento = ? ORDER BY id DESC LIMIT ?`, [evento, limite]);
  return rows.map((r) => ({ ...r, created_at: `${String(r.created_at).replace(' ', 'T')}Z` }));
}

module.exports = { EVENTOS, erro, validarEvento, initAutomarcacao, getConfig, saveConfig, situacao, dataValida, registrarMarcacao, listarRegistros };
