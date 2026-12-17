#!/bin/sh
# Entrypoint dos containers web e worker.
#   1. só no comando do serviço (server.js do web, worker.js do worker): espera o Postgres aceitar
#      conexões e, com RUN_MIGRATIONS=1 (o web), aplica as migrations pendentes;
#   2. executa o comando (exec: o processo recebe SIGTERM direto).
# Os comandos de manutenção (`docker compose run --rm --no-deps worker node …/cli.js`,
# import-laravel.js, migrate.js, create-owner.js) rodam direto, sem a espera: cada um diz o próprio
# erro (o banco parado, o banco que não existe), em vez de 2 minutos de espera e uma mensagem
# genérica.
set -eu

MIGRATE="node /app/worker/dist/migrate.js"

servico=0
if [ "${1:-}" = "node" ]; then
  case "${2:-}" in
    server.js | */server.js | worker.js | */worker.js) servico=1 ;;
  esac
fi

if [ "$servico" = "1" ]; then
  if [ "${RUN_MIGRATIONS:-0}" = "1" ]; then
    echo "[entrypoint] Esperando o banco e aplicando as migrations..."
    $MIGRATE --wait
  else
    echo "[entrypoint] Esperando o banco..."
    $MIGRATE --wait-only
  fi
fi

echo "[entrypoint] Iniciando: $*"
exec "$@"
