const crypto = require('crypto');

const TAMANHO_MINIMO = 24;
const hash = (v) => crypto.createHash('sha256').update(String(v)).digest();

// Chave das automações do n8n (INTEGRACAO_CHAVE). Não é a API_KEY, que vai no código da tela e não protege nada.
function exigirChaveIntegracao(req, res, next) {
  const esperada = process.env.INTEGRACAO_CHAVE || '';
  if (esperada.length < TAMANHO_MINIMO) {
    return res.status(503).json({ error: `Defina INTEGRACAO_CHAVE com pelo menos ${TAMANHO_MINIMO} caracteres.` });
  }
  if (!crypto.timingSafeEqual(hash(req.get('x-integracao-chave') || ''), hash(esperada))) {
    return res.status(401).json({ error: 'Chave de integração inválida.' });
  }
  next();
}

module.exports = { exigirChaveIntegracao };
