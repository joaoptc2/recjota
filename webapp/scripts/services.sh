#!/usr/bin/env bash
# Sobe/para o Postgres 16 e o Redis 7 locais usados em desenvolvimento e nos
# testes e, quando o binário existe, o MariaDB que os testes do importador do
# Laravel leem. Dados ficam em webapp/.tmp (fora do git).
#
#   bash scripts/services.sh up      # sobe todos (idempotente)
#   bash scripts/services.sh down    # para todos
#   bash scripts/services.sh status  # mostra se estão no ar
#
# Postgres: porta 54329, só 127.0.0.1, autenticação trust (apenas local).
# Redis:    porta 63799, só 127.0.0.1.
# MariaDB:  porta 33069, só 127.0.0.1, usuário root sem senha (apenas local),
#           dados em .tmp/mysql. Opcional: sem o mariadbd instalado, o `up`
#           avisa e segue (os testes do importador pulam fora do CI).
# Rodando como root, o Postgres é iniciado como o usuário 'postgres' e o
# MariaDB como o usuário 'mysql'.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP_DIR="$ROOT_DIR/.tmp"
PG_DATA="$TMP_DIR/pg"
PG_SOCK="$TMP_DIR/pgsock"
PG_LOG="$TMP_DIR/pg.log"
PG_PORT="${PG_PORT:-54329}"
PG_DB="${PG_DB:-recjota}"
REDIS_DIR="$TMP_DIR/redis"
REDIS_PORT="${REDIS_PORT:-63799}"
MYSQL_DIR="$TMP_DIR/mysql"
MYSQL_DATA="$MYSQL_DIR/data"
MYSQL_SOCK="$MYSQL_DIR/mysqld.sock"
MYSQL_PID="$MYSQL_DIR/mysqld.pid"
MYSQL_LOG="$MYSQL_DIR/mysqld.log"
MYSQL_PORT="${MYSQL_PORT:-33069}"

find_pg_bin() {
  if [[ -n "${PG_BIN:-}" ]]; then
    echo "$PG_BIN"
  elif [[ -x /usr/lib/postgresql/16/bin/pg_ctl ]]; then
    echo /usr/lib/postgresql/16/bin
  elif command -v pg_config >/dev/null 2>&1; then
    pg_config --bindir
  elif command -v pg_ctl >/dev/null 2>&1; then
    dirname "$(command -v pg_ctl)"
  else
    echo "Postgres 16 não encontrado. Instale o PostgreSQL 16 ou defina PG_BIN com a pasta dos binários (initdb, pg_ctl)." >&2
    exit 1
  fi
}

PG_BIN="$(find_pg_bin)"

# Executa um comando do Postgres como o dono do cluster.
as_pg() {
  if [[ "$(id -u)" == "0" ]]; then
    su postgres -s /bin/bash -c "$*"
  else
    bash -c "$*"
  fi
}

pg_running() {
  "$PG_BIN/pg_isready" -q -h 127.0.0.1 -p "$PG_PORT" >/dev/null 2>&1
}

redis_running() {
  redis-cli -h 127.0.0.1 -p "$REDIS_PORT" ping 2>/dev/null | grep -q PONG
}

pg_up() {
  if pg_running; then
    echo "Postgres já está no ar na porta $PG_PORT."
    return
  fi

  mkdir -p "$TMP_DIR" "$PG_SOCK"
  if [[ "$(id -u)" == "0" ]]; then
    chown postgres:postgres "$PG_SOCK"
    touch "$PG_LOG" && chown postgres:postgres "$PG_LOG"
  fi

  if [[ ! -f "$PG_DATA/PG_VERSION" ]]; then
    echo "Criando o cluster Postgres em $PG_DATA..."
    mkdir -p "$PG_DATA"
    if [[ "$(id -u)" == "0" ]]; then
      chown postgres:postgres "$PG_DATA"
    fi
    chmod 700 "$PG_DATA"
    as_pg "'$PG_BIN/initdb' -D '$PG_DATA' -U postgres -A trust -E UTF8 --no-locale >/dev/null"
    # Apenas desenvolvimento/testes: escuta só em 127.0.0.1 e troca
    # durabilidade por velocidade.
    as_pg "cat >> '$PG_DATA/postgresql.conf' <<CONF

# --- recjota (scripts/services.sh) ---
listen_addresses = '127.0.0.1'
port = $PG_PORT
unix_socket_directories = '$PG_SOCK'
max_connections = 300
fsync = off
synchronous_commit = off
full_page_writes = off
timezone = 'UTC'
log_timezone = 'UTC'
CONF"
  fi

  echo "Subindo o Postgres na porta $PG_PORT..."
  as_pg "'$PG_BIN/pg_ctl' -D '$PG_DATA' -l '$PG_LOG' -w -t 60 start >/dev/null"

  if ! as_pg "'$PG_BIN/psql' -h 127.0.0.1 -p $PG_PORT -U postgres -tAc \"select 1 from pg_database where datname = '$PG_DB'\"" | grep -q 1; then
    as_pg "'$PG_BIN/createdb' -h 127.0.0.1 -p $PG_PORT -U postgres '$PG_DB'"
    echo "Banco '$PG_DB' criado."
  fi
}

pg_down() {
  if [[ -f "$PG_DATA/postmaster.pid" ]]; then
    echo "Parando o Postgres..."
    as_pg "'$PG_BIN/pg_ctl' -D '$PG_DATA' -m fast -w stop >/dev/null" || true
  else
    echo "Postgres não está no ar."
  fi
}

