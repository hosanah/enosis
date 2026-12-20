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

// Cache compartilhado entre todas as telas abertas: o Oracle recebe no máximo
// uma consulta por evento a cada CACHE_MS, não importa quantos clientes façam polling.
const CACHE_MS = Number(process.env.MAPA_MESAS_CACHE_MS) || 5000;
// Consulta do mapa nunca segura uma conexão do pool por mais que isso
const CALL_TIMEOUT_MS = Number(process.env.MAPA_MESAS_CALL_TIMEOUT_MS) || 10000;
const cache = new Map(); // evento -> { data, atualizadoEm, expiraEm, promessa }

async function consultarOcupacao(tabelas) {
  const sql = `
    SELECT EM.NUMMESA,
           EM.QUANTIDADE QUANTIDADETOTAL,
           NVL(OC.OCUPADOS, 0) OCUPADOS
      FROM ${tabelas.mesa} EM
      LEFT JOIN (SELECT EI.IDMARCACAOMESA, COUNT(*) OCUPADOS
                   FROM ${tabelas.item} EI
                  WHERE EI.STATUS = 1
                  GROUP BY EI.IDMARCACAOMESA) OC
        ON OC.IDMARCACAOMESA = EM.IDMARCACAOMESA`;
  const { rows } = await getOracle().query(sql, [], { callTimeout: CALL_TIMEOUT_MS });
  return (rows || []).map((r) => {
    const nummesa = numeroDaMesa(r.NUMMESA ?? r.nummesa);
    const ocupados = Number(r.OCUPADOS ?? r.ocupados ?? 0);
    const quantidadetotal = Number(r.QUANTIDADETOTAL ?? r.quantidadetotal ?? 0);
    return { nummesa, ocupados, quantidadetotal, status: statusDaMesa(ocupados, quantidadetotal) };
  });
}

async function ocupacaoComCache(evento, tabelas, consultar = consultarOcupacao) {
  const agora = Date.now();
  const atual = cache.get(evento);
  if (atual && atual.data && atual.expiraEm > agora) return atual;
  // Já tem consulta em andamento: todos esperam a mesma
  if (atual && atual.promessa) return atual.promessa;

  const promessa = consultar(tabelas)
    .then((data) => {
      const entrada = { data, atualizadoEm: new Date().toISOString(), expiraEm: Date.now() + CACHE_MS };
      cache.set(evento, entrada);
      return entrada;
    })
    .catch((err) => {
      // Se o Oracle falhar, devolve o último resultado conhecido em vez de erro
      const anterior = cache.get(evento);
      cache.set(evento, { ...anterior, promessa: null });
      if (anterior && anterior.data) {
        console.error('Mapa de mesas: usando dados anteriores, falha no Oracle:', err.message);
        return { ...anterior, promessa: null };
      }
      throw err;
    });
  cache.set(evento, { ...(atual || {}), promessa });
  return promessa;
}

// GET /publico/mapa-mesas/:evento - ocupação das mesas para o mapa público
router.get('/mapa-mesas/:evento', async (req, res) => {
  const evento = req.params.evento;
  const tabelas = TABELAS[evento];
  if (!tabelas) return res.status(404).json({ error: 'Evento inválido.' });
  try {
    const { data, atualizadoEm } = await ocupacaoComCache(evento, tabelas);
    res.set('Cache-Control', 'no-store');
    res.json({ data, atualizadoEm });
  } catch (err) {
    console.error('Erro ao buscar mapa de mesas:', err);
    res.status(500).json({ error: 'Falha ao consultar mesas.' });
  }
});

module.exports = router;
module.exports.statusDaMesa = statusDaMesa;
module.exports.numeroDaMesa = numeroDaMesa;
module.exports.ocupacaoComCache = ocupacaoComCache;
module.exports._cache = cache;
