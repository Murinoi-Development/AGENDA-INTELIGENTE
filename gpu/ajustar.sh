#!/usr/bin/env bash
# Muda por escrito uma das opções criadas pelo testar.sh.
set -euo pipefail
cd "$(dirname "$0")"
command -v uvx >/dev/null || export PATH="$HOME/.local/bin:$PATH"
[ -d resultados ] || { echo "Rode antes: bash testar.sh"; exit 1; }
escolhida=$(osascript -e "POSIX path of (choose file with prompt \"Escolha a opção que você quer mudar\" of type {\"public.image\"} default location POSIX file \"$PWD/resultados\")")
read -r -p "O que você quer mudar no cabelo? " pedido
uvx --python 3.12 modal run testar_modal.py::mudar --escolhida "$escolhida" --pedido "$pedido"
open resultados 2>/dev/null || true
