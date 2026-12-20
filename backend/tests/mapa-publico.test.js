const test = require('node:test');
const assert = require('node:assert/strict');
const { statusDaMesa, numeroDaMesa, ocupacaoComCache, _cache } = require('../routes/mapa-publico');

test('classifica a mesa como livre, parcial ou marcada', () => {
  assert.equal(statusDaMesa(0, 8), 'livre');
  assert.equal(statusDaMesa(3, 8), 'parcial');
  assert.equal(statusDaMesa(8, 8), 'marcada');
  assert.equal(statusDaMesa(9, 8), 'marcada');
});

test('extrai o número da mesa de valores numéricos ou texto', () => {
  assert.equal(numeroDaMesa(12), 12);
  assert.equal(numeroDaMesa('012'), 12);
  assert.equal(numeroDaMesa('Mesa 7'), 7);
  assert.equal(numeroDaMesa(null), null);
});

test('várias telas ao mesmo tempo geram uma consulta só ao Oracle', async () => {
  _cache.clear();
  let consultas = 0;
  const consultar = async () => { consultas++; await new Promise((r) => setTimeout(r, 20)); return [{ nummesa: 1 }]; };
  const respostas = await Promise.all(Array.from({ length: 50 }, () => ocupacaoComCache('teste', {}, consultar)));
  assert.equal(consultas, 1);
  assert.equal(respostas.length, 50);
  await ocupacaoComCache('teste', {}, consultar);
  assert.equal(consultas, 1, 'dentro do prazo do cache não consulta de novo');
});

test('se o Oracle falhar, devolve o último resultado conhecido', async () => {
  _cache.clear();
  await ocupacaoComCache('falha', {}, async () => [{ nummesa: 5 }]);
  _cache.get('falha').expiraEm = 0;
  const r = await ocupacaoComCache('falha', {}, async () => { throw new Error('ORA-03113'); });
  assert.deepEqual(r.data, [{ nummesa: 5 }]);
});
