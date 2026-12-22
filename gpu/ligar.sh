#!/usr/bin/env bash
# Publica o espelho na Modal e deixa pronto, na área de transferência, o código que o VPS precisa.
# Uso, no Mac: bash ligar.sh https://seusite.com/agenda
set -euo pipefail
cd "$(dirname "$0")"
URL=${1:-}; URL=${URL%/}
[[ "$URL" =~ ^https://[^/]+(/[A-Za-z0-9_-]+)?$ ]] || { echo "Informe o endereço da agenda. Exemplo: bash ligar.sh https://seusite.com/agenda"; exit 1; }
command -v uvx >/dev/null || export PATH="$HOME/.local/bin:$PATH"
command -v uvx >/dev/null || { echo "Instale o uv: curl -LsSf https://astral.sh/uv/install.sh | sh"; exit 1; }
modal() { uvx --python 3.12 modal "$@"; }
umask 077; tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

echo "No painel da agenda, em Ajustes > Espelho de IA, toque em \"Criar chave da GPU\" e copie."
read -rsp "Cole a chave aqui (ela não aparece na tela) e aperte Enter: " CHAVE; echo
[[ "$CHAVE" =~ ^[A-Za-z0-9_-]{20,64}$ ]] || { echo "Essa chave não parece certa. Copie de novo no painel."; exit 1; }
codigo=$(printf 'header = "Authorization: Bearer %s"\n' "$CHAVE" | curl -sS -K - -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -A espelho-gpu -d '{}' "$URL/api/worker/next")
case $codigo in 200) echo "Chave conferida com a agenda.";; 401) echo "A agenda recusou a chave. Crie outra no painel e rode de novo."; exit 1;; *) echo "A agenda respondeu $codigo em $URL. Confira o endereço."; exit 1;; esac

printf '{"AGENDA_URL":"%s","CHAVE_GPU":"%s"}' "$URL" "$CHAVE" > "$tmp/segredo.json"
modal secret create espelho-agenda --from-json "$tmp/segredo.json" --force >/dev/null
echo "Conferindo os modelos (rápido se você já fez o teste) e publicando."
modal run modal_app.py::baixar
modal deploy modal_app.py
modal workspace proxy-tokens create --name agenda-espelho --json > "$tmp/token.json"
cat > "$tmp/codigo.py" <<'P'
import json, sys
import modal
token = json.load(open(sys.argv[1]))
print(modal.Function.from_name("espelho-agenda", "acordar").get_web_url(), token["Modal-Key"], token["Modal-Secret"])
P
uvx --python 3.12 --from modal python "$tmp/codigo.py" "$tmp/token.json" > "$tmp/codigo"
read -r ENDERECO WK WS < "$tmp/codigo"
echo "Testando: a GPU liga por cerca de um minuto."
resposta=$(printf 'header = "Modal-Key: %s"\nheader = "Modal-Secret: %s"\n' "$WK" "$WS" | curl -sS -K - -m 90 -o /dev/null -w '%{http_code}' -X POST "$ENDERECO")
[ "$resposta" = 200 ] || { echo "A Modal respondeu $resposta. Mande um print desta tela."; exit 1; }
pbcopy < "$tmp/codigo"
echo
echo "Pronto na Modal. O código para o VPS foi copiado; ele é secreto, não envie a ninguém."
echo "Agora, no terminal do VPS, rode: cd /root/agenda && git pull && bash deploy/ligar-espelho.sh"
