#!/usr/bin/env bash
# Testa o espelho na GPU (Modal) e publica, tudo a partir deste servidor. A versão nova só entra no ar se o teste passar.
#   sudo bash deploy/ligar-gpu.sh            liga, ou testa e publica de novo
#   sudo bash deploy/ligar-gpu.sh testar     só testa, sem publicar
#   sudo bash deploy/ligar-gpu.sh chave      troca a chave da GPU criada no painel
#   sudo bash deploy/ligar-gpu.sh licenca    troca o token da Hugging Face
# Depois da primeira vez, atualizar.sh chama este programa sozinho quando o espelho muda.
set -euo pipefail
cd "$(dirname "$0")/.."
ACAO=${1:-ligar}
versao() { (cd gpu && sha256sum composicao.py fill.py worker.py modal_app.py requirements.txt) | sha256sum | cut -c1-16; }
case $ACAO in ligar|testar|chave|licenca|atualizar) ;; versao) versao; exit;; *) sed -n '2,7s/^# \?//p' "$0"; exit 1;; esac
[ "$(id -u)" = 0 ] || { echo "Rode com sudo."; exit 1; }
[ -f .env ] || { echo "A agenda não está instalada nesta pasta."; exit 1; }
umask 077; mkdir -p .gpu gpu/resultados
exec 8>.gpu/trava; flock -n 8 || { echo "Já há um teste ou publicação em andamento."; exit 1; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
valor() { sed -n "s/^$1=//p" .env; }
limpo() { printf '%s' "$1" | tr -d '[:space:]'; }
VERSAO=$(versao)
[ "$ACAO" != atualizar ] || echo "$VERSAO" > .gpu/tentada

docker build -q -t agenda-publicar - >/dev/null <<'D'
FROM python:3.12-slim
RUN pip install --no-cache-dir modal==1.7.1
ENV MODAL_CONFIG_PATH=/conta/modal.toml PYTHONDONTWRITEBYTECODE=1
WORKDIR /gpu
D
na_modal() { docker run --rm -i -v "$PWD/gpu:/gpu" -v "$PWD/.gpu:/conta" -v "$tmp:/segredos" agenda-publicar "$@"; }

if [ ! -s .gpu/modal.toml ]; then
  echo "Primeiro, autorize este servidor na sua conta da Modal. Abra no celular ou no computador o link que vai aparecer e confirme."
  docker run --rm -it -v "$PWD/.gpu:/conta" agenda-publicar modal token new
  [ -s .gpu/modal.toml ] || { echo "A Modal não foi autorizada. Rode de novo."; exit 1; }
fi
na_modal modal secret list --json > "$tmp/lista.json" || { echo "A Modal recusou o acesso. Apague .gpu/modal.toml e rode de novo."; exit 1; }
tem() { grep -q "\"$1\"" "$tmp/lista.json"; }
precisa_de_gente() { [ "$ACAO" != atualizar ] || { echo "Falta uma chave. Rode: sudo bash deploy/ligar-gpu.sh"; exit 1; }; }

if ! tem espelho-hf || [ "$ACAO" = licenca ]; then
  precisa_de_gente
  cat <<'T'

O Flux.1 Fill e o Redux exigem aceitar a licença da Black Forest Labs. Ela é NÃO COMERCIAL:
para atender clientes do salão, é preciso contratar a licença comercial em https://bfl.ai/licensing
1. Entre em huggingface.co e aceite nas duas páginas:
   https://huggingface.co/black-forest-labs/FLUX.1-Fill-dev
   https://huggingface.co/black-forest-labs/FLUX.1-Redux-dev
2. Crie um token do tipo Read em https://huggingface.co/settings/tokens
T
  read -rsp "Cole o token (ele não aparece na tela) e aperte Enter: " HF; echo; HF=$(limpo "$HF")
  [[ "$HF" =~ ^hf_[A-Za-z0-9]{20,}$ ]] || { echo "Isso não parece um token da Hugging Face. Ele começa com hf_."; exit 1; }
  for arquivo in FLUX.1-Fill-dev/resolve/main/ae.safetensors FLUX.1-Redux-dev/resolve/main/flux1-redux-dev.safetensors; do
    codigo=$(printf 'header = "Authorization: Bearer %s"\n' "$HF" | curl -sS -K - -I -m 30 -o /dev/null -w '%{http_code}' "https://huggingface.co/black-forest-labs/$arquivo" || true)
    case $codigo in 200|30[1278]) ;; 401) echo "Token recusado. Copie de novo."; exit 1;; 403) echo "Falta aceitar a licença em huggingface.co/black-forest-labs/${arquivo%%/*}"; exit 1;; *) echo "A Hugging Face respondeu $codigo. Tente de novo."; exit 1;; esac
  done
  printf '{"HF_TOKEN":"%s"}' "$HF" > "$tmp/hf.json"
  na_modal modal secret create espelho-hf --from-json /segredos/hf.json --force >/dev/null; rm "$tmp/hf.json"
  echo "Licença conferida."
