#!/usr/bin/env bash
# Assistente por voz na GPU (Modal): Ollama + faster-whisper + Kokoro. Testa na própria GPU e publica, tudo a partir deste servidor.
#   sudo bash deploy/ligar-voz.sh            liga, ou testa e publica de novo
#   sudo bash deploy/ligar-voz.sh desligar   esconde a conversa no painel e para a GPU
# Depois da primeira vez, atualizar.sh chama este programa sozinho quando a voz muda.
set -euo pipefail
cd "$(dirname "$0")/.."
ACAO=${1:-ligar}
versao() { (cd gpu && sha256sum voz.py voz_modal.py requirements-voz.txt) | sha256sum | cut -c1-16; }
case $ACAO in ligar|desligar|atualizar) ;; versao) versao; exit;; *) sed -n '2,5s/^# \?//p' "$0"; exit 1;; esac
[ "$(id -u)" = 0 ] || { echo "Rode com sudo."; exit 1; }
[ -f .env ] || { echo "A agenda não está instalada nesta pasta."; exit 1; }
umask 077; mkdir -p .gpu
exec 7>.gpu/trava-voz; flock -n 7 || { echo "Já há um teste ou publicação em andamento."; exit 1; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
valor() { sed -n "s/^$1=//p" .env; }
gravar() { { grep -vE '^(VOZ_URL|VOZ_KEY|VOZ_SECRET|VOZ_MODELO|OPENAI_API_KEY)=' .env || true; [ $# -eq 0 ] || printf '%s\n' "$@"; } > .env.novo; mv .env.novo .env; }
subir() { VERSAO=$(git rev-parse --short HEAD 2>/dev/null || true) docker compose up -d --build --wait app; }
VERSAO_VOZ=$(versao)
[ "$ACAO" != atualizar ] || echo "$VERSAO_VOZ" > .gpu/voz-tentada

docker build -q -t agenda-publicar - >/dev/null <<'D'
FROM python:3.12-slim
RUN pip install --no-cache-dir modal==1.7.1
ENV MODAL_CONFIG_PATH=/conta/modal.toml PYTHONDONTWRITEBYTECODE=1
WORKDIR /gpu
D
na_modal() { docker run --rm -i -v "$PWD/gpu:/gpu" -v "$PWD/.gpu:/conta" -v "$tmp:/segredos" agenda-publicar "$@"; }

if [ "$ACAO" = desligar ]; then
  gravar; rm -f .gpu/voz-publicada; subir
  [ ! -s .gpu/modal.toml ] || na_modal modal app stop voz-agenda --yes || echo "Confira em modal.com se o app voz-agenda parou."
  echo "Conversa por voz desligada. O comando de voz comum continua."; exit 0
fi
if [ ! -s .gpu/modal.toml ]; then
  [ "$ACAO" != atualizar ] || { echo "Falta autorizar a Modal. Rode: sudo bash deploy/ligar-voz.sh"; exit 1; }
  echo "Autorize este servidor na sua conta da Modal. Abra o link que vai aparecer e confirme."
  docker run --rm -it -v "$PWD/.gpu:/conta" agenda-publicar modal token new
  [ -s .gpu/modal.toml ] || { echo "A Modal não foi autorizada. Rode de novo."; exit 1; }
fi

# Conta à agenda como foi o teste, para aparecer em Ajustes. Se não der, o resto segue igual.
registrar() {
  { echo "$1"; { grep -E '^(ok |FALHA|Partida)|não ligou|não rodou' "$tmp/prova" || tail -n 3 "$tmp/prova"; } | tail -n 12 | cut -c1-300; } | docker compose exec -T app node -e '
    const [first, ...lines] = require("fs").readFileSync(0, "utf8").trim().split("\n"), file = require("path").join(require("path").dirname(process.env.DB_PATH), "voz.json");
    require("fs").writeFileSync(file, JSON.stringify({ passed: first === "aprovado", at: new Date().toISOString(), lines }));' >/dev/null 2>&1 || true
}
trap 'echo; echo "Interrompido. Nada foi publicado agora."; exit 130' INT
echo "1/3 Preparando os programas e testando na GPU. Pode levar até 10 minutos; cada etapa aparece aqui."
# Ao ser interrompida, a Modal encerra sem acusar erro: só vale a linha que a própria prova escreve no fim.
na_modal timeout 900 modal run voz_modal.py::testar 2>&1 | tee "$tmp/prova" || true
grep -q '^PROVA APROVADA' "$tmp/prova" || { registrar reprovado; echo "O teste falhou. Nada foi publicado, e a agenda continua igual."; exit 1; }
echo "2/3 Teste aprovado. Publicando."
na_modal modal deploy voz_modal.py

if [ -z "$(valor VOZ_URL)" ]; then
  echo "3/3 Ligando a agenda à GPU."
  cat > "$tmp/codigo.py" <<'P'
import os, sys
import modal
from modal.config import config
chave, segredo = os.environ.get("CHAVE", ""), os.environ.get("SEGREDO", "")
if not chave:
    conta = modal.Workspace.from_context()
    token = conta.proxy_tokens.create(name="agenda-voz")
    ambiente = os.environ.get("MODAL_ENVIRONMENT") or config.get("environment") or "main"
    try:  # em algumas contas, a chave nasce sem acesso a nenhum ambiente
        conta.proxy_tokens.allow(token.token_id, ambiente)
    except Exception as e:
        print(f"(liberação para o ambiente {ambiente}: {type(e).__name__})", file=sys.stderr)
    chave, segredo = token.token_id, token.token_secret
print(modal.Cls.from_name("voz-agenda", "Voz")().web.get_web_url(), chave, segredo)
P
  # A chave que a agenda já usa para o espelho serve para a mesma conta. Vai por arquivo, fora da lista de processos.
  { echo "CHAVE=$(valor MODAL_KEY)"; echo "SEGREDO=$(valor MODAL_SECRET)"; } > "$tmp/chaves"
  docker run --rm --env-file "$tmp/chaves" -v "$PWD/.gpu:/conta" -v "$tmp:/segredos" agenda-publicar python /segredos/codigo.py > "$tmp/codigo"
  read -r ENDERECO WK WS < "$tmp/codigo"
  [[ "$ENDERECO" == https://* && -n "$WK" && -n "$WS" ]] || { echo "A Modal não informou o endereço da GPU. Rode de novo."; exit 1; }
  for tentativa in 1 2 3 4 5 6; do
    codigo=$(printf 'header = "Modal-Key: %s"\nheader = "Modal-Secret: %s"\n' "$WK" "$WS" | curl -sL -K - -m 150 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{}' "$ENDERECO/pronto" || true)
    [ "$codigo" != 200 ] || break
    echo "A GPU ainda está ligando (resposta $codigo). Tentativa $tentativa de 6."
    sleep 5
  done
  [ "$codigo" = 200 ] || { echo "A GPU não respondeu. Últimos registros:"; na_modal timeout 40 modal app logs voz-agenda --since 20m --tail 40 || true; exit 1; }
  cp -p .env .env.antes; gravar "VOZ_URL=$ENDERECO" "VOZ_KEY=$WK" "VOZ_SECRET=$WS"
  subir || { mv .env.antes .env; subir; echo "A agenda não aceitou a mudança e voltou ao que era."; exit 1; }
  rm -f .env.antes
fi
echo "$VERSAO_VOZ" > .gpu/voz-publicada
registrar aprovado
echo "Pronto. No painel, toque no microfone e em \"Conversar com a assistente\"."
