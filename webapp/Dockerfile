# syntax=docker/dockerfile:1.7
#
# Imagem única do Recjota WebApp, usada pelos serviços `web`, `worker` e
# `migrate` do docker-compose.yml:
#   /app/web     servidor Next.js standalone (node server.js)
#   /app/worker  worker BullMQ e CLIs empacotados (dist/*.js) + node_modules
#                de produção para os pacotes nativos marcados como external
#   /app/worker/drizzle  migrations aplicadas pelo serviço migrate do compose (migrate.js --wait)
#
#   docker build -t recjota-webapp .

# Debian fixado de propósito: a tag flutuante node:22-slim troca de Debian sem
# aviso quando a imagem oficial muda de versão padrão, e isso muda a lista de
# pacotes (chromium, fonts-noto-*, fonts-liberation) e a versão do Chromium
# usada pelo playwright-core. trixie é a stable atual; bookworm virou
# oldstable, e o chromium deixa de receber correções de segurança na
# oldstable. Troque de versão de propósito (docs/ARQUITETURA.md, seção 12).
ARG NODE_VERSION=22
ARG DEBIAN_RELEASE=trixie

# ---------------------------------------------------------------------------
# 1. Dependências completas (build)
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS deps
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

# ---------------------------------------------------------------------------
# 2. Build do Next (standalone) e do worker (esbuild)
#
# O check:css (scripts/check-built-css.mjs) confere no CSS gerado as declarações
# essenciais dos componentes nos temas claro e escuro, logo depois do build do
# Next: se faltar alguma (ARQUITETURA §15, "CSS do build"), o RUN falha, a
# imagem não é gerada e o `docker compose build && ... migrate && up -d` para
# antes de migrar, com o site antigo no ar (DEPLOY.md, seção 3).
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS build
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /src/node_modules ./node_modules
COPY . .
RUN npm run build && npm run check:css && npm run worker:build \
    && mkdir -p drizzle

# ---------------------------------------------------------------------------
# 3. Dependências de produção (externals do worker: sharp, argon2, pg,
#    bullmq, ioredis, pino, playwright-core, mysql2...)
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS prod-deps
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --no-audit --no-fund

# ---------------------------------------------------------------------------
# 4. Imagem final
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS runner

# ffmpeg/ffprobe: miniatura e duração de vídeo.
# chromium + fontes: PDF dos relatórios via playwright-core (Chromium do sistema).
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates ffmpeg chromium fonts-liberation fonts-noto-core fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    STORAGE_PATH=/data/storage \
    BACKUP_PATH=/data/backups \
    MIGRATIONS_PATH=/app/worker/drizzle \
    PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/chromium \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

WORKDIR /app

# O código fica com dono root e só leitura para o usuário node: uma execução
# de código no web ou no worker não consegue reescrever server.js ou
# dist/worker.js (a camada gravável do container sobrevive a reinícios).

# Servidor web (standalone já traz o node_modules mínimo que o Next rastreou).
COPY --from=build /src/.next/standalone ./web
COPY --from=build /src/.next/static ./web/.next/static
COPY --from=build /src/public ./web/public

# Preload que desliga o requestTimeout (300 s) do servidor HTTP do Node: sem ele, o envio de vídeo
# lento que continua chegando era cortado com 408 depois de 5 minutos. O corpo parado continua
# cortado pelo read_body_idle 1m do Caddy e os cabeçalhos pelos 60 s do Node (docker/http-timeouts.cjs,
# ARQUITETURA §12). Vale para todo `node` da imagem; só o web cria servidor HTTP.
COPY docker/http-timeouts.cjs /app/web/http-timeouts.cjs
ENV NODE_OPTIONS="--require /app/web/http-timeouts.cjs"

# Worker, migrate e create-owner.
COPY --from=prod-deps /src/node_modules ./worker/node_modules
COPY --from=build /src/dist ./worker/dist
COPY --from=build /src/drizzle ./worker/drizzle
COPY --from=build /src/package.json ./worker/package.json

COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh

# Gravável pelo node só o necessário: o cache do Next e os volumes de mídia e
# backups. (Sem ISR no projeto; se alguma página passar a usar revalidate,
# reveja: o Next grava as páginas revalidadas em .next/server.)
RUN mkdir -p /app/web/.next/cache /data/storage /data/backups \
    && chown node:node /app/web/.next/cache \
    && chown -R node:node /data

USER node
WORKDIR /app/web
EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "server.js"]
