const test = require('node:test');
const assert = require('node:assert/strict');
const { statusDaMesa } = require('../routes/mapa-publico');

test('classifica a mesa como livre, parcial ou marcada', () => {
  assert.equal(statusDaMesa(0, 8), 'livre');
  assert.equal(statusDaMesa(3, 8), 'parcial');
  assert.equal(statusDaMesa(8, 8), 'marcada');
  assert.equal(statusDaMesa(9, 8), 'marcada');
});
