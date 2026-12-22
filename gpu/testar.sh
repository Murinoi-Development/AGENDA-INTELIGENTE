#!/usr/bin/env bash
# Testa o espelho no Mac: abre uma janela para escolher cada foto e mostra o resultado.
set -euo pipefail
cd "$(dirname "$0")"
command -v uvx >/dev/null || export PATH="$HOME/.local/bin:$PATH"
command -v uvx >/dev/null || { echo "Instale o uv: curl -LsSf https://astral.sh/uv/install.sh | sh"; exit 1; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
escolher() { osascript -e "POSIX path of (choose file with prompt \"$1\" of type {\"public.image\"})"; }
exemplo=$(escolher "1 de 2: foto de EXEMPLO do cabelo desejado")
atual=$(escolher "2 de 2: foto da pessoa HOJE, de frente")
# Converte HEIC do iPhone; os originais não são alterados.
sips -s format jpeg "$atual" --out "$tmp/atual.jpg" >/dev/null
sips -s format jpeg "$exemplo" --out "$tmp/exemplo.jpg" >/dev/null
uvx --python 3.12 modal run testar_modal.py --exemplo "$tmp/exemplo.jpg" --atual "$tmp/atual.jpg" --modo "${1:-ambos}"
open resultados 2>/dev/null || true
