#!/bin/sh
# Backup diário do Postgres (serviço `backup` do docker-compose.yml).
#
#   backup.sh          laço: um pg_dump por dia em BACKUP_TIME (UTC)
#   backup.sh once     um backup agora e sai
#
# Gera $BACKUP_DIR/recjota-AAAAMMDD-HHMMSS.sql.gz (SQL puro comprimido) e
# apaga os arquivos com mais de BACKUP_RETENTION_DAYS dias.
# Conexão pelas variáveis padrão do libpq: PGHOST, PGPORT, PGUSER,
# PGPASSWORD, PGDATABASE.
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_TIME="${BACKUP_TIME:-02:30}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
export TZ=UTC

log() {
  echo "[backup] $(date -u '+%Y-%m-%dT%H:%M:%SZ') $*"
}

run_backup() {
  mkdir -p "$BACKUP_DIR"
  stamp="$(date -u '+%Y%m%d-%H%M%S')"
  target="$BACKUP_DIR/recjota-$stamp.sql.gz"
  partial="$target.partial"
  log "Gerando $target..."
  # --compress no formato SQL puro gera o .gz direto e preserva o código de
  # saída do pg_dump (um pipe para o gzip esconderia a falha).
  if pg_dump --no-owner --no-privileges --clean --if-exists --compress=9 --file="$partial"; then
    mv "$partial" "$target"
    chmod 0644 "$target"
    log "Backup concluído ($(du -h "$target" | cut -f1))."
  else
    rm -f "$partial"
    log "ERRO: pg_dump falhou. Confira se o Postgres está no ar e as variáveis PG*; o próximo backup tenta de novo."
    return 1
  fi
  # Retenção: arquivos com mais de N dias (mtime) são apagados.
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'recjota-*.sql.gz' \
    -mtime +"$((BACKUP_RETENTION_DAYS - 1))" -print -delete | while read -r removed; do
    log "Removido por retenção: $removed"
  done
  find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.partial' -mmin +120 -delete
}

seconds_until() {
  now="$(date -u +%s)"
  next="$(date -u -d "today $1" +%s)"
  if [ "$next" -le "$now" ]; then
    next="$(date -u -d "tomorrow $1" +%s)"
  fi
  echo $((next - now))
}

case "${1:-loop}" in
  once)
    run_backup
    ;;
  loop)
    case "$BACKUP_TIME" in
      [0-1][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;;
      *)
        log "BACKUP_TIME inválido ('$BACKUP_TIME'). Use HH:MM em UTC, ex.: 02:30."
        exit 1
        ;;
    esac
    log "Agendado diariamente às $BACKUP_TIME UTC; retenção de $BACKUP_RETENTION_DAYS dias em $BACKUP_DIR."
    trap 'log "Encerrando."; exit 0' TERM INT
    while :; do
      wait_s="$(seconds_until "$BACKUP_TIME")"
      log "Próximo backup em ${wait_s}s."
      sleep "$wait_s" &
      wait $!
      run_backup || true
    done
    ;;
  *)
    echo "Uso: backup.sh [once|loop]" >&2
    exit 1
    ;;
esac
