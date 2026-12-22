#!/usr/bin/env bash
# Leva a versão mais nova do GitHub para a agenda, sozinho. Quem chama é o temporizador criado por atualizar-sozinho.sh.
# Ordem: baixa, testa, copia os dados, troca, confere. Se a versão nova não responder, volta para a anterior.
set -euo pipefail

aviso() { echo "$(date '+%d/%m %H:%M') $*"; }
valor() { sed -n "s/^$1=//p" .env; }
saude() { curl -fsS --noproxy '*' -m 5 "http://127.0.0.1:$PORTA/api/health" 2>/dev/null || true; }
subir() { VERSAO=$(git rev-parse --short HEAD) docker compose up -d --build --wait app; }
# Mudança no espelho: testa e publica na GPU em separado, sem segurar o site. Uma tentativa por versão.
espelho() {
  [ -f .gpu/modal.toml ] && [ -f .gpu/publicada ] || return 0 # GPU ainda não ligada por aqui
  local versao; versao=$(bash deploy/ligar-gpu.sh versao)
  [ "$versao" != "$(cat .gpu/publicada)" ] && [ "$versao" != "$(cat .gpu/tentada 2>/dev/null)" ] || return 0
  command -v systemd-run >/dev/null || return 0
  systemd-run -q --collect --unit=agenda-gpu /bin/bash "$PWD/deploy/ligar-gpu.sh" atualizar \
    && aviso "Espelho: testando a versão nova na GPU. Acompanhe: journalctl -u agenda-gpu -f" || true
}
# O mesmo para a assistente por voz, que é um programa separado na GPU.
voz() {
  [ -f .gpu/modal.toml ] && [ -f .gpu/voz-publicada ] || return 0
  local versao; versao=$(bash deploy/ligar-voz.sh versao)
  [ "$versao" != "$(cat .gpu/voz-publicada)" ] && [ "$versao" != "$(cat .gpu/voz-tentada 2>/dev/null)" ] || return 0
  command -v systemd-run >/dev/null || return 0
  systemd-run -q --collect --unit=agenda-voz /bin/bash "$PWD/deploy/ligar-voz.sh" atualizar \
    && aviso "Voz: testando a versão nova na GPU. Acompanhe: journalctl -u agenda-voz -f" || true
}

principal() {
  cd "$(dirname "$0")/.."
  exec 9>.git/atualizacao.lock; flock -n 9 || exit 0
  PORTA=$(valor APP_PORT); local ramo antiga nova recusada=.git/versao-recusada
  ramo=$(git symbolic-ref --short HEAD); antiga=$(git rev-parse HEAD)
  git fetch -q origin "$ramo"; nova=$(git rev-parse FETCH_HEAD)
  [ "$nova" != "$antiga" ] || exit 0
  [ "$nova" != "$(cat "$recusada" 2>/dev/null)" ] || exit 0 # já falhou; espera a próxima correção
  if ! git merge-base --is-ancestor "$antiga" "$nova"; then
    aviso "O histórico do GitHub divergiu desta pasta. Nada foi alterado."; echo "$nova" > "$recusada"; exit 1
  fi

  if ! git diff --quiet HEAD; then
    aviso "Há arquivos alterados à mão nesta pasta. Nada foi atualizado."; echo "$nova" > "$recusada"; exit 1
  fi

  # Só reinicia quando a mudança é do site. App, GPU e guias não mexem no servidor.
  if git diff --quiet "$antiga" "$nova" -- server public package.json package-lock.json Dockerfile .dockerignore compose.yaml compose.traefik.yaml; then
    git merge -q --ff-only "$nova"; aviso "Versão ${nova:0:7}: sem mudança no site."; espelho; voz; exit 0
  fi
  # As fotos do espelho ficam só na memória: não interrompe uma simulação, por até 20 minutos.
  if saude | grep -qE '"busy":[1-9]'; then
    [ -n "$(find .git/esperando -mmin +20 2>/dev/null)" ] || { [ -e .git/esperando ] || touch .git/esperando; exit 0; }
  fi
  rm -f .git/esperando

  aviso "Versão ${nova:0:7}: testando."
  PROVA=$(mktemp -d); trap 'rm -rf "$PROVA"' EXIT
  git archive "$nova" server public test package.json | tar -x -C "$PROVA"; chmod -R a+rX "$PROVA"
  if ! docker run --rm --network none --memory 512m -u node -v "$PROVA:/prova:ro" -w /prova node:22-alpine \
      sh -c 'node --disable-warning=ExperimentalWarning --test test/*.test.js' > .git/testes.log 2>&1; then
    echo "$nova" > "$recusada"; aviso "Os testes falharam; o site continua na versão ${antiga:0:7}. Detalhes em .git/testes.log"; exit 1
  fi
  docker compose exec -T app sh -c 'rm -f data/antes-da-atualizacao.db && node --disable-warning=ExperimentalWarning -e "
    new (require(\"node:sqlite\").DatabaseSync)(process.env.DB_PATH).exec(\"VACUUM INTO \x27/app/data/antes-da-atualizacao.db\x27\")"' \
    || { aviso "Não consegui copiar os dados antes de atualizar. Tento de novo em instantes."; exit 1; }

  git merge -q --ff-only "$nova"
  if subir > .git/subida.log 2>&1 && saude | grep -q '"ok":true'; then
    aviso "Site atualizado de ${antiga:0:7} para ${nova:0:7}."; espelho; voz
  else
    echo "$nova" > "$recusada"
    aviso "A versão ${nova:0:7} não respondeu. Voltando para ${antiga:0:7}."
    git reset -q --hard "$antiga"
    subir >> .git/subida.log 2>&1 && aviso "Versão ${antiga:0:7} no ar de novo." || aviso "Falha ao voltar. Rode: bash deploy/instalar.sh"
    exit 1
  fi
}
principal "$@"; exit
