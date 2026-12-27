const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

process.env.AUTH_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'enosis-local-')), 'auth.db');
process.env.JWT_SECRET = 'teste';
process.env.MODO_LOCAL = '1';
process.env.INTEGRACAO_CHAVE = 'chave-de-teste-com-mais-de-24';

const { initAuthDatabase, getAuthDb } = require('../config/authdb');
const { initAutomarcacao } = require('../services/automarcacao-config');
const { initOracle, getOracle, closeOracle, isOracleReady } = require('../config/oracle');
const { ocuparCadeiras, identificar } = require('../services/automarcacao');
const { situacaoIntegracao } = require('../services/integracao');

const hospede = (id, extra = {}) => ({
  IDRESERVASFRONT: id, NUMRESERVA: 48000 + id, CODUH: `12${id}`, IDHOTEL: 1, STATUSRESERVA: 1, CHECKIN: '2026-12-28',
  CHECKOUT: '2027-01-02', IDHOSPEDE: id * 10, NOME: 'JOÃO', SOBRENOME: 'ALVES', PRINCIPAL: 'S', TELEFONE: '+5581999990000', ...extra
});
const cadeira = (id, reserva = null, extra = {}) => ({
  EVENTO: 'anonovo', IDMARCACAOMESA: 1, NUMMESA: 166, ORDEM: 1, QUANTIDADE: 4, IDMARCACAOITEM: id,
  IDRESERVASFRONT: reserva, STATUS: reserva ? 1 : 0, DESCRICAO: null, UPDATE_AT: null, ...extra
});

let servidor; let base;
const chamar = async (rota, corpo, chave = process.env.INTEGRACAO_CHAVE) => {
  const r = await fetch(base + rota, {
    method: corpo ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-integracao-chave': chave },
    body: corpo ? JSON.stringify(corpo) : undefined
  });
  return { status: r.status, ...(await r.json()) };
};
const carregarMesas = async (linhas, inicio) => chamar('/integracao/carga/mesas', { inicio: inicio ?? (await chamar('/integracao/inicio')).inicio, linhas });
const marcar = (reserva, quantidade, descricao = 'obs') => ocuparCadeiras(getOracle(), 'anonovo', { idmarcacaomesa: 1, idreservasfront: reserva, quantidade, descricao });
const cancelar = (reserva) => getOracle().query('UPDATE CM.ENOMARCACAOITEMANO SET IDRESERVASFRONT = NULL, STATUS = 0, DESCRICAO = NULL WHERE IDMARCACAOMESA = ? AND IDRESERVASFRONT = ?', [1, reserva]);
const ocupacao = async () => (await getOracle().query('SELECT IDRESERVASFRONT FROM CM.ENOMARCACAOITEMANO ORDER BY IDMARCACAOITEM')).rows.map((r) => r.IDRESERVASFRONT);
const lida = (p, reserva = p.idreservasfront) => cadeira(p.idmarcacaoitem, reserva || null);
const passar = () => new Promise((r) => setTimeout(r, 5)); // garante "inicio" depois da última mudança

test.before(async () => {
  await initAuthDatabase();
  await initAutomarcacao(getAuthDb());
  await initOracle();
  const app = express();
  app.use(express.json());
  app.use('/integracao', require('../routes/integracao'));
  app.use('/anonovo', require('../routes/anonovo.routes'));
  app.use('/relatorios', require('../routes/anonovo.relatorios'));
  servidor = app.listen(0);
  base = `http://127.0.0.1:${servidor.address().port}`;
});
test.after(async () => { servidor.close(); await closeOracle(); });

test.beforeEach(async () => {
  for (const t of ['ENOMARCACAOITEMANO', 'ENOMARCACAOMESAANO']) await getOracle().query(`DELETE FROM CM.${t}`);
  assert.equal((await chamar('/integracao/carga/hospedes', { linhas: [hospede(1), hospede(1, { IDHOSPEDE: 11, PRINCIPAL: 'N', TELEFONE: null }), hospede(2, { TELEFONE: null })] })).reservas, 2);
  assert.equal((await carregarMesas([1, 2, 3, 4].map((i) => cadeira(i)))).cadeiras, 4);
  await passar();
});

