const express = require('express');
const { getAuthDb } = require('../config/authdb');
const { getConfig, saveConfig, listarRegistros } = require('../services/automarcacao-config');

// Configuração da automarcação (usuários do sistema)
const router = express.Router();

const tratar = (fn) => async (req, res) => {
  try {
    res.json({ data: await fn(req) });
  } catch (e) {
    if (!e.status) console.error('Erro na configuração da automarcação:', e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Falha na configuração da automarcação.' });
  }
};

router.get('/:evento/config', tratar((req) => getConfig(getAuthDb(), req.params.evento)));
router.put('/:evento/config', tratar((req) => saveConfig(getAuthDb(), req.params.evento, req.body)));
router.get('/:evento/registros', tratar((req) => listarRegistros(getAuthDb(), req.params.evento)));

module.exports = router;
