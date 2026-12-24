#!/bin/sh
# Entrypoint dos containers web, worker e migrate.
#   1. só no comando do serviço (server.js do web, worker.js do worker): espera o Postgres aceitar
#      conexões com o papel do app (DATABASE_URL) e confere que ele lê as tabelas. As migrations
#      não rodam aqui: quem aplica é o serviço migrate do compose (node …/migrate.js --wait, com o
#      dono das tabelas), que termina antes do web subir. O web e o worker não recebem a senha do
#      dono (DEPLOY.md seção 4);
#   2. executa o comando (exec: o processo recebe SIGTERM direto).
# Os comandos de manutenção (`docker compose run --rm --no-deps worker node …/cli.js`,
# import-laravel.js, create-owner.js) e o migrate.js do serviço migrate rodam direto, sem a espera:
# cada um diz o próprio erro (o banco parado, o banco que não existe), em vez de 2 minutos de espera
# e uma mensagem genérica.
set -eu

MIGRATE="node /app/worker/dist/migrate.js"

servico=0
if [ "${1:-}" = "node" ]; then
  case "${2:-}" in
    server.js | */server.js | worker.js | */worker.js) servico=1 ;;
  esac
fi

if [ "$servico" = "1" ]; then
  echo "[entrypoint] Esperando o banco..."
  $MIGRATE --wait-only
fi

echo "[entrypoint] Iniciando: $*"
exec "$@"
