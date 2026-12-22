#!/usr/bin/env bash
# Liga a agenda à GPU na Modal. Recebe o código criado por gpu/ligar.sh, sem mostrá-lo na tela.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "A agenda não está instalada nesta pasta."; exit 1; }
read -rsp "Cole o código copiado no Mac (ele não aparece na tela) e aperte Enter: " ENDERECO CHAVE SEGREDO; echo
[[ "$ENDERECO" =~ ^https://[A-Za-z0-9.-]+\.modal\.run/?$ && "$CHAVE" =~ ^wk-[A-Za-z0-9_-]+$ && "$SEGREDO" =~ ^ws-[A-Za-z0-9_-]+$ ]] \
  || { echo "O código não está completo. Rode de novo o gpu/ligar.sh no Mac e cole aqui."; exit 1; }
umask 077
grep -v '^MODAL_' .env > .env.novo || true
printf 'MODAL_URL=%s\nMODAL_KEY=%s\nMODAL_SECRET=%s\n' "$ENDERECO" "$CHAVE" "$SEGREDO" >> .env.novo
mv .env.novo .env
VERSAO=$(git rev-parse --short HEAD 2>/dev/null || true); export VERSAO
docker compose up -d --build --wait
echo "Espelho ligado. No painel, em Ajustes > Espelho de IA, escolha o limite por dia e marque \"Mostrar o espelho no agendamento\"."
