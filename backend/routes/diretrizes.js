const express = require('express');
const router = express.Router();
const { getAuthDb } = require('../config/authdb');
const { seedDiretrizes } = require('../config/diretrizes.seed');

// Lista diretrizes; cria as que faltarem com o valor padrão
router.get('/', async (req, res) => {
  try {
    const db = getAuthDb();
    // Garante que existam somente as diretrizes fixas (config/diretrizes.seed.js)
    await seedDiretrizes(db);

    const refreshed = await new Promise((resolve, reject) => {
      db.all('SELECT code, nome, descricao, valor, habilitado FROM diretrizes ORDER BY nome', [], (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      });
    });
    res.json({ data: refreshed });
  } catch (err) {
    console.error('Erro ao listar diretrizes:', err);
    res.status(500).json({ error: 'Falha ao listar diretrizes.' });
  }
});

// Atualiza somente habilitado
router.patch('/:code', async (req, res) => {
  try {
    const { code } = req.params;
    const { habilitado } = req.body || {};
    if (typeof habilitado !== 'boolean') {
      return res.status(400).json({ error: 'Campo habilitado é obrigatório e deve ser booleano.' });
    }
    const db = getAuthDb();

    const exists = await new Promise((resolve, reject) => {
      db.get('SELECT code FROM diretrizes WHERE code = ?', [code], (err, row) => {
        if (err) return reject(err);
        resolve(!!row);
      });
    });
    if (!exists) return res.status(404).json({ error: 'Diretriz não encontrada.' });

    await new Promise((resolve, reject) => {
      db.run('UPDATE diretrizes SET habilitado = ?, updated_at = CURRENT_TIMESTAMP WHERE code = ?', [habilitado ? 1 : 0, code], (err) => {
        if (err) return reject(err);
        resolve();
      });
    });

    const updated = await new Promise((resolve, reject) => {
      db.get('SELECT code, nome, descricao, valor, habilitado FROM diretrizes WHERE code = ?', [code], (err, row) => {
        if (err) return reject(err);
        resolve(row);
      });
    });
    res.json({ data: updated });
  } catch (err) {
    console.error('Erro ao atualizar diretriz:', err);
    res.status(500).json({ error: 'Falha ao atualizar diretriz.' });
  }
});

module.exports = router;

