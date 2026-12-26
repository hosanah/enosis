// Porta HTTPS para a web do Easypanel chamar este backend pela internet (EXTERNO_PORT).
// O firewall do hotel só deixa entrar o IP do Easypanel; o certificado próprio cifra o caminho e
// prova à web que ela está falando com este servidor (docs/easypanel-hotel.md).
const fs = require('fs');
const https = require('https');
const path = require('path');

const NOME = 'enosis-hotel'; // o mesmo de docker/20-api-ssl.sh

function pastaCertificado() {
  return process.env.EXTERNO_CERT_DIR
    || path.dirname(process.env.AUTH_DB_PATH || path.join(__dirname, '..', 'database', 'auth.db'));
}

// Cria o par na primeira vez e reaproveita depois: trocar o certificado exige trocar API_CERT na web
function carregarCertificado(pasta = pastaCertificado()) {
  const arqCert = path.join(pasta, 'externo-cert.pem');
  const arqChave = path.join(pasta, 'externo-key.pem');
  if (!fs.existsSync(arqCert) || !fs.existsSync(arqChave)) {
    const par = require('selfsigned').generate([{ name: 'commonName', value: NOME }], {
      days: 3650,
      keySize: 2048,
      algorithm: 'sha256',
      extensions: [
        { name: 'basicConstraints', cA: true },
        { name: 'subjectAltName', altNames: [{ type: 2, value: NOME }] }
      ]
    });
    fs.mkdirSync(pasta, { recursive: true });
    fs.writeFileSync(arqChave, par.private, { mode: 0o600 });
    fs.writeFileSync(arqCert, par.cert);
  }
  return { cert: fs.readFileSync(arqCert, 'utf8'), key: fs.readFileSync(arqChave, 'utf8') };
}

function abrirAcessoExterno(app) {
  const porta = Number(process.env.EXTERNO_PORT);
  if (!porta) return null;
  const par = carregarCertificado();
  const servidor = https.createServer(par, app);
  // A rede interna continua funcionando mesmo se esta porta não abrir
  servidor.on('error', (e) => console.error(`✗ Acesso externo não abriu na porta ${porta}:`, e.message));
  servidor.listen(porta, '0.0.0.0', () => {
    console.log(`✓ Acesso externo (HTTPS) na porta ${porta}. Valor de API_CERT para a web no Easypanel:`);
    console.log(Buffer.from(par.cert).toString('base64'));
  });
  return servidor;
}

module.exports = { NOME, carregarCertificado, abrirAcessoExterno };
