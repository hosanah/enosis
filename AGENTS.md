**Purpose**
- Central guide for agents working in this repo. Explains structure, how to run/build, environment variables, coding conventions, and integration points. Follow this file for any changes inside its scope (entire repository).

**Stack Overview**
- Backend: `Node.js` + `Express`, JWT auth, rate limiting, Helmet, CORS, Swagger.
- Auth storage: SQLite (file `backend/database/auth.db`).
- Domain data: Oracle DB via `oracledb` driver (optional for dev; see “Oracle Setup”).
- Frontend: Angular 20 (standalone components) + PrimeNG 20 + custom SCSS.
- Docker: Separate images for frontend (`Dockerfile.web`) and backend (`Dockerfile.api`).

**Project Layout**
- `backend/` — Express API
  - `server.js` — main entry
  - `config/` — databases: `authdb.js` (SQLite), `oracle.js` (Oracle wrapper), `database.js` (compat layer)
  - `middleware/` — `auth.js` (JWT), `apiKeyAuth.js`, `errorHandler.js`
  - `routes/` — `auth.js`, `dashboard.js`, `users.js`, `configuracoes.js`, `natal.routes.js`
  - `swagger.json` — API docs served at `/api-docs`
  - `database/` — `auth.db` (SQLite file), `schema.sql`, `seed.sql`
- `frontend/` — Angular app
  - `src/app` — components, services, guards, interceptors, layout
  - `src/environments` — `environment.ts` (dev), `environment.production.ts`
  - Uses standalone components and feature-based routing in `app.routes.ts`

**How To Run (Dev)**
- Requirements: Node.js 18+; npm. Oracle is optional for most features.
- Root scripts:
  - `npm run install:all` — install backend and frontend deps
  - `npm start` (or `npm run dev`) — start backend (port 3000) + frontend (port 4200)
  - `npm run start:backend` — backend only
  - `npm run start:frontend` — frontend only
