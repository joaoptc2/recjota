#!/bin/sh
# Confere, com o Caddy de verdade, que os logs de acesso e de erro não gravam
# segredos (docker/Caddyfile, bloco log_sem_segredos): tokens no caminho,
# query de /api/* e do /primeiro-acesso e nenhum cabeçalho (Referer,
# Next-Router-State-Tree e Next-Url das Server Actions e da navegação RSC,
# Location da resposta...), só o User-Agent à parte.
#
#   sh scripts/check-caddy-logs.sh      (precisa de docker; roda no CI, job docker)
set -eu
cd "$(dirname "$0")/.."

NAME=recjota-caddy-log-check
UPSTREAM="$NAME-web"
NETWORK="$NAME-net"
PORT=18080
BASE="http://localhost:$PORT"
UA=recjota-check-caddy-logs

cleanup() {
  docker rm -f "$NAME" "$UPSTREAM" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}
cleanup
trap cleanup EXIT
docker network create "$NETWORK" >/dev/null

# Endereço com http://: sem certificado. Na primeira parte não há web, então
# toda requisição cai no handle_errors: a página 503 "O sistema está em
# manutenção" (TELAS-194), com o motivo no campo upstream_error do log de acesso.
# Sobe pela mesma entrada do serviço no compose (docker/caddy-start.sh, que monta
# a lista dos domínios do site), para o teste cobrir o Caddy como ele roda na VPS.
docker run -d --name "$NAME" --network "$NETWORK" -p "127.0.0.1:$PORT:$PORT" \
  -e APP_DOMAIN="$BASE" -e ACME_EMAIL=ti@exemplo.com.br -e SITE_HOSTS= \
  -v "$PWD/docker/Caddyfile:/etc/caddy/Caddyfile:ro" \
  -v "$PWD/docker/caddy-start.sh:/usr/local/bin/caddy-start.sh:ro" \
  --entrypoint /bin/sh caddy:2.11.9 /usr/local/bin/caddy-start.sh run >/dev/null

get() {
  curl -s --noproxy '*' -A "$UA" -o /dev/null -w '%{http_code}' "$@"
}

i=0
until [ "$(get "$BASE/")" = 503 ]; do
  i=$((i + 1))
  if [ "$i" -gt 30 ]; then
    echo "O Caddy não subiu em 30 s."
    docker logs "$NAME"
    exit 1
  fi
  sleep 1
done
# O web fora do ar mostra a página de manutenção em HTML, não o 502 sem corpo.
PAGE=$(curl -s --noproxy '*' -A "$UA" -D - "$BASE/painel")
for expected in 'Content-Type: text/html; charset=utf-8' 'Cache-Control: no-store' \
  'Erro 503' 'O sistema está em manutenção' 'O que fazer' 'Tentar de novo'; do
  if ! printf '%s\n' "$PAGE" | grep -qF "$expected"; then
    echo "Faltou na página de manutenção do Caddy: $expected"
    printf '%s\n' "$PAGE"
    exit 1
  fi
done

for path in \
  "/redefinir-senha/SEGREDO1?email=SEGREDO2%40exemplo.test" \
  "/convite/SEGREDO3" \
  "/aprovar/SEGREDO4" \
  "/aprovar/lote/SEGREDO5" \
  "/m/SEGREDO6" \
  "/galeria/SEGREDO19" \
  "/galeria/s/01J0000000000000000000SEG0/baixar/SEGREDO20" \
  "//galeria/SEGREDO21" \
  "//convite/SEGREDO22" \
  "/orcamento/SEGREDO23" \
  "/orcamento/SEGREDO24/pdf" \
  "/contrato/SEGREDO25" \
  "/verificar/SEGREDO26" \
  "//orcamento/SEGREDO27" \
  "/pagar/SEGREDO29" \
  "/pagar/SEGREDO30/arquivo/01J0000000000000000000SEG1" \
  "/api/anexos/enviar?alvo=quote_acceptance&id=SEGREDO28" \
  "/api/oauth/instagram/callback?code=SEGREDO7&state=SEGREDO8" \
  "/api/webhooks/instagram?hub.verify_token=SEGREDO9&hub.challenge=1" \
  "/primeiro-acesso?chave=SEGREDO10" \
  "/painel/clientes?pagina=2"; do
  get "$BASE$path" >/dev/null
