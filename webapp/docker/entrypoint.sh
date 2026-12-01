#!/bin/sh
# Entrypoint dos containers web e worker.
#   1. espera o Postgres aceitar conexões;
#   2. aplica as migrations pendentes (só quando RUN_MIGRATIONS=1, no web);
#   3. executa o comando do serviço (exec: o processo recebe SIGTERM direto).
set -eu

MIGRATE="node /app/worker/dist/migrate.js"

if [ "${RUN_MIGRATIONS:-0}" = "1" ]; then
  echo "[entrypoint] Esperando o banco e aplicando as migrations..."
  $MIGRATE --wait
else
  echo "[entrypoint] Esperando o banco..."
  $MIGRATE --wait-only
fi

echo "[entrypoint] Iniciando: $*"
exec "$@"
