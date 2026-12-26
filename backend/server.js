/**
 * Servidor principal da API Node.js com Express
 * Inclui autenticação JWT, CORS e rotas protegidas
 */

require('dotenv').config();
// Com a porta externa aberta, valem as proteções de internet (AGENTS.md)
if (process.env.EXTERNO_PORT) process.env.EXPOSTO_INTERNET = '1';

// Oracle em modo thick roda cada consulta numa thread do libuv (padrão: 4).
// Com 4 threads, 4 consultas lentas travam o pool inteiro (NJS-040). No Windows
// a variável precisa vir de fora do processo (nodemon.json já define 16); aqui é
// só um reforço para Linux/Docker.
if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = '16';
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const swaggerUi = require('swagger-ui-express');
const swaggerDocument = require('./swagger.json');
const { ApiError, errorHandler } = require('./middleware/errorHandler');

// Importar rotas
const authRoutes = require('./routes/auth');
const dashboardRoutes = require('./routes/dashboard');
const usersRoutes = require('./routes/users');
// Removed modules: restaurantes, eventos, reservas (CM), eventos-reservas, diretrizes
const diretrizesRoutes = require('./routes/diretrizes');
const configuracoesRoutes = require('./routes/configuracoes');
const natalRoutes = require('./routes/natal.routes');
const natalRelatoriosRoutes = require('./routes/natal.relatorios');
const anonovoRoutes = require('./routes/anonovo.routes');
const anonovoRelatoriosRoutes = require('./routes/anonovo.relatorios');
const whatsappRoutes = require('./routes/whatsapp');
const mapaPublicoRoutes = require('./routes/mapa-publico');
const automarcacaoRoutes = require('./routes/automarcacao');
const automarcacaoPublicoRoutes = require('./routes/automarcacao-publico');
const integracaoRoutes = require('./routes/integracao');
const hotelRoutes = require('./routes/hotel');

// Importar middleware de autenticação
const { authenticateToken } = require('./middleware/auth');

// Importar configuração do banco de dados
const { initDatabase } = require('./config/database');
const { initAuthDatabase } = require('./config/authdb');
const { initWhatsApp } = require('./services/whatsapp');
const { initAutomarcacao } = require('./services/automarcacao-config');
const { isOracleReady, closeOracle, poolStats } = require('./config/oracle');

const { abrirAcessoExterno } = require('./config/acesso-externo');

const app = express();
// Confiar no primeiro proxy para que o express-rate-limit
// identifique corretamente o IP do cliente quando X-Forwarded-For estiver presente
app.set('trust proxy', 1);
const PORT = process.env.PORT || 4000;

// Configurações de segurança e rate limiting
app.use(helmet());

// Rate limiting - limita requisições por IP
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  // Por IP. Fora da rede local o hotel inteiro sai por um IP só: a imagem Docker usa um valor maior
  max: Number(process.env.RATE_LIMIT_MAX) || 100,
  message: {
    error: 'Muitas requisições deste IP, tente novamente em 15 minutos.'
  },
  // O mapa público atualiza sozinho a cada 5s e tem limite próprio (publicoLimiter)
  skip: (req) => req.path.startsWith('/publico/')
});
app.use(limiter);

// Rate limiting do mapa público de mesas (atualização automática a cada 5s por tela aberta)
const publicoLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  message: { error: 'Muitas requisições ao mapa de mesas, tente novamente em instantes.' }
});

// Rate limiting específico para login
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 5, // máximo 5 tentativas de login por IP
  message: {
    error: 'Muitas tentativas de login, tente novamente em 15 minutos.'
  },
  skipSuccessfulRequests: true
});

// Configuração CORS
const defaultOrigins = [
  'http://localhost:4200',
  'http://192.168.150.18',
  'http://192.168.150.18:4200'
];
const envOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
const allowedOrigins = Array.from(new Set([...defaultOrigins, ...envOrigins]));

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  optionsSuccessStatus: 200
}));

// Middleware para parsing JSON
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Middleware de logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.path}`);
  next();
});

// Rota de health check
app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// Diagnóstico do pool Oracle (só contagens e início das consultas em andamento, sem dados)
app.get('/health/oracle', (req, res) => {
  res.json(poolStats());
});

// Documentação Swagger
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));

// Rotas de autenticação (aplicar rate limiting específico)
app.use('/auth/login', loginLimiter);
app.use('/auth', authRoutes);
app.use('/whatsapp', authenticateToken, whatsappRoutes);
app.use('/automarcacao', authenticateToken, automarcacaoRoutes);
// n8n (chave própria, sem login): Enosis em modo local e Oracle do hotel
app.use('/integracao', integracaoRoutes);
app.use('/hotel', hotelRoutes);

// Rotas protegidas (requerem autenticação)
// Verificador do banco de domínio (Oracle)
function requireDomainDb(req, res, next) {
  if (!isOracleReady()) {
    return res.status(503).json({ error: 'Serviço de dados indisponível', code: 'DOMAIN_DB_UNAVAILABLE' });
  }
  next();
}

app.use('/dashboard', authenticateToken, requireDomainDb, dashboardRoutes);
app.use('/users', authenticateToken, usersRoutes);
app.use('/diretrizes', authenticateToken, diretrizesRoutes);
// Removed routes: restaurantes, eventos, reservas (CM), eventos-reservas, diretrizes
app.use('/configuracoes', authenticateToken, requireDomainDb, configuracoesRoutes);
app.use('/natal', authenticateToken, requireDomainDb, natalRoutes);
app.use('/natal/relatorios', authenticateToken, requireDomainDb, natalRelatoriosRoutes);
app.use('/anonovo', authenticateToken, requireDomainDb, anonovoRoutes);
app.use('/anonovo/relatorios', authenticateToken, requireDomainDb, anonovoRelatoriosRoutes);
// Rotas públicas (sem login): automarcação do hóspede e ocupação das mesas para o mapa interativo
app.use('/publico/automarcacao', publicoLimiter, automarcacaoPublicoRoutes);
app.use('/publico', publicoLimiter, requireDomainDb, mapaPublicoRoutes);

// Rota para servir arquivos estáticos (se necessário)
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Middleware de tratamento de erros
app.use((req, res, next) => {
  next(new ApiError(404, 'Rota não encontrada'));
});

app.use(errorHandler);

// Inicializar banco de dados e servidor
async function startServer() {
  try {
    // Inicializar bancos de dados (SQLite para auth/sessões e Oracle para domínio)
    await initAuthDatabase();
    await initAutomarcacao(require('./config/authdb').getAuthDb());
    await initWhatsApp(require('./config/authdb').getAuthDb());
    await initDatabase();
    console.log('Conexão… Banco de dados inicializado com sucesso');
    
    // Iniciar servidor
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Conexão Servidor rodando na porta ${PORT}`);
      console.log(`Conexão URL: http://localhost:${PORT}`);
      console.log(`Conexão Ambiente: ${process.env.NODE_ENV}`);
      console.log(`Conexão CORS habilitado para: ${process.env.CORS_ORIGIN}`);
    });
    abrirAcessoExterno(app);
  } catch (error) {
    console.error('Erro ao iniciar servidor:', error);
    process.exit(1);
  }
}

// Tratamento de sinais para encerramento graceful
process.on('SIGTERM', () => {
  console.log('Recebido SIGTERM, encerrando servidor...');
  closeOracle().finally(() => process.exit(0));
});

process.on('SIGINT', () => {
  console.log('Recebido SIGINT, encerrando servidor...');
  closeOracle().finally(() => process.exit(0));
});

// Iniciar servidor
startServer();