done
# Asset pedido pela página do convite: o navegador manda a URL dela no Referer.
get -H "Referer: $BASE/convite/SEGREDO11" "$BASE/_next/static/app.js" >/dev/null
# Envio do formulário do convite (Server Action): o Next manda a árvore do
# roteador, com o parâmetro [token], e a URL atual nos cabeçalhos.
TREE='%5B%22%22%2C%7B%22children%22%3A%5B%22convite%22%2C%7B%22children%22%3A%5B%5B%22token%22%2C%22SEGREDO12%22%2C%22d%22%2Cnull%5D%2C%7B%7D%5D%7D%5D%7D%5D'
get -X POST -H 'Next-Action: 7f00aa' -H "Next-Router-State-Tree: $TREE" \
  -H 'Next-Url: /convite/SEGREDO13' -H 'Content-Type: text/plain;charset=UTF-8' \
  --data '["x"]' "$BASE/convite/SEGREDO14" >/dev/null
# Navegação RSC saindo da página do convite (rota sem token, mesmos cabeçalhos).
get -H 'RSC: 1' -H "Next-Router-State-Tree: $TREE" -H 'Next-Url: /convite/SEGREDO15' \
  "$BASE/entrar?_rsc=1" >/dev/null
# Qualquer outro cabeçalho também fica fora do log.
get -H 'X-Cabecalho-Novo: SEGREDO16' "$BASE/painel" >/dev/null

# Segunda parte: um web falso responde com cabeçalhos que levam segredo
# (redirecionamento do OAuth com state, redirect de Server Action).
docker run -d --name "$UPSTREAM" --network "$NETWORK" --network-alias web caddy:2.11.9 \
  caddy respond --listen :3000 --status 302 \
  --header 'Location: https://www.instagram.com/oauth/authorize?state=SEGREDO17' \
  --header 'X-Action-Redirect: /redefinir-senha/SEGREDO18;push' ok >/dev/null
i=0
until [ "$(get "$BASE/api/oauth/instagram/inicio")" = 302 ]; do
  i=$((i + 1))
  if [ "$i" -gt 30 ]; then
    echo "O web falso não respondeu em 30 s."
    docker logs "$UPSTREAM"
    exit 1
  fi
  sleep 1
done
sleep 1

LOGS=$(docker logs "$NAME" 2>&1)
if printf '%s\n' "$LOGS" | grep -q SEGREDO; then
  echo "Segredo gravado no log do Caddy:"
  printf '%s\n' "$LOGS" | grep SEGREDO
  exit 1
fi
for expected in \
  '"uri":"/redefinir-senha/[REDACTED]"' \
  '"uri":"/convite/[REDACTED]"' \
  '"uri":"/aprovar/[REDACTED]"' \
  '"uri":"/aprovar/lote/[REDACTED]"' \
  '"uri":"/m/[REDACTED]"' \
  '"uri":"/galeria/[REDACTED]"' \
  '"uri":"/orcamento/[REDACTED]"' \
  '"uri":"/contrato/[REDACTED]"' \
  '"uri":"/verificar/[REDACTED]"' \
  '"uri":"/pagar/[REDACTED]"' \
  '"uri":"/api/anexos/enviar?[REDACTED]"' \
  '"uri":"/api/oauth/instagram/callback?[REDACTED]"' \
  '"uri":"/api/webhooks/instagram?[REDACTED]"' \
  '"uri":"/primeiro-acesso?[REDACTED]"' \
  '"uri":"/painel/clientes?pagina=2"' \
  '"uri":"/entrar?_rsc=1"' \
  '"method":"POST"' \
  "\"user_agent\":\"$UA\"" \
  '"status":302' \
  '"status":503' \
  '"upstream_error":"dial tcp' \
  '"logger":"http.log.access'; do
  if ! printf '%s\n' "$LOGS" | grep -qF "$expected"; then
    echo "Faltou no log do Caddy: $expected"
    printf '%s\n' "$LOGS"
    exit 1
  fi
done
for unexpected in '"headers":' '"resp_headers":'; do
  if printf '%s\n' "$LOGS" | grep -qF "$unexpected"; then
    echo "Cabeçalhos gravados no log do Caddy ($unexpected):"
    printf '%s\n' "$LOGS" | grep -F "$unexpected"
    exit 1
  fi
done
echo "Logs do Caddy (acesso e erro) sem segredos."
