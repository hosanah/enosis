# Marcação local com o n8n

Com `MODO_LOCAL=1`, o Enosis não consulta o Oracle. Hóspedes, mesas e marcações ficam no próprio servidor (`/data/local.db`) e o n8n leva e traz os dados do hotel:

| Automação | Arquivo | De quanto em quanto tempo | O que faz |
|---|---|---|---|
| 1 | `1-hotel-para-enosis.json` | 10 min | Pega hóspedes, mesas e UHs na API do hotel e manda para o Enosis |
| 2 | `2-marcacoes-para-hotel.json` | 1 min | Pega marcações e cancelamentos feitos no Enosis, grava pela API do hotel e confirma |

O n8n não acessa o Oracle. Quem acessa é a **API do hotel**: o mesmo backend que já roda no servidor do hotel, no endereço `/hotel`. As duas automações rodam no n8n que alcança esse servidor (porta 4000) e o endereço público do Enosis.

## 1. Servidor do hotel
Atualize o backend, acrescente ao `.env` e reinicie:

```
INTEGRACAO_CHAVE=     # senha longa, só para o n8n (mínimo de 24 caracteres)
```

Não coloque `MODO_LOCAL` aqui: este servidor continua usando o Oracle. O usuário do Oracle é o que o sistema já usa.

| Endereço | O que faz |
|---|---|
| `GET /hotel/hospedes?dias=15` | Reservas e hóspedes |
| `GET /hotel/mesas` | Mesas, cadeiras e ocupação dos dois eventos |
| `GET /hotel/uhs` | Apartamentos |
| `POST /hotel/gravar` | Grava marcações e cancelamentos e devolve como ficaram |

Todos exigem o cabeçalho `X-Integracao-Chave`. Para testar no servidor:

```
curl.exe -H "X-Integracao-Chave: SUA_CHAVE" http://localhost:4000/hotel/uhs
```

## 2. API no Easypanel
Acrescente às variáveis do serviço `api` e publique de novo:

```
MODO_LOCAL=1
INTEGRACAO_CHAVE=     # a mesma do servidor do hotel
```

O volume `/data` é obrigatório: as marcações ficam nele. As variáveis `ORACLE_*` podem continuar lá, mas não são usadas.

## 3. n8n
1. Importe os dois arquivos.
2. Em cada um, abra o nó **Endereços**: troque `SEU-DOMINIO` pelo domínio da web, mantendo `/api/integracao`, e confira o endereço do servidor do hotel.
3. Crie uma credencial **Header Auth** com nome `X-Integracao-Chave` e o valor da chave. Selecione-a nos nós HTTP.
4. Rode a automação 1 na mão e confira a data da carga na tela **Automarcação**. Depois ative as duas.

## Regras
- A carga traz reservas com status 1 ou 2, check-out de hoje em diante e check-in nos próximos 15 dias, além de qualquer reserva que já tenha mesa. Para mudar os 15 dias, use `?dias=` no nó **Ler hóspedes**.
- Enquanto o modo local estiver ligado, marque só pelo sistema novo. Marcações feitas no sistema antigo aparecem aqui na carga seguinte, mas dentro desse intervalo o mesmo lugar pode ser marcado duas vezes.
- Quando isso acontece, nada é sobrescrito no Oracle. A tela **Automarcação** mostra o conflito e o atendente cancela a marcação e escolhe outra mesa.
- Se o n8n parar, as marcações continuam funcionando e ficam na fila até ele voltar.

## Voltar a usar o Oracle direto
Espere a tela **Automarcação** mostrar 0 cadeiras aguardando e nenhum conflito, desative as automações e tire `MODO_LOCAL`.
