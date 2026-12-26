const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { NOME, carregarCertificado } = require('../config/acesso-externo');

const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), 'enosis-cert-'));

test('certificado é criado uma vez, reaproveitado e aceito só por quem o conhece', async () => {
  const dir = pasta();
  const par = carregarCertificado(dir);
  assert.deepEqual(carregarCertificado(dir), par);

  const servidor = https.createServer(par, (req, res) => res.end('ok')).listen(0);
  const pedir = (ca) => new Promise((resolve, reject) => {
    https.get({ port: servidor.address().port, ca, servername: NOME, agent: false }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
  });
  try {
    assert.equal(await pedir(par.cert), 200);
    await assert.rejects(pedir(carregarCertificado(pasta()).cert));
  } finally {
    servidor.close();
  }
});
