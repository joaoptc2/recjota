#!/usr/bin/env bash
# Regera as fixtures do importador do Laravel (tests/fixtures/laravel/): o DDL real depois do
# `php artisan migrate`, os dados de um pouco de tudo gravados pelos models do Laravel (casts,
# Encrypter e Hash de verdade), os payloads do cast `encrypted` e o manifesto com os textos em
# claro de teste. O CI não roda PHP: os testes do webapp usam só os arquivos gerados aqui.
#
# Pré-requisitos (só para regerar): PHP 8.3 com pdo_mysql, `composer install` na raiz do
# repositório (vendor/ do Laravel) e o MariaDB local no ar (`npm run services:up`).
#
#   bash scripts/parity/laravel-fixtures.sh
#
# Variáveis: MYSQL_PORT (padrão 33069), FIXTURE_DB (padrão recjota_laravel_fixture).
set -euo pipefail

WEBAPP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LARAVEL_DIR="$(cd "$WEBAPP_DIR/.." && pwd)"
OUT_DIR="$WEBAPP_DIR/tests/fixtures/laravel"
MYSQL_PORT="${MYSQL_PORT:-33069}"
FIXTURE_DB="${FIXTURE_DB:-recjota_laravel_fixture}"
MYSQL=(mariadb --protocol=tcp -h 127.0.0.1 -P "$MYSQL_PORT" -u root)
DUMP=(mariadb-dump --protocol=tcp -h 127.0.0.1 -P "$MYSQL_PORT" -u root --skip-comments --skip-dump-date --tz-utc)

if [[ ! -f "$LARAVEL_DIR/vendor/autoload.php" ]]; then
  echo "vendor/ do Laravel não encontrado. Rode 'composer install' na raiz do repositório." >&2
  exit 1
fi
if ! "${MYSQL[@]}" -e 'select 1' >/dev/null 2>&1; then
  echo "MariaDB não respondeu na porta $MYSQL_PORT. Rode 'npm run services:up' no webapp." >&2
  exit 1
fi

"${MYSQL[@]}" -e "drop database if exists \`$FIXTURE_DB\`; create database \`$FIXTURE_DB\` character set utf8mb4 collate utf8mb4_unicode_ci;"

# Chave fixa só de teste (32 bytes), a mesma gravada no manifest.json.
APP_KEY="base64:$(printf 'laravel-fixture-key-only-tests!!' | base64)"
export APP_ENV=testing APP_DEBUG=false APP_TIMEZONE=UTC APP_KEY APP_PREVIOUS_KEYS=
export DB_CONNECTION=mariadb DB_HOST=127.0.0.1 DB_PORT="$MYSQL_PORT" DB_DATABASE="$FIXTURE_DB" DB_USERNAME=root DB_PASSWORD=
export CACHE_STORE=array SESSION_DRIVER=array QUEUE_CONNECTION=sync MAIL_MAILER=array LOG_CHANNEL=stderr BCRYPT_ROUNDS=12

(cd "$LARAVEL_DIR" && php artisan migrate:fresh --force --no-interaction >/dev/null)
(cd "$LARAVEL_DIR" && php "$WEBAPP_DIR/scripts/parity/laravel-fixtures.php" "$OUT_DIR")

# DDL de todas as tabelas (inclusive `migrations`), sem a linha do sandbox do mariadb-dump 10.11.
"${DUMP[@]}" --no-data --skip-add-drop-table "$FIXTURE_DB" | sed '/enable the sandbox mode/d' >"$OUT_DIR/schema.sql"
# Dados: uma linha por INSERT, na ordem da chave primária (diff legível).
"${DUMP[@]}" --no-create-info --skip-extended-insert --complete-insert --order-by-primary --skip-triggers \
  "$FIXTURE_DB" | sed '/enable the sandbox mode/d' >"$OUT_DIR/data.sql"

"${MYSQL[@]}" -e "drop database if exists \`$FIXTURE_DB\`;"
echo "Fixtures regeneradas em $OUT_DIR (schema.sql, data.sql, manifest.json, crypto.json)."
