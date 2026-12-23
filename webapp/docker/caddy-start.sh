#!/bin/sh
# Sobe o Caddy com os domínios do site (SITE_HOSTS) no mesmo bloco do APP_DOMAIN.
# O Caddy expande {$VAR} antes de separar os tokens e recusa "a.com,b.com": aqui a lista vira
# "a.com b.com". Só letras, dígitos, ponto e hífen ficam (qualquer outro caractere separa: vírgula,
# espaço, ponto e vírgula, aspas, chaves), em minúsculas, sem repetir e sem o APP_DOMAIN (endereço
# repetido no Caddyfile é erro). Sem pipefail de propósito: grep sem linha devolve 1.
#
# É o entrypoint do serviço caddy (docker-compose.yml, montado só leitura) e a mesma regra do
# parseSiteHosts do app (src/shared/rules/site-host.ts). Depois de mudar SITE_HOSTS no .env:
# docker compose up -d caddy web (nunca "docker compose exec caddy caddy reload": o processo do
# exec não tem a lista montada aqui e o Caddy perderia os domínios do site). Para conferir:
# docker compose run --rm --no-deps caddy adapt (os domínios aparecem na lista "host").
set -eu
app=$(printf '%s' "${APP_DOMAIN:-}" | tr 'A-Z' 'a-z')
CADDY_SITE_HOSTS=$(printf '%s' "${SITE_HOSTS:-}" | tr 'A-Z' 'a-z' | tr -cs 'a-z0-9.-' '\n' \
  | grep -vxF -e '' -e "$app" | sort -u | tr '\n' ' ')
export CADDY_SITE_HOSTS
case "${1:-run}" in
  run) exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile ;;
  validate) exec caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile ;;
  adapt) exec caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile ;;
  *) echo "uso: caddy-start.sh [run|validate|adapt]" >&2; exit 2 ;;
esac
