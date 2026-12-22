#!/usr/bin/env bash
# Liga a atualização automática: a cada 2 minutos o servidor confere o GitHub e publica o que mudou.
# Desligar: bash deploy/atualizar-sozinho.sh desligar
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(id -u)" = 0 ] || { echo "Rode com sudo."; exit 1; }
NOME=agenda-atualizar PASTA=$PWD DESTINO=${SYSTEMD_DIR:-/etc/systemd/system}
if [ "${1:-}" = desligar ]; then
  systemctl disable --now "$NOME.timer"; echo "Atualização automática desligada."; exit 0
fi
[ -f .env ] || { echo "Instale a agenda antes: bash deploy/instalar.sh"; exit 1; }
[[ "$PASTA" != *[[:space:]]* ]] || { echo "Mova a agenda para uma pasta sem espaços no nome."; exit 1; }
cat > "$DESTINO/$NOME.service" <<U
[Unit]
Description=Atualiza a agenda com a versao do GitHub
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/bin/bash $PASTA/deploy/atualizar.sh
TimeoutStartSec=20min
Nice=10
U
cat > "$DESTINO/$NOME.timer" <<U
[Unit]
Description=Confere a cada 2 minutos se ha versao nova da agenda

[Timer]
OnActiveSec=10s
OnBootSec=2min
OnUnitInactiveSec=2min

[Install]
WantedBy=timers.target
U
systemctl daemon-reload
systemctl enable --now "$NOME.timer"
echo "Atualização automática ligada. Para ver o que ela fez: journalctl -u $NOME -n 20 --no-pager"
