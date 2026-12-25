const crypto = require('crypto');
const express = require('express');
const { modoLocal, getLocal } = require('../config/local');
const { erro } = require('../services/automarcacao-config');
const { cargaHospedes, cargaUhs, cargaMesas, pendentes, confirmar } = require('../services/integracao');

// Endereços usados pelas automações do n8n (docs/n8n). Têm chave própria, INTEGRACAO_CHAVE: a API_KEY
// vai no código da tela e não protege nada.
const router = express.Router();
const TAMANHO_MINIMO = 24;
const hash = (v) => crypto.createHash('sha256').update(String(v)).digest();

router.use((req, res, next) => {
  if (!modoLocal()) return res.status(404).json({ error: 'Integração desligada: defina MODO_LOCAL=1.' });
  const esperada = process.env.INTEGRACAO_CHAVE || '';
  if (esperada.length < TAMANHO_MINIMO) {
    return res.status(503).json({ error: `Defina INTEGRACAO_CHAVE com pelo menos ${TAMANHO_MINIMO} caracteres.` });
  }
  if (!crypto.timingSafeEqual(hash(req.get('x-integracao-chave') || ''), hash(esperada))) {
    return res.status(401).json({ error: 'Chave de integração inválida.' });
  }
  next();
});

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
