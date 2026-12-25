const test = require('node:test');
const assert = require('node:assert/strict');
const { gravarCadeiras } = require('../services/hotel-oracle');
const { exigirChaveIntegracao } = require('../middleware/chaveIntegracao');

const cadeira = (extra) => ({ evento: 'anonovo', idmarcacaoitem: 1, idreservasfront: 5, status: 1, descricao: '', anterior: 0, ...extra });

test('gravação recusa cadeira inválida antes de tocar no Oracle', async () => {
  const db = { transaction: () => assert.fail('não deveria gravar') };
  for (const ruim of [{ evento: 'x' }, { evento: 'constructor' }, { idmarcacaoitem: '1 OR 1=1' }, { status: 2 }, { anterior: null }]) {
    await assert.rejects(gravarCadeiras(db, { cadeiras: [cadeira(ruim)] }), { status: 400 });
  }
  await assert.rejects(gravarCadeiras(db, { cadeiras: [] }), { status: 400 });
});

test('uma cadeira recusada não impede as outras e o retorno é o que foi relido', async () => {
  const gravadas = [];
  const db = {
    transaction: (fn) => fn(async (sql, p) => {
      if (p[3] === 1) throw new Error('ORA-02290');
      gravadas.push([sql.match(/CM\.(\w+)/)[1], ...p]);
    }),
    query: async (sql, ids) => ({ rows: ids.map((id) => ({ IDMARCACAOITEM: id })) })
  };
  const r = await gravarCadeiras(db, { cadeiras: [cadeira(), cadeira({ idmarcacaoitem: 2, evento: 'natal', anterior: 9 })] });
  assert.deepEqual(gravadas, [['ENOMARCACAOITEM', 5, 1, null, 2, 9, 5]]);
  assert.equal(r.linhas.length, 2);
});

test('sem INTEGRACAO_CHAVE forte a API fica fechada', () => {
  const chamar = (chave) => {
    let status = 'passou';
    const res = { status: (s) => { status = s; return res; }, json: () => {} };
    exigirChaveIntegracao({ get: () => chave }, res, () => {});
    return status;
  };
  delete process.env.INTEGRACAO_CHAVE;
  assert.equal(chamar(undefined), 503);
  process.env.INTEGRACAO_CHAVE = 'chave-de-teste-com-mais-de-24';
  assert.equal(chamar(undefined), 401);
  assert.equal(chamar('chave-de-teste-com-mais-de-24'), 'passou');
});