redis_up() {
  if redis_running; then
    echo "Redis já está no ar na porta $REDIS_PORT."
    return
  fi
  if ! command -v redis-server >/dev/null 2>&1; then
    echo "redis-server não encontrado. Instale o Redis 7 (ex.: apt-get install redis-server)." >&2
    exit 1
  fi
  mkdir -p "$REDIS_DIR"
  echo "Subindo o Redis na porta $REDIS_PORT..."
  redis-server \
    --bind 127.0.0.1 \
    --port "$REDIS_PORT" \
    --dir "$REDIS_DIR" \
    --daemonize yes \
    --pidfile "$REDIS_DIR/redis.pid" \
    --logfile "$REDIS_DIR/redis.log" \
    --save 300 100 \
    --appendonly no
  for _ in $(seq 1 50); do
    if redis_running; then
      return
    fi
    sleep 0.1
  done
  echo "O Redis não respondeu. Veja o log em $REDIS_DIR/redis.log." >&2
  exit 1
}

redis_down() {
  if redis_running; then
    echo "Parando o Redis..."
    redis-cli -h 127.0.0.1 -p "$REDIS_PORT" shutdown nosave >/dev/null 2>&1 || true
  else
    echo "Redis não está no ar."
  fi
}

find_mariadbd() {
  if [[ -n "${MARIADBD_BIN:-}" ]]; then
    echo "$MARIADBD_BIN"
  elif command -v mariadbd >/dev/null 2>&1; then
    command -v mariadbd
  elif [[ -x /usr/sbin/mariadbd ]]; then
    echo /usr/sbin/mariadbd
  else
    echo ""
  fi
}

mysql_running() {
  command -v mariadb-admin >/dev/null 2>&1 &&
    mariadb-admin --protocol=tcp -h 127.0.0.1 -P "$MYSQL_PORT" -u root ping >/dev/null 2>&1
}

mysql_up() {
  local bin
  bin="$(find_mariadbd)"
  if [[ -z "$bin" ]]; then
    echo "MariaDB não encontrado (opcional: só os testes do importador do Laravel o usam e pulam sem ele)." >&2
    echo "  Para instalar: apt-get update && apt-get install -y --no-install-recommends mariadb-server mariadb-client" >&2
    echo "  ou defina MARIADBD_BIN com o caminho do mariadbd." >&2
    return 0
  fi
  if mysql_running; then
    echo "MariaDB já está no ar na porta $MYSQL_PORT."
    return
  fi
  mkdir -p "$MYSQL_DIR"
  local as_user=()
  if [[ "$(id -u)" == "0" ]]; then
    as_user=(--user=mysql)
    chown mysql:mysql "$MYSQL_DIR"
  fi
  if [[ ! -d "$MYSQL_DATA/mysql" ]]; then
    echo "Criando os dados do MariaDB em $MYSQL_DATA..."
    mkdir -p "$MYSQL_DATA"
    if [[ "$(id -u)" == "0" ]]; then
      chown mysql:mysql "$MYSQL_DATA"
    fi
    mariadb-install-db --no-defaults "${as_user[@]}" --datadir="$MYSQL_DATA" \
      --auth-root-authentication-method=normal --skip-test-db >"$MYSQL_DIR/install.log" 2>&1 || {
      echo "Não foi possível criar os dados do MariaDB. Veja $MYSQL_DIR/install.log." >&2
      exit 1
    }
  fi
  echo "Subindo o MariaDB na porta $MYSQL_PORT..."
  # Só desenvolvimento/testes: 127.0.0.1, utf8mb4_unicode_ci e UTC como na produção do Laravel.
  "$bin" --no-defaults "${as_user[@]}" \
    --datadir="$MYSQL_DATA" \
    --bind-address=127.0.0.1 \
    --port="$MYSQL_PORT" \
    --socket="$MYSQL_SOCK" \
    --pid-file="$MYSQL_PID" \
    --log-error="$MYSQL_LOG" \
    --character-set-server=utf8mb4 \
    --collation-server=utf8mb4_unicode_ci \
    --default-time-zone=+00:00 \
    --skip-name-resolve \
    --innodb-flush-log-at-trx-commit=2 \
    --max-connections=200 \
    >/dev/null 2>&1 &
  for _ in $(seq 1 100); do
    if mysql_running; then
      return
    fi
    sleep 0.2
  done
  echo "O MariaDB não respondeu. Veja o log em $MYSQL_LOG." >&2
  exit 1
}

mysql_down() {
  if mysql_running; then
    echo "Parando o MariaDB..."
    mariadb-admin --protocol=tcp -h 127.0.0.1 -P "$MYSQL_PORT" -u root shutdown >/dev/null 2>&1 || true
  elif [[ -n "$(find_mariadbd)" ]]; then
    echo "MariaDB não está no ar."
  fi
}

status() {
  if pg_running; then echo "Postgres: no ar (porta $PG_PORT)"; else echo "Postgres: parado"; fi
  if redis_running; then echo "Redis: no ar (porta $REDIS_PORT)"; else echo "Redis: parado"; fi
  if mysql_running; then
    echo "MariaDB: no ar (porta $MYSQL_PORT)"
  elif [[ -n "$(find_mariadbd)" ]]; then
    echo "MariaDB: parado"
  else
    echo "MariaDB: não instalado (opcional, só para os testes do importador)"
  fi
}

case "${1:-}" in
  up)
    pg_up
    redis_up
    mysql_up
    status
    ;;
  down)
    pg_down
    redis_down
    mysql_down
    ;;
  status)
    status
    ;;
  *)
    echo "Uso: bash scripts/services.sh up|down|status" >&2
    exit 1
    ;;
esac
