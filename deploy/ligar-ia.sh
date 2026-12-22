#!/usr/bin/env bash
# Liga a conversa com inteligência artificial. A chave é digitada sem aparecer na tela e fica só no .env deste servidor.
# Desligar: bash deploy/ligar-ia.sh desligar
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "A agenda não está instalada nesta pasta."; exit 1; }
gravar() { umask 077; { grep -vE '^(ANTHROPIC_API_KEY|IA_MODELO)=' .env || true; printf '%s' "$1"; } > .env.novo; mv .env.novo .env; }
subir() { VERSAO=$(git rev-parse --short HEAD 2>/dev/null || true); export VERSAO; docker compose up -d --build --wait app; }
if [ "${1:-}" = desligar ]; then gravar ""; subir; echo "IA desligada. A atendente voltou às regras fixas."; exit 0; fi

echo "Qual modelo? 1) Mais inteligente e humano   2) Econômico, cerca de 40 vezes mais barato"
read -rp "Digite 1 ou 2: " opcao
case $opcao in 1) MODELO=claude-opus-5-6;; 2) MODELO=claude-haiku-5-5;; *) echo "Escolha 1 ou 2."; exit 1;; esac
read -rsp "Cole a chave da Anthropic (ela não aparece na tela) e aperte Enter: " CHAVE; echo
[[ "$CHAVE" =~ ^sk-ant-[A-Za-z0-9_-]{20,}$ ]] || { echo "Isso não parece uma chave da Anthropic. Ela começa com sk-ant-."; exit 1; }
cp -p .env .env.antes
gravar "$(printf 'ANTHROPIC_API_KEY=%s\nIA_MODELO=%s\n_' "$CHAVE" "$MODELO" | sed '$d')"$'\n'
subir
if docker compose exec -T app node server/testar-ia.js; then
  rm -f .env.antes; echo "Pronto: a atendente já conversa com IA. Acompanhe o gasto e o limite em Ajustes > Atendente virtual."
else
  mv .env.antes .env; subir; echo "A IA não foi ligada, e a agenda voltou a funcionar como antes."; exit 1
fi
