# Tela no Easypanel, backend no hotel

O backend continua no servidor do hotel, ao lado do Oracle. O Easypanel publica só a tela e repassa as chamadas ao hotel por HTTPS. O serviço `api` do Easypanel não é usado: desligue-o.

```
hóspede/atendente -> web no Easypanel -> IP público do hotel:4443 -> 192.168.150.18:4443 -> Oracle
```

## 1. Firewall do hotel
Entrada na porta 4443 TCP, redirecionada para 192.168.150.18:4443, **só para o IP de saída do servidor do Easypanel**. Para descobrir esse IP, rode nele `curl -4 https://api.ipify.org`. O IP público do hotel precisa ser fixo.

No servidor do hotel, em um PowerShell de administrador:

```
New-NetFirewallRule -DisplayName "Enosis externo 4443" -Direction Inbound -Protocol TCP -LocalPort 4443 -Action Allow
```

## 2. Backend no hotel
1. Atualize o código e rode `npm install` na pasta `backend`.
2. Acrescente ao `.env`:

```
EXTERNO_PORT=4443
RATE_LIMIT_MAX=3000
ADMIN_PASSWORD=     # só é usada se o admin ainda estiver com a senha padrão
```

3. Reinicie o backend. O log mostra `✓ Acesso externo (HTTPS) na porta 4443` e, na linha seguinte, um texto longo: é o valor de `API_CERT`.

A rede interna continua na porta 4000. A partir daqui, criar usuário e trocar senha exigem login (tela Usuários), também dentro do hotel.

## 3. Web no Easypanel
Troque as variáveis do serviço `web` e publique de novo:

```
API_URL=https://IP_PUBLICO_DO_HOTEL:4443
API_CERT=           # o texto do log, em uma linha
```

O certificado fica em `backend\database\externo-cert.pem` e `externo-key.pem`. Se forem apagados, o backend cria outros e `API_CERT` precisa ser trocada.

## Se der erro
- **504** depois de 10 s: o firewall não deixou passar. Confira o IP de origem, o redirecionamento e o Firewall do Windows.
- **502** e `certificate verify failed` no log da web: `API_CERT` não é a do backend atual.
- **502** e `Connection refused`: o backend está parado ou sem `EXTERNO_PORT`.
