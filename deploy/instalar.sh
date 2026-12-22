#!/usr/bin/env bash
# Instala ou atualiza a agenda no VPS. Pode ser executado de novo sem perder dados.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$(uname -s)" != Linux ]; then
  echo "Este computador não é o VPS. Nada foi instalado."
  echo "Abra o terminal do servidor (na Hostinger: VPS > Gerenciar > Terminal) e rode o comando lá."
  exit 1
fi
[ "$(id -u)" = 0 ] || { echo "Rode com sudo: sudo bash deploy/instalar.sh"; exit 1; }

if ! docker compose version >/dev/null 2>&1; then
  if command -v docker >/dev/null; then echo "Docker encontrado sem o Compose. Instale o pacote docker-compose-plugin e rode de novo."; exit 1; fi
  read -rp "O Docker não está instalado. Instalar pelo script oficial? [s/N] " ok
  [[ "$ok" =~ ^[sS]$ ]] || exit 1
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh && sh /tmp/get-docker.sh
fi

if [ ! -f .env ]; then
  # Pode vir pronto: sudo DOMAIN=agenda.seusite.com.br bash deploy/instalar.sh
  [ -n "${DOMAIN:-}" ] || read -rp "Domínio da agenda (ex.: agenda.seusite.com.br): " DOMAIN
  read -rp "E-mail para entrar no painel: " ADMIN_EMAIL
  [[ "$DOMAIN" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || { echo "Domínio inválido. Informe sem https:// e sem barras."; exit 1; }
  [[ "$ADMIN_EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || { echo "E-mail inválido."; exit 1; }

  # Opcional, para publicar dentro de um site que já existe: BASE_PATH=/agenda
  BASE_PATH=${BASE_PATH:-}
  [[ -z "$BASE_PATH" || "$BASE_PATH" =~ ^/[A-Za-z0-9_-]+$ ]] || { echo "BASE_PATH deve ser como /agenda."; exit 1; }

  porta_ocupada() { ss -Hltn "sport = :$1" | grep -q .; }
  APP_PORT=3000
  while porta_ocupada "$APP_PORT"; do APP_PORT=$((APP_PORT + 1)); done
  PERFIL=https
  if [ -n "$BASE_PATH" ] || porta_ocupada 80 || porta_ocupada 443; then PERFIL=""; fi
  # Traefik em Docker: a agenda entra como mais um serviço, sem alterar os outros.
  EXTRA=""
  TRAEFIK=$(docker ps --format '{{.ID}} {{.Image}}' | grep -E '[ /]traefik(:|@|$)' | head -1 | cut -d' ' -f1 || true)
  if [ -n "$TRAEFIK" ]; then
    ARGS=$(docker inspect "$TRAEFIK" --format '{{range .Args}}{{println .}}{{end}}')
    ENTRADA=$(sed -nE 's/^--entry[pP]oints\.([^.]+)\.address=:443$/\1/p' <<<"$ARGS" | head -1)
    CERT=$(sed -nE 's/^--certificates[rR]esolvers\.([^.]+)\..*/\1/p' <<<"$ARGS" | head -1)
    if [ -n "$ENTRADA" ] && [ -n "$CERT" ] && grep -q '^--providers\.docker' <<<"$ARGS"; then
      PERFIL=""
      ROTA="Host(\`$DOMAIN\`)"
      [ -z "$BASE_PATH" ] || ROTA="$ROTA && (Path(\`$BASE_PATH\`) || PathPrefix(\`$BASE_PATH/\`))"
      EXTRA=$(printf "COMPOSE_FILE=compose.yaml:compose.traefik.yaml\nROTA='%s'\nTRAEFIK_ENTRADA=%s\nTRAEFIK_CERT=%s" "$ROTA" "$ENTRADA" "$CERT")
      echo "Encontrei o Traefik. A agenda vai atender só https://$DOMAIN$BASE_PATH; os outros endereços não mudam."
    fi
  fi
  (umask 077; printf 'DOMAIN=%s\nADMIN_EMAIL=%s\nAPP_PORT=%s\nCOMPOSE_PROFILES=%s\nBASE_PATH=%s\n' "$DOMAIN" "$ADMIN_EMAIL" "$APP_PORT" "$PERFIL" "$BASE_PATH" > .env; [ -z "$EXTRA" ] || echo "$EXTRA" >> .env)
fi
valor() { sed -n "s/^$1=//p" .env; }
DOMAIN=$(valor DOMAIN); APP_PORT=$(valor APP_PORT); PERFIL=$(valor COMPOSE_PROFILES); BASE_PATH=$(valor BASE_PATH)

# O domínio precisa apontar para este VPS antes de pedir o certificado.
if ! getent ahostsv4 "$DOMAIN" >/dev/null; then
  echo "Atenção: $DOMAIN ainda não existe no DNS. Crie um registro A com o IP deste VPS: $(hostname -I | cut -d' ' -f1)"
  echo "A agenda será instalada, mas o endereço só abre depois disso."
fi

# Responde pelo próprio VPS, sem depender de DNS nem de Cloudflare.
situacao() { curl -sk --noproxy '*' -o /dev/null -m 5 -w '%{http_code}' --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN$1" || true; }
ANTES=""
if [ -n "$BASE_PATH" ]; then ANTES=$(situacao /); fi

VERSAO=$(git rev-parse --short HEAD 2>/dev/null || true); export VERSAO
docker compose up -d --build --wait
echo
docker compose logs --no-log-prefix app | grep -A3 "Primeiro acesso" || true
if [ -n "$(valor ROTA)" ]; then
  for _ in $(seq 20); do [ "$(situacao "$BASE_PATH/api/health")" = 200 ] && break; sleep 2; done
  if [ -n "$ANTES" ] && [ "$(situacao /)" != "$ANTES" ]; then
    docker compose stop app
    echo "O site $DOMAIN mudou de comportamento, então desliguei a agenda para ele voltar ao normal. Envie esta tela para quem está ajudando."
    exit 1
  fi
  if [ "$(situacao "$BASE_PATH/api/health")" = 200 ]; then
    echo "Pronto: https://$DOMAIN$BASE_PATH  (painel: https://$DOMAIN$BASE_PATH/admin)"
    [ -z "$ANTES" ] || echo "O site https://$DOMAIN continua respondendo como antes ($ANTES)."
  else
    echo "A agenda está ligada, mas o Traefik ainda não a encaminhou. Os outros sites não foram alterados. Envie esta tela para quem está ajudando."
  fi
elif [ -n "$PERFIL" ]; then
  echo "Pronto: https://$DOMAIN  (painel: https://$DOMAIN/admin)"
  echo "Se não abrir, confira se o DNS do domínio aponta para o IP deste VPS e se as portas 80 e 443 estão liberadas no firewall da Hostinger."
elif [ -n "$BASE_PATH" ]; then
  echo "A agenda está ligada na porta interna $APP_PORT. O site $DOMAIN não foi alterado."
  echo "Falta encaminhar $DOMAIN$BASE_PATH para ela. Trecho para Nginx, dentro do 'server' desse site: deploy/nginx-caminho.conf"
else
  echo "A agenda está ligada na porta interna $APP_PORT. Falta ligar https://$DOMAIN a ela."
  bash deploy/ligar-nginx.sh "$DOMAIN" "$APP_PORT"
fi
