#!/usr/bin/env bash
# Liga o domínio da agenda ao Nginx que já existe no VPS. Só cria um arquivo novo; os outros sites não são alterados.
# Se a conferência do Nginx falhar, o arquivo é removido e tudo fica como estava.
set -euo pipefail
DOMAIN=$1 PORTA=$2 NGINX=${NGINX_DIR:-/etc/nginx}
manual() {
  echo; echo "$1"
  echo "Nada foi alterado no site atual. Copie o resultado abaixo e envie para quem está ajudando na instalação:"
  ss -ltnp | grep -E ':(80|443) ' || true
  docker ps --format '{{.Names}}  {{.Image}}  {{.Ports}}' 2>/dev/null || true
  exit 0
}
for painel in /home/clp /www/server/panel /usr/local/hestia /usr/local/CyberCP /usr/local/psa /usr/local/lsws; do
  [ -e "$painel" ] && manual "Este VPS usa um painel de hospedagem ($painel), que controla os sites. A ligação deve ser feita por ele."
done
PORTAS=$(ss -ltnp | grep -E ':(80|443) ' || true)
[[ "$PORTAS" == *'"nginx"'* ]] && command -v nginx >/dev/null || manual "O servidor web deste VPS não é um Nginx comum, então a ligação é diferente."
nginx -t 2>/dev/null || manual "A configuração atual do Nginx já tem um erro, anterior à agenda."

if [ -d "$NGINX/sites-enabled" ]; then ARQUIVO=$NGINX/sites-available/agenda-inteligente ATALHO=$NGINX/sites-enabled/agenda-inteligente
else ARQUIVO=$NGINX/conf.d/agenda-inteligente.conf ATALHO=""; fi
if [ -e "$ARQUIVO" ]; then echo "O domínio já está ligado: https://$DOMAIN"; exit 0; fi
USADOS=$(nginx -T 2>/dev/null | grep -oE 'server_name[[:space:]][^;]*' | tr -s ' \t' '\n' || true)
if grep -qxiF "$DOMAIN" <<<"$USADOS"; then
  manual "O domínio $DOMAIN já é usado por outro site neste Nginx. Apague o arquivo .env desta pasta, rode o instalador de novo e escolha outro, como agenda.seusite.com.br."
fi

read -rp "Encontrei um Nginx. Criar o endereço $DOMAIN nele, sem mexer nos outros sites? [s/N] " ok
[[ "$ok" =~ ^[sS]$ ]] || manual "Tudo bem. O modelo está em deploy/nginx-exemplo.conf."
desfazer() { rm -f "$ARQUIVO" ${ATALHO:+"$ATALHO"}; }
sed -e '/^#/d' -e "s/agenda\.seusite\.com\.br/$DOMAIN/" -e "s/127\.0\.0\.1:3000/127.0.0.1:$PORTA/" "$(dirname "$0")/nginx-exemplo.conf" > "$ARQUIVO"
[ -z "$ATALHO" ] || ln -s "$ARQUIVO" "$ATALHO"
if ! nginx -t; then desfazer; manual "O Nginx recusou a configuração nova, e ela já foi removida."; fi
nginx -s reload

if ! command -v certbot >/dev/null && command -v apt-get >/dev/null; then
  read -rp "Instalar o Certbot, que cria o HTTPS gratuito? [s/N] " ok
  if [[ "$ok" =~ ^[sS]$ ]]; then apt-get update -q && apt-get install -yq certbot python3-certbot-nginx; fi
fi
if command -v certbot >/dev/null && certbot --nginx -d "$DOMAIN"; then
  echo "Pronto: https://$DOMAIN  (painel: https://$DOMAIN/admin)"
else
  echo "O endereço foi criado, mas ainda sem HTTPS. Não entre no painel antes disso."
  echo "Confira se o DNS de $DOMAIN aponta para este VPS e rode: sudo certbot --nginx -d $DOMAIN"
fi