fi

if ! tem espelho-agenda || [ "$ACAO" = chave ]; then
  precisa_de_gente
  URL="https://$(valor DOMAIN)$(valor BASE_PATH)"
  echo; echo "No painel da agenda, em Ajustes > Espelho de IA, toque em \"Criar chave da GPU\" e copie."
  read -rsp "Cole a chave aqui (ela não aparece na tela) e aperte Enter: " CHAVE; echo; CHAVE=$(limpo "$CHAVE")
  [[ "$CHAVE" =~ ^[A-Za-z0-9_-]{20,64}$ ]] || { echo "Essa chave não parece certa. Copie de novo no painel."; exit 1; }
  codigo=$(printf 'header = "Authorization: Bearer %s"\n' "$CHAVE" | curl -sS -K - -m 30 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -A espelho-gpu -d '{}' "$URL/api/worker/next" || true)
  case $codigo in 200) echo "Chave conferida com a agenda.";; 401) echo "A agenda recusou a chave. Crie outra no painel e rode de novo."; exit 1;; *) echo "A agenda respondeu $codigo em $URL."; exit 1;; esac
  printf '{"AGENDA_URL":"%s","CHAVE_GPU":"%s"}' "$URL" "$CHAVE" > "$tmp/agenda.json"
  na_modal modal secret create espelho-agenda --from-json /segredos/agenda.json --force >/dev/null; rm "$tmp/agenda.json"
fi

echo "1/3 Baixando os modelos para a Modal. Na primeira vez são cerca de 55 GB; depois é rápido."
na_modal modal run modal_app.py::baixar
echo "2/3 Testando na GPU: uma simulação completa com pessoas inventadas pela IA."
na_modal modal run modal_app.py::testar || { echo "O teste falhou. Nada foi publicado; o espelho que estava no ar continua igual."; exit 1; }
echo "Teste aprovado. Imagens em $PWD/gpu/resultados"
[ "$ACAO" != testar ] || exit 0
echo "3/3 Publicando."
na_modal modal deploy modal_app.py

if [ -z "$(valor MODAL_URL)" ]; then
  cat > "$tmp/codigo.py" <<'P'
import os, sys
import modal
from modal.config import config
conta = modal.Workspace.from_context()
token = conta.proxy_tokens.create(name="agenda-espelho")
ambiente = os.environ.get("MODAL_ENVIRONMENT") or config.get("environment") or "main"
try:  # em algumas contas, a chave nasce sem acesso a nenhum ambiente
    conta.proxy_tokens.allow(token.token_id, ambiente)
except Exception as e:
    print(f"(liberação para o ambiente {ambiente}: {type(e).__name__})", file=sys.stderr)
print(modal.Function.from_name("espelho-agenda", "acordar").get_web_url(), token.token_id, token.token_secret)
P
  na_modal python /segredos/codigo.py > "$tmp/codigo"
  read -r ENDERECO WK WS < "$tmp/codigo"
  echo "Testando a ligação entre a agenda e a GPU; pode levar um minuto."
  for _ in $(seq 15); do
    codigo=$(printf 'header = "Modal-Key: %s"\nheader = "Modal-Secret: %s"\n' "$WK" "$WS" | curl -sS -K - -m 90 -o /dev/null -w '%{http_code}' -X POST "$ENDERECO" || true)
    [ "$codigo" = 401 ] || break
    sleep 5
  done
  [ "$codigo" = 200 ] || { echo "A Modal respondeu $codigo. Rode de novo em alguns minutos."; exit 1; }
  { grep -v '^MODAL_' .env || true; printf 'MODAL_URL=%s\nMODAL_KEY=%s\nMODAL_SECRET=%s\n' "$ENDERECO" "$WK" "$WS"; } > .env.novo
  mv .env.novo .env
  VERSAO=$(git rev-parse --short HEAD 2>/dev/null || true) docker compose up -d --build --wait app
fi
echo "$VERSAO" > .gpu/publicada
echo "Espelho no ar com o Flux.1 Fill. No painel, em Ajustes > Espelho de IA, confira se \"Mostrar o espelho no agendamento\" está marcado."
