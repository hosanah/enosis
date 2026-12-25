# Marcação local com o n8n

Com `MODO_LOCAL=1`, o Enosis não consulta o Oracle. Hóspedes, mesas e marcações ficam no próprio servidor (`/data/local.db`) e o n8n faz a troca com o hotel:

| Automação | Arquivo | De quanto em quanto tempo | O que faz |
|---|---|---|---|
| 1 | `1-oracle-para-enosis.json` | 10 min | Lê hóspedes, mesas e UHs no Oracle e manda para o Enosis |
| 2 | `2-marcacoes-para-oracle.json` | 1 min | Busca marcações e cancelamentos feitos no Enosis, grava no Oracle, relê e confirma |

O n8n precisa alcançar o Oracle e o endereço público do Enosis (só saída por HTTPS).

## 1. API no Easypanel
Acrescente às variáveis do serviço `api` e publique de novo:

```
MODO_LOCAL=1
INTEGRACAO_CHAVE=     # senha longa, só para o n8n (mínimo de 24 caracteres)
```

O volume `/data` é obrigatório: as marcações ficam nele. As variáveis `ORACLE_*` podem continuar lá, mas não são usadas.

## 2. n8n
1. Importe os dois arquivos.
2. Em cada um, abra o nó **Endereço do Enosis** e troque `SEU-DOMINIO` pelo domínio da web, mantendo `/api/integracao`.
3. Nos nós do Oracle, selecione a credencial **Oracle Database**. Ela precisa ler as tabelas `CM.*` usadas e atualizar `CM.ENOMARCACAOITEM` e `CM.ENOMARCACAOITEMANO`.
4. Nos nós HTTP, crie uma credencial **Header Auth** com nome `X-Integracao-Chave` e o valor de `INTEGRACAO_CHAVE`.
5. Rode a automação 1 na mão e confira a data da carga na tela **Automarcação**. Depois ative as duas.

Se a credencial do Oracle der `NJS-116`, a senha do usuário usa o formato antigo: ligue **Use Optional Oracle Client Libraries**. Isso exige o Oracle Instant Client instalado na máquina do n8n.

## Regras
- A carga traz reservas com status 1 ou 2, check-out de hoje em diante e check-in nos próximos 15 dias, além de qualquer reserva que já tenha mesa. Para mudar, edite o nó **Ler hóspedes**.
- Enquanto o modo local estiver ligado, marque só pelo sistema novo. Marcações feitas no sistema antigo aparecem aqui na carga seguinte, mas dentro desse intervalo o mesmo lugar pode ser marcado duas vezes.
- Quando isso acontece, nada é sobrescrito no Oracle. A tela **Automarcação** mostra o conflito e o atendente cancela a marcação e escolhe outra mesa.
- Se o n8n parar, as marcações continuam funcionando e ficam na fila até ele voltar.

## Voltar a usar o Oracle direto
Espere a tela **Automarcação** mostrar 0 cadeiras aguardando e nenhum conflito, desative as automações e tire `MODO_LOCAL`.
