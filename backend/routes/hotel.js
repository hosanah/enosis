const express = require('express');
const { modoLocal } = require('../config/local');
const { getOracle, isOracleReady } = require('../config/oracle');
const { exigirChaveIntegracao } = require('../middleware/chaveIntegracao');
const { erro } = require('../services/automarcacao-config');
const { lerHospedes, lerMesas, lerUhs, gravarCadeiras } = require('../services/hotel-oracle');

// API do Oracle para o n8n, atendida pelo backend que roda no hotel (docs/n8n).
// O outro lado, no servidor da internet, é routes/integracao.js.
const router = express.Router();

router.use((req, res, next) => {
  if (modoLocal()) return res.status(404).json({ error: 'Este servidor está em modo local e não acessa o Oracle.' });
  next();
}, exigirChaveIntegracao);

const tratar = (fn) => async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    if (!isOracleReady()) throw erro(503, 'Sem conexão com o Oracle no momento.', 'INDISPONIVEL');
    res.json(await fn(getOracle(), req));
  } catch (e) {
    if (!e.status) console.error('Erro na API do Oracle para o n8n:', e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Falha ao consultar o Oracle. Veja o log do backend.' });
  }
};

router.get('/hospedes', tratar((db, req) => {
  const dias = Number(req.query.dias ?? 15);
  if (!Number.isInteger(dias) || dias < 1 || dias > 90) throw erro(400, '"dias" deve ser de 1 a 90.', 'DADOS_INVALIDOS');
  return lerHospedes(db, dias);
}));
router.get('/mesas', tratar((db) => lerMesas(db)));
router.get('/uhs', tratar((db) => lerUhs(db)));
router.post('/gravar', tratar((db, req) => gravarCadeiras(db, req.body)));

module.exports = router;