test('integração exige a chave própria e recusa carga vazia ou inválida', async () => {
  assert.equal((await chamar('/integracao/pendentes', null, 'errada')).status, 401);
  assert.equal((await chamar('/integracao/carga/hospedes', { linhas: [{ success: true }] })).code, 'CARGA_VAZIA');
  assert.equal((await chamar('/integracao/carga/hospedes', { linhas: [hospede(5, { CHECKIN: 'x' })] })).status, 400);
  assert.equal((await chamar('/integracao/carga/mesas', { linhas: [cadeira(1)] })).status, 400);
  assert.equal((await getOracle().query('SELECT COUNT(1) AS N FROM CM.RESERVASFRONT')).rows[0].N, 2);
});

// No Oracle, cada telefone ou endereço do hóspede repete a linha da cadeira na junção. O banco local só guarda
// um telefone, então a repetição vem de outro hóspede principal com o mesmo nome.
test('pessoas da mesa são contadas por cadeira, mesmo com linhas repetidas do hóspede', async () => {
  await getOracle().query("INSERT INTO CM.HOSPEDE (IDHOSPEDE, NOME, SOBRENOME) VALUES (99, 'JOÃO', 'ALVES')");
  await getOracle().query("INSERT INTO CM.MOVIMENTOHOSPEDES (IDRESERVASFRONT, IDHOSPEDE, PRINCIPAL) VALUES (1, 99, 'S')");
  await marcar(1, 3);
  const { data: daMesa } = await chamar('/anonovo/mesas/1/reservas');
  assert.deepEqual(daMesa.map((r) => [r.idreservasfront, r.quantidade]), [[1, 3]]);
  const { data: daReserva } = await chamar('/anonovo/marcacoes/reserva/1');
  assert.deepEqual(daReserva.map((r) => [r.nummesa, r.quantidade]), [[166, 3]]);
});

test('busca de reservas e relatórios funcionam sobre o banco local', async () => {
  assert.equal(isOracleReady(), true);
  const { data, total } = await chamar('/anonovo/reservas?nome=joão&page=1&size=1');
  assert.equal(total, 2);
  assert.equal(data.length, 1);
  const { data: uh } = await chamar('/anonovo/reservas?coduh=121');
  assert.equal(uh[0].telefone, '+5581999990000');
  assert.equal(uh[0].total_hospedes, 2);
  assert.equal(new Date(uh[0].data_checkin).getDate(), 28);
  await marcar(1, 2);
  const csv = await (await fetch(`${base}/relatorios/uhs-sem-marcacao?format=excel`)).text();
  assert.match(csv, /48002/);
  assert.doesNotMatch(csv, /48001/);
});

test('marcações simultâneas não passam do total de cadeiras', async () => {
  const r = await Promise.allSettled([marcar(1, 3), marcar(2, 3)]);
  assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((await ocupacao()).filter(Boolean).length, 3);
});

test('marcação e cancelamento vão ao Oracle uma vez e são confirmados pela releitura', async () => {
  await marcar(1, 2);
  let { cadeiras } = await chamar('/integracao/pendentes');
  assert.deepEqual(cadeiras.map((c) => [c.idmarcacaoitem, c.idreservasfront, c.anterior, c.descricao]), [[1, 1, 0, 'obs'], [2, 1, 0, 'obs']]);
  // Sem confirmação, a mesma entrega se repete
  assert.equal((await chamar('/integracao/pendentes')).cadeiras.length, 2);
  // A segunda não foi gravada: continua na fila
  assert.deepEqual(await chamar('/integracao/confirmar', { linhas: [lida(cadeiras[0]), lida(cadeiras[1], 0)] }), { status: 200, gravadas: 1, naoGravadas: 1, conflitos: 0 });
  ({ cadeiras } = await chamar('/integracao/pendentes'));
  assert.deepEqual(cadeiras.map((c) => c.idmarcacaoitem), [2]);
  await chamar('/integracao/confirmar', { linhas: cadeiras.map((c) => lida(c)) });
  assert.equal((await chamar('/integracao/pendentes')).cadeiras.length, 0);

  await cancelar(1);
  ({ cadeiras } = await chamar('/integracao/pendentes'));
  assert.deepEqual(cadeiras.map((c) => [c.idreservasfront, c.status, c.anterior]), [[0, 0, 1], [0, 0, 1]]);
});

test('mudança feita durante a gravação é enviada na rodada seguinte', async () => {
  await marcar(1, 1);
  const { cadeiras } = await chamar('/integracao/pendentes');
  await cancelar(1);
  await chamar('/integracao/confirmar', { linhas: cadeiras.map((c) => lida(c)) });
  const depois = (await chamar('/integracao/pendentes')).cadeiras;
  assert.deepEqual(depois.map((c) => [c.idreservasfront, c.anterior]), [[0, 1]]);
});

