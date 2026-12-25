const express = require('express');
const { modoLocal, getLocal } = require('../config/local');
const { exigirChaveIntegracao } = require('../middleware/chaveIntegracao');
const { erro } = require('../services/automarcacao-config');
const { cargaHospedes, cargaUhs, cargaMesas, pendentes, confirmar } = require('../services/integracao');

// Endereços do Enosis em modo local usados pelas automações do n8n (docs/n8n)
const router = express.Router();

router.use((req, res, next) => {
  if (!modoLocal()) return res.status(404).json({ error: 'Integração desligada: defina MODO_LOCAL=1.' });
  next();
}, exigirChaveIntegracao);

const tratar = (fn) => async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await fn(req));
  } catch (e) {
    if (!e.status) console.error('Erro na integração:', e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Falha na integração.', code: e.status ? e.code : undefined });
  }
};

const CARGAS = { hospedes: cargaHospedes, uhs: cargaUhs, mesas: cargaMesas };

router.get('/inicio', tratar(async () => ({ inicio: Date.now() })));
router.post('/carga/:tipo', tratar((req) => {
  if (!Object.hasOwn(CARGAS, req.params.tipo)) throw erro(404, 'Tipo de carga desconhecido.', 'NAO_ENCONTRADO');
  return CARGAS[req.params.tipo](getLocal(), req.body);
}));
router.get('/pendentes', tratar(() => pendentes(getLocal())));
router.post('/confirmar', tratar((req) => confirmar(getLocal(), req.body)));

module.exports = router;