- Backend env (create `backend/.env` or set env vars):
  - `PORT` (default 3000)
  - `NODE_ENV` (e.g., `development`)
  - `JWT_SECRET` (required for login; any strong string in dev)
  - `CORS_ORIGIN` (default `http://localhost:4200`)
  - `AUTH_DB_PATH` (optional; defaults to `backend/database/auth.db`)
  - Oracle (optional; needed for domain routes `/configuracoes` and `/natal/*`):
    - `ORACLE_USER`, `ORACLE_PASSWORD`
    - `ORACLE_CONNECTION_STRING` or combo of `ORACLE_HOST`, `ORACLE_PORT`, `ORACLE_SERVICE_NAME` (or `ORACLE_SID`)
    - Optional: `ORACLE_CLIENT_LIB_DIR` if using thick client
    - Pool tuning (optional, sane defaults in `config/oracle.js`): `ORACLE_POOL_MIN` (1), `ORACLE_POOL_MAX` (10), `ORACLE_POOL_TIMEOUT` (60s idle), `ORACLE_POOL_PING_INTERVAL` (30s), `ORACLE_QUEUE_TIMEOUT_MS` (30000), `ORACLE_EXPIRE_TIME_MIN` (2, network keepalive), `ORACLE_CALL_TIMEOUT_MS` (120000), `ORACLE_RECONNECT_INTERVAL_MS` (15000), `ORACLE_RESET_AFTER_FAILURES` (3)
    - The wrapper drops broken connections, retries SELECTs once, recreates the pool after repeated connection failures and keeps retrying in background if Oracle is down at startup — no API restart needed.
  - WhatsApp (Evolution Go, https://github.com/EvolutionAPI/evolution-go):
    - `EVOLUTION_API_URL` (ex.: `http://servidor:8080`) e `EVOLUTION_API_KEY` = `GLOBAL_API_KEY` do servidor Evolution Go (usada só em criar/listar/apagar instância).
    - O token da instância é gerado pelo backend na criação e fica no SQLite (`whatsapp_instance.token`); os envios usam esse token.
    - Antiban (opcionais): `WHATSAPP_MIN_INTERVAL_MS` (12000, intervalo mínimo entre conversas), `WHATSAPP_TYPING_MIN_MS`/`WHATSAPP_TYPING_MAX_MS` (1500/4000, "digitando..." antes de cada mensagem).
    - Antes de enviar, o número é conferido em `/user/check`; sem WhatsApp, nada é enviado. A mesma reserva não é reenviada com sucesso em menos de 10 min.
    - Envio é uma mensagem de texto só (sem PDF). Templates ficam em `whatsapp_templates` (vários por evento, até 10); a prévia sorteia um e o envio usa o mesmo `templateIndex`. Todos terminam com o convite para responder OK.
  - Automarcação (o hóspede marca a própria mesa, sem login):
    - Telas `/marcar-ano-novo` e `/marcar-natal`; configuração em `/automarcacao` (liga/desliga, data do evento, prazo, WhatsApp do atendente e diretrizes, no SQLite `automarcacao_config`). Começa desligada.
    - API pública em `/publico/automarcacao/:evento` (só ela precisa ser aberta para a internet). A gravação usa `getOracle().transaction()`: ocupa todas as cadeiras pedidas ou nenhuma.
    - Acesso externo: endereço da API em `frontend/public/automarcacao.json` (`apiUrl`; vazio usa o do build) e domínio da tela em `CORS_ORIGIN`.
    - Limites por IP a cada 15 min (opcionais): `AUTOMARCACAO_MAX_ERROS` (30) e `AUTOMARCACAO_MAX_IDENTIFICACOES` (150).
  - Sessão: token de 24 h, renovado sozinho por até `SESSAO_DIAS` (7) dias sem uso.
  - Refresh/Register endpoints: set `API_KEY` if calling `/auth/register` from trusted clients

**How To Run (Docker)**
- API: `docker build -f Dockerfile.api -t enosis-api .` (porta 4000, dados do SQLite em `/data`)
- Web: `docker build -f Dockerfile.web -t enosis-web .` (porta 80; o nginx repassa `/api` para `API_URL`)
- Passo a passo do Easypanel: `docs/easypanel.md`
- Modo local (`MODO_LOCAL=1`, sem Oracle, dados trocados pelo n8n): `docs/n8n/README.md`. O backend do hotel (sem `MODO_LOCAL`) atende `/hotel`, por onde o n8n lê e grava no Oracle. `backend/config/local.js` roda o SQL das rotas em SQLite: função ou sintaxe nova do Oracle usada numa rota precisa ser tratada lá também. `''` e NULL são diferentes no SQLite, e concatenar NULL dá NULL.
- Backend no hotel e só a tela no Easypanel: `docs/easypanel-hotel.md` (`EXTERNO_PORT` abre a porta HTTPS e liga `EXPOSTO_INTERNET`).
- `EXPOSTO_INTERNET=1` (padrão na imagem da API): exige `ADMIN_PASSWORD` se o admin ainda tiver a senha padrão, e exige login em `/auth/register` e `/auth/reset-password`, porque a API key é pública (vai no JavaScript da tela).
- `RATE_LIMIT_MAX`: requisições por IP a cada 15 min (100; na imagem, 3000).

**Backend Details**
- Entry: `backend/server.js`
  - Health: `GET /health`
  - Swagger UI: `GET /api-docs`
  - Auth: `POST /auth/login`, `POST /auth/logout`, `POST /auth/refresh`, `POST /auth/validate`, `GET /auth/me`
  - Protected routes (JWT in `Authorization: Bearer <token>`):
    - `/dashboard`, `/dashboard/stats`, `/dashboard/profile` (uses SQLite auth DB for user metadata)
    - `/users` CRUD (SQLite)
    - `/configuracoes` and `/natal/*` (require Oracle; guarded with 503 when Oracle pool is unavailable)
- Databases
  - SQLite (Auth): initialized on boot; default admin user `admin / admin123`. See `backend/config/authdb.js`.
  - Oracle (Domain): wrapper in `backend/config/oracle.js` provides a SQLite-like interface:
    - `query(sql, params)`, `all/get/run` with placeholder conversion
    - Converts `?` to Oracle binds `:bN`, normalizes boolean comparisons, and maps `LIMIT ? OFFSET ?` to `OFFSET :b1 ROWS FETCH NEXT :b2 ROWS ONLY`
- Security
  - Helmet + CORS
  - Rate limiting globally and for `/auth/login`
  - JWT expiry 24h; refresh-token table (`sessions`) stored in SQLite (hashes only)

**Frontend Details**
- Angular 20 standalone architecture; routes in `frontend/src/app/app.routes.ts`.
- Auth
  - Guard: `auth-guard.ts` redirects unauthenticated users to `/login` with `returnUrl`.
  - Interceptor: `auth-interceptor.ts` attaches JWT and handles 401 with automatic refresh + logout fallback.
  - Service: `services/auth.ts` manages localStorage, inactivity timer, and token refresh (uses `environment.apiKey` for refresh/register where required).
- Environment
  - Dev: `frontend/src/environments/environment.ts` points to `http://localhost:3000`.
  - Prod: `frontend/src/environments/environment.production.ts` points to `https://tematicoapi.zapchatbr.com`.
- Features
  - Login, Dashboard, Users (list/form), Change Password, Reset Password
  - Natal module UI (`components/reserva-natal`) integrates with Oracle-backed endpoints `/natal/*`.

**Conventions (Agents Must Follow)**
- Language & messaging:
  - Keep code and user-facing messages in pt-BR where existing files do so.
  - Prefer concise logs; reuse existing log styles (e.g., emojis/markers are present; do not introduce noisy logs).
- Backend code style:
  - Use CommonJS requires to match existing files.
  - Keep middleware patterns consistent (`ApiError`, `errorHandler`). Prefer returning `next(new ApiError(...))` for errors.
  - For DB access: use `getAuthDb()` for auth/users; use `getDatabase()` for domain (which delegates to Oracle). If using Oracle directly, prefer `getDatabase()` to respect the compatibility layer.
  - For pagination: follow `LIMIT ? OFFSET ?` in SQL; the Oracle layer converts as needed.
  - Do not introduce unrelated refactors; keep changes minimal and scoped.
- Frontend code style:
  - Use standalone components; lazy-load via `loadComponent` in routes.
  - Keep services under `src/app/services` and reuse `environment.apiUrl`.
  - Maintain PrimeNG usage patterns and SCSS organization already present.
  - Avoid introducing new state libs; leverage RxJS and services.
- Files & naming:
  - Do not rename existing files unless explicitly requested.
  - Follow existing naming (kebab-case for files, PascalCase for components/classes).

**Common Tasks**
- Add a new protected API route
  - Create in `backend/routes/<feature>.js`; export an Express router.
  - Wire in `backend/server.js` with `authenticateToken`. If depends on Oracle, also use the `requireDomainDb` pattern.
  - Return errors via `ApiError`; success as JSON with a stable shape.
- Add a new Angular page
  - Create standalone component under `frontend/src/app/components/<name>/` with `.ts/.html/.scss`.
  - Add route in `app.routes.ts` with lazy `loadComponent`.
  - If it calls the backend, add a method to an existing service or create a new service under `services/`.

**Environment & Secrets**
- Do not commit real secrets. Use `.env` locally for backend.
- Required for login: set `JWT_SECRET` (any string in dev). Without it, `/auth/login` fails.
- Oracle is optional. If not configured, routes under `/configuracoes` and `/natal/*` return `503 DOMAIN_DB_UNAVAILABLE` by design.

**Validation & Testing**
- No automated tests are configured. Validate by:
  - Backend: run `npm run start:backend`, check `GET /health`, `POST /auth/login` with `admin/admin123`.
  - Frontend: run `npm run start:frontend`, then login and navigate to dashboard/users.
  - If Oracle is set, verify `/natal/mesas`, `/natal/reservas` flows from the UI.

**Known Issues / TODOs**
- Encoding artifacts (mojibake) are present in some comments/README logs. Cosmetic only.
- `backend/routes/natal.js` appears deprecated/incomplete. Use `backend/routes/natal.routes.js`.
- Some route files reference `getDatabase()` without importing it; if you touch those files, ensure the correct import from `backend/config/database` and prefer `getAuthDb()` for auth-only tables.
- `swagger.json` is minimal and may be truncated; extend/update when adding routes.
- SQLite `RETURNING id` is used in some places; in SQLite the insert id is available via `this.lastID`. Keep compatibility in mind.

**Contact Points (for Agents)**
- For auth/session work: `backend/config/authdb.js`, `backend/middleware/auth.js`, `backend/routes/auth.js`.
- For domain data (Oracle): `backend/config/oracle.js` and routes under `backend/routes/*` that use `getDatabase()` or `getOracle()`.
- For UI flows: `frontend/src/app/components/*` and API calls in `frontend/src/app/services/*`.

**Ready Checklist (before executing prompts)**
- Can run both servers locally (`npm start` works) or at least backend-only.
- `backend/.env` contains at minimum: `JWT_SECRET`, optionally Oracle vars.
- Frontend `environment.ts` points to the backend base URL.
- Confirm admin login works: `admin / admin123`.

