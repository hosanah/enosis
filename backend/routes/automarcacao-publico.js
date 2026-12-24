const express = require('express');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const oracle = require('../config/oracle');
const { getAuthDb } = require('../config/authdb');
const { erro, getConfig, situacao, dataValida, registrarMarcacao } = require('../services/automarcacao-config');
const { identificar, buscarReservaPorId, buscarMarcacoes, consultarMesas, marcar } = require('../services/automarcacao');
const { ocupacaoComCache, numeroDaMesa, _cache } = require('./mapa-publico');

// Automarcação do hóspede (sem login). O hóspede se identifica e recebe um token
// curto, que só serve para marcar a mesa da própria reserva neste evento.
const router = express.Router();
const TOKEN_MINUTOS = 30;
const num = (nome, padrao) => Number(process.env[nome]) || padrao;

// Hóspedes no Wi-Fi do hotel saem pelo mesmo IP, então os limites são por IP mas folgados
const limitar = (max, extra) => rateLimit({
  windowMs: 15 * 60 * 1000,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Muitas tentativas. Aguarde 15 minutos ou fale com o atendente.', code: 'MUITAS_TENTATIVAS' },
  ...extra
});
const limiteErros = limitar(num('AUTOMARCACAO_MAX_ERROS', 30), { skipSuccessfulRequests: true });
const limiteTotal = limitar(num('AUTOMARCACAO_MAX_IDENTIFICACOES', 150));

// Segredo derivado: este token nunca vale como login do sistema, e vice-versa
function segredo() {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET não configurado');
  return `${process.env.JWT_SECRET}:automarcacao`;
}

function tratar(fn) {
  return async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json({ data: await fn(req) });
    } catch (e) {
      if (!e.status) console.error('Erro na automarcação:', e);
      res.status(e.status || 500).json({
        error: e.status ? e.message : 'Não foi possível concluir agora. Tente de novo em instantes ou fale com o atendente.',
        code: e.code && e.status ? e.code : 'ERRO_INTERNO'
      });
    }
  };
}

async function configAberta(evento) {
  const config = await getConfig(getAuthDb(), evento);
  const estado = situacao(config);
  if (estado !== 'aberta') {
    throw erro(403, estado === 'encerrada' ? 'O prazo para marcar pela internet terminou. Fale com o atendente.' : 'A marcação pela internet não está disponível.', 'FECHADA');
  }
  if (!oracle.isOracleReady()) throw erro(503, 'Sistema indisponível no momento. Tente de novo em instantes.', 'INDISPONIVEL');
  return config;
}

function lerIdentificacao(body = {}) {
  const texto = (v) => String(v ?? '').trim().toUpperCase();
  if (texto(body.numreserva)) {
    const numreserva = texto(body.numreserva);
    if (!/^[0-9A-Z/.-]{1,20}$/.test(numreserva)) throw erro(400, 'Número de reserva inválido.', 'DADOS_INVALIDOS');
    return { numreserva };
  }
  const apartamento = texto(body.apartamento);
  const checkin = texto(body.checkin);
  const checkout = texto(body.checkout);
  if (!/^[0-9A-Z /.-]{1,20}$/.test(apartamento) || !dataValida(checkin) || !dataValida(checkout)) {
    throw erro(400, 'Informe o número da reserva, ou o apartamento com as datas de check-in e check-out.', 'DADOS_INVALIDOS');
  }
  return { apartamento, checkin, checkout };
}

// GET /publico/automarcacao/:evento - situação, atendente e diretrizes
router.get('/:evento', tratar(async (req) => {
  const config = await getConfig(getAuthDb(), req.params.evento);
  const estado = situacao(config);
  return {
    situacao: estado,
    dataEvento: config.dataEvento,
    whatsapp: estado === 'desligada' ? '' : config.whatsapp.replace(/\D/g, ''),
    diretrizes: estado === 'aberta' ? config.diretrizes : []
  };
}));

// GET /publico/automarcacao/:evento/mesas - lugares livres por mesa, sem dados de hóspedes
router.get('/:evento/mesas', tratar(async (req) => {
  const { evento } = req.params;
  await configAberta(evento);
  const { data } = await ocupacaoComCache(`automarcacao:${evento}`, null, () => consultarMesas(oracle.getOracle(), evento));
  return data.map((m) => ({ ...m, nummesa: numeroDaMesa(m.nummesa) }));
}));

// POST /publico/automarcacao/:evento/identificar
router.post('/:evento/identificar', limiteTotal, limiteErros, tratar(async (req) => {
  const { evento } = req.params;
  const config = await configAberta(evento);
  const db = oracle.getOracle();
  const reserva = await identificar(db, lerIdentificacao(req.body), config.dataEvento);
  const marcacoes = await buscarMarcacoes((sql, p) => db.query(sql, p), evento, reserva.idreservasfront);
  const { idreservasfront, ...publico } = reserva;
  return {
    token: jwt.sign({ evento, reserva: idreservasfront }, segredo(), { expiresIn: `${TOKEN_MINUTOS}m` }),
    reserva: publico,
    marcacoes: marcacoes.map((m) => ({ ...m, nummesa: numeroDaMesa(m.nummesa) }))
  };
}));

// POST /publico/automarcacao/:evento/marcar
router.post('/:evento/marcar', tratar(async (req) => {
  const { evento } = req.params;
  const config = await configAberta(evento);
  const body = req.body || {};
  let sessao;
  try {
    sessao = jwt.verify(String(body.token || ''), segredo());
  } catch (_) {
    throw erro(401, 'Sua sessão expirou. Identifique-se de novo.', 'SESSAO_EXPIRADA');
  }
  if (sessao.evento !== evento) throw erro(401, 'Identifique-se de novo.', 'SESSAO_EXPIRADA');
  if (body.aceite !== true) throw erro(400, 'É preciso concordar com as diretrizes.', 'SEM_ACEITE');
  const quantidade = body.quantidade;
  const idmarcacaomesa = body.mesa;
  if (!Number.isInteger(quantidade) || quantidade < 1 || !Number.isInteger(idmarcacaomesa) || idmarcacaomesa < 1) {
    throw erro(400, 'Mesa ou quantidade inválida.', 'DADOS_INVALIDOS');
  }

  const db = oracle.getOracle();
  const reserva = await buscarReservaPorId(db, sessao.reserva, config.dataEvento);
  try {
    const marcada = await marcar(db, evento, reserva, { idmarcacaomesa, quantidade });
    const nummesa = numeroDaMesa(marcada.nummesa);
    try {
      await registrarMarcacao(getAuthDb(), { ...reserva, evento, nummesa, quantidade, diretrizes: config.diretrizes });
    } catch (e) {
      // A mesa já está gravada no Oracle; falhar aqui não pode virar erro para o hóspede
      console.error('Automarcação gravada, mas sem registro do aceite:', e.message);
    }
    return { nummesa, quantidade };
  } finally {
    // Próxima consulta do mapa já mostra os lugares atualizados
    const c = _cache.get(`automarcacao:${evento}`);
    if (c) c.expiraEm = 0;
  }
}));

module.exports = router;
