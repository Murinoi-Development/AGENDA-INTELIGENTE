#!/usr/bin/env bash
# Liga a conversa com inteligência artificial. As chaves são digitadas sem aparecer na tela e ficam só no .env deste servidor.
#   bash deploy/ligar-ia.sh           gratuita (Cloudflare)
#   bash deploy/ligar-ia.sh paga      Anthropic, cobrada por uso
#   bash deploy/ligar-ia.sh desligar
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "A agenda não está instalada nesta pasta."; exit 1; }
gravar() { umask 077; { grep -vE '^(ANTHROPIC_API_KEY|IA_MODELO|CF_CONTA|CF_TOKEN)=' .env || true; [ $# -eq 0 ] || printf '%s\n' "$@"; } > .env.novo; mv .env.novo .env; }
subir() { VERSAO=$(git rev-parse --short HEAD 2>/dev/null || true); export VERSAO; docker compose up -d --build --wait app; }
desfazer() { mv .env.antes .env; subir; echo "A IA não foi ligada, e a agenda voltou a funcionar como antes."; exit 1; }
limpo() { printf '%s' "$1" | tr -d '[:space:]'; }

case "${1:-}" in
  desligar) gravar; subir; echo "IA desligada. A atendente voltou às regras fixas."; exit 0;;
  paga)
    echo "Qual modelo? 1) Mais inteligente   2) Econômico, cerca de 40 vezes mais barato"
    read -rp "Digite 1 ou 2: " opcao
    case $opcao in 1) MODELO=claude-opus-5-6;; 2) MODELO=claude-haiku-5-5;; *) echo "Escolha 1 ou 2."; exit 1;; esac
    read -rsp "Cole a chave da Anthropic (ela não aparece na tela) e aperte Enter: " CHAVE; echo; CHAVE=$(limpo "$CHAVE")
    [[ "$CHAVE" =~ ^sk-ant-[A-Za-z0-9_-]{20,}$ ]] || { echo "Isso não parece uma chave da Anthropic. Ela começa com sk-ant-."; exit 1; }
    cp -p .env .env.antes; gravar "ANTHROPIC_API_KEY=$CHAVE" "IA_MODELO=$MODELO";;
  "")
    read -rp "Cole o Account ID da Cloudflare e aperte Enter: " CONTA; CONTA=$(limpo "$CONTA")
    [[ "$CONTA" =~ ^[0-9a-f]{32}$ ]] || { echo "O Account ID tem 32 letras e números. Copie de novo."; exit 1; }
    read -rsp "Cole o token do Workers AI (ele não aparece na tela) e aperte Enter: " TOKEN; echo; TOKEN=$(limpo "$TOKEN")
    [[ "$TOKEN" =~ ^[A-Za-z0-9_-]{30,}$ ]] || { echo "Isso não parece um token da Cloudflare. Copie de novo."; exit 1; }
    cp -p .env .env.antes; gravar "CF_CONTA=$CONTA" "CF_TOKEN=$TOKEN";;
  *) echo "Use: bash deploy/ligar-ia.sh [paga|desligar]"; exit 1;;
esac

subir || desfazer
[ "${1:-}" = paga ] || echo "Aplicando a prova nos modelos gratuitos. Leva cerca de um minuto..."
SAIDA=$(docker compose exec -T app node --disable-warning=ExperimentalWarning server/testar-ia.js 2>&1) || { echo "$SAIDA"; desfazer; }
echo "$SAIDA" | grep -v '^MODELO=' || true
ESCOLHIDO=$(sed -n 's/^MODELO=//p' <<< "$SAIDA")
if [ -n "$ESCOLHIDO" ]; then gravar "CF_CONTA=$CONTA" "CF_TOKEN=$TOKEN" "IA_MODELO=$ESCOLHIDO"; subir; fi
rm -f .env.antes
echo "Pronto: a atendente já conversa com IA. Acompanhe o uso em Ajustes > Atendente virtual."