test('carga do Oracle traz marcações do sistema antigo sem apagar as daqui', async () => {
  const { inicio } = await chamar('/integracao/inicio');
  await passar();
  await marcar(1, 1); // cadeira 1, depois da leitura do Oracle
  await carregarMesas([cadeira(1), cadeira(2, 77)], inicio);
  assert.deepEqual(await ocupacao(), [1, 77, null, null]);
  await passar();
  await carregarMesas([cadeira(1), cadeira(2)]); // pendente fica; a cancelada no Oracle sai
  assert.deepEqual(await ocupacao(), [1, null, null, null]);
});

test('mesma cadeira ocupada nos dois lados vira conflito e não sobrescreve ninguém', async () => {
  await marcar(1, 1);
  const { cadeiras } = await chamar('/integracao/pendentes');
  assert.equal((await chamar('/integracao/confirmar', { linhas: [lida(cadeiras[0], 77)] })).conflitos, 1);
  assert.equal((await chamar('/integracao/pendentes')).cadeiras.length, 0);
  const { conflitos } = await situacaoIntegracao(getOracle());
  assert.deepEqual(conflitos, [{ evento: 'anonovo', nummesa: 166, coduh: '121', numreserva: '48001', cadeiras: 1 }]);

  await cancelar(1);
  await passar();
  await carregarMesas([cadeira(1, 77)]);
  assert.equal((await ocupacao())[0], 77);
  assert.equal((await situacaoIntegracao(getOracle())).conflitos.length, 0);
});

test('nova lista de hóspedes tira quem saiu, menos quem tem mesa', async () => {
  await marcar(1, 1);
  await chamar('/integracao/carga/hospedes', { linhas: [hospede(3)] });
  const { rows } = await getOracle().query('SELECT IDRESERVASFRONT AS ID FROM CM.RESERVASFRONT ORDER BY 1');
  assert.deepEqual(rows.map((r) => r.ID), [1, 3]);
});

test('automarcação só encontra reservas que passam pela noite do evento', async () => {
  const datas = (id, uh, CHECKIN, CHECKOUT) => hospede(id, { CODUH: uh, CHECKIN, CHECKOUT });
  await chamar('/integracao/carga/hospedes', { linhas: [
    datas(1, '101', '2026-12-31', '2027-01-01'), datas(2, '102', '2026-12-26', '2026-12-31'), datas(3, '103', '2027-01-01', '2027-01-05'),
    datas(4, '104', '2026-12-26', '2026-12-29'), datas(5, '104', '2026-12-29', '2027-01-03'),
    datas(6, '105', '2026-12-28', '2027-01-02'), datas(7, '105', '2026-12-30', '2027-01-02')] });
  const buscar = (apartamento) => identificar(getOracle(), { apartamento }, '2026-12-31');
  assert.equal((await buscar('101')).idreservasfront, 1); // chega no dia 31
  await assert.rejects(buscar('102'), { code: 'RESERVA_NAO_ENCONTRADA' }); // sai no dia 31
  await assert.rejects(buscar('103'), { code: 'RESERVA_NAO_ENCONTRADA' });
  assert.equal((await buscar('104')).idreservasfront, 5); // troca de hóspede no mesmo apartamento
  await assert.rejects(buscar('105'), { code: 'RESERVA_DUPLICADA' });
});

test('apartamento é achado mesmo com zeros, espaços ou traço no cadastro', async (t) => {
  await chamar('/integracao/carga/hospedes', { linhas: [hospede(1, { CODUH: '0101 ' }), hospede(2, { CODUH: 'A-202' }), hospede(3, { CODUH: '303' }), hospede(4, { CODUH: '0303' })] });
  const buscar = async (apartamento) => (await identificar(getOracle(), { apartamento }, '2026-12-31')).idreservasfront;
  assert.equal(await buscar('101'), 1);
  assert.equal(await buscar('0101'), 1);
  assert.equal(await buscar('A202'), 2);
  assert.equal(await buscar('303'), 3); // o código idêntico vence o parecido
  const avisos = t.mock.method(console, 'warn', () => {});
  await assert.rejects(buscar('01'), { code: 'RESERVA_NAO_ENCONTRADA' }); // pedaço do código não basta
  const texto = avisos.mock.calls[0].arguments[0];
  assert.match(texto, /UH "0101", reserva 48001, status 1, 28\/12\/2026 a 02\/01\/2027, hóspedes principais: 1/);
  assert.doesNotMatch(texto, /ALVES/);
});
