#!/bin/sh
# Como o nginx confere o certificado quando API_URL é https. Com API_CERT (base64 mostrado no log do
# backend do hotel), só aceita aquele servidor. Sem ela, exige um certificado público válido.
set -e
if [ -n "$API_CERT" ]; then
  echo "$API_CERT" | base64 -d > /etc/nginx/api-ca.pem
  nome='enosis-hotel'
else
  cp /etc/ssl/certs/ca-certificates.crt /etc/nginx/api-ca.pem
  nome='$proxy_host'
fi
cat > /etc/nginx/api-ssl.conf <<CONF
proxy_ssl_verify on;
proxy_ssl_trusted_certificate /etc/nginx/api-ca.pem;
proxy_ssl_name $nome;
proxy_ssl_server_name on;
CONF
