const express = require('express');
const router = express.Router();
const { getOracle } = require('../config/oracle');

// Tabelas de mesas por evento. Só expõe número, ocupação e capacidade (sem dados de hóspedes).
const TABELAS = {
  anonovo: { mesa: 'CM.ENOMARCACAOMESAANO', item: 'CM.ENOMARCACAOITEMANO' },
  natal: { mesa: 'CM.ENOMARCACAOMESA', item: 'CM.ENOMARCACAOITEM' }
};

function statusDaMesa(ocupados, total) {
  if (!ocupados || ocupados <= 0) return 'livre';
  if (total && ocupados < total) return 'parcial';
  return 'marcada';
}

// Aceita NUMMESA numérico ou texto ("001", "Mesa 12") e devolve só o número
function numeroDaMesa(valor) {
  if (typeof valor === 'number') return valor;
  const digitos = String(valor ?? '').match(/\d+/);
  return digitos ? Number(digitos[0]) : null;
}

// GET /publico/mapa-mesas/:evento - ocupação das mesas para o mapa público
router.get('/mapa-mesas/:evento', async (req, res) => {
  const tabelas = TABELAS[req.params.evento];
  if (!tabelas) return res.status(404).json({ error: 'Evento inválido.' });
  try {
    const sql = `
      SELECT EM.NUMMESA,
             (SELECT COUNT(EI.IDMARCACAOITEM)
                FROM ${tabelas.item} EI
               WHERE EM.IDMARCACAOMESA = EI.IDMARCACAOMESA
                 AND EI.STATUS = 1) OCUPADOS,
             EM.QUANTIDADE QUANTIDADETOTAL
        FROM ${tabelas.mesa} EM`;
    const { rows } = await getOracle().query(sql, []);
    const data = (rows || []).map((r) => {
      const nummesa = numeroDaMesa(r.NUMMESA ?? r.nummesa);
      const ocupados = Number(r.OCUPADOS ?? r.ocupados ?? 0);
      const quantidadetotal = Number(r.QUANTIDADETOTAL ?? r.quantidadetotal ?? 0);
      return { nummesa, ocupados, quantidadetotal, status: statusDaMesa(ocupados, quantidadetotal) };
    });
    res.set('Cache-Control', 'no-store');
    res.json({ data, atualizadoEm: new Date().toISOString() });
  } catch (err) {
    console.error('Erro ao buscar mapa de mesas:', err);
    res.status(500).json({ error: 'Falha ao consultar mesas.' });
  }
});

module.exports = router;
module.exports.statusDaMesa = statusDaMesa;
module.exports.numeroDaMesa = numeroDaMesa;
