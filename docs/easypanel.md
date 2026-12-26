# Publicar no Easypanel

São dois serviços do tipo **App** no mesmo projeto. Os dois usam o repositório `hosanah/enosis`, branch `main`, Build Path `/` e build por **Dockerfile**. Só a web recebe domínio.

**Antes de começar:** o servidor do Easypanel precisa alcançar o Oracle do hotel (endereço interno, porta 1521), por estar na mesma rede ou por VPN. O servidor precisa ser x86-64.

Sem esse acesso, há dois caminhos: manter o backend no hotel e publicar só a tela ([easypanel-hotel.md](easypanel-hotel.md)), ou o modo local com o n8n ([n8n/README.md](n8n/README.md)).

## 1. Serviço `api`
- Dockerfile: `Dockerfile.api`
- Armazenamento: um **Volume** montado em `/data`. Sem ele, usuários e configurações somem a cada publicação.
- Domínio: nenhum.
- Uma réplica só, porque o SQLite fica no volume.
- Variáveis: copie as do `.env` do servidor atual, **menos** `PORT`, `NODE_ENV`, `ORACLE_CLIENT_LIB_DIR`, `AUTH_DB_PATH` e `UV_THREADPOOL_SIZE`, que já vêm prontas na imagem. O mínimo é:

```
JWT_SECRET=
API_KEY=            # a mesma de hoje
ADMIN_PASSWORD=     # nova senha do usuário admin
ORACLE_HOST=
ORACLE_PORT=1521
ORACLE_SERVICE_NAME=
ORACLE_USER=
ORACLE_PASSWORD=
ORACLE_CONEXAO_DIRETA=1
```

`ADMIN_PASSWORD` só é usada quando o admin não existe ou ainda está com a senha padrão. Sem ela, nesses casos, a API não sobe e o log explica.

O log deve mostrar `✓ Oracle conectado (modo thick...)`. Se aparecer `Erro ao conectar Oracle`, o servidor não está alcançando o banco ou os dados de acesso estão errados.

## 2. Serviço `web`
- Dockerfile: `Dockerfile.web`
- Variável: `API_URL=http://$(PROJECT_NAME)_api:4000`
- Domínio: o endereço público, com HTTPS, porta **80**.

Não precisa configurar `CORS_ORIGIN` nem `automarcacao.json`: a tela chama a API pelo próprio domínio, em `/api`.

## 3. Levar os usuários e as configurações atuais (opcional)
Sem este passo, o sistema começa vazio, só com o usuário `admin`. Pare o backend atual, envie `backend\database\auth.db` (ou o arquivo de `AUTH_DB_PATH`) para o servidor do Easypanel e rode nele:

```
docker cp auth.db $(docker ps -q -f name=PROJETO_api):/data/auth.db
```

Depois reinicie o serviço `api`.

Enquanto os dois sistemas estiverem no ar, as marcações são as mesmas (ficam no Oracle), mas usuários e configurações são separados.

## 4. QR Code
Abra o sistema pelo domínio novo, menu **Automarcação**, e baixe o QR Code de cada evento. Baixado pelo endereço antigo, ele levaria ao endereço interno.
