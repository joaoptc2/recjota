# syntax=docker/dockerfile:1.7
#
# Imagem única do Recjota WebApp, usada pelos serviços `web` e `worker` do
# docker-compose.yml:
#   /app/web     servidor Next.js standalone (node server.js)
#   /app/worker  worker BullMQ e CLIs empacotados (dist/*.js) + node_modules
#                de produção para os pacotes nativos marcados como external
#   /app/worker/drizzle  migrations aplicadas pelo entrypoint
#
#   docker build -t recjota-webapp .

ARG NODE_VERSION=22

# ---------------------------------------------------------------------------
# 1. Dependências completas (build)
FROM node:${NODE_VERSION}-slim AS deps
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

# ---------------------------------------------------------------------------
# 2. Build do Next (standalone) e do worker (esbuild)
FROM node:${NODE_VERSION}-slim AS build
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /src/node_modules ./node_modules
COPY . .
RUN npm run build && npm run worker:build \
    && mkdir -p drizzle

# ---------------------------------------------------------------------------
# 3. Dependências de produção (externals do worker: sharp, argon2, pg,
#    bullmq, ioredis, pino, playwright-core, mysql2...)
FROM node:${NODE_VERSION}-slim AS prod-deps
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --no-audit --no-fund

# ---------------------------------------------------------------------------
# 4. Imagem final
FROM node:${NODE_VERSION}-slim AS runner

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

# Servidor web (standalone já traz o node_modules mínimo que o Next rastreou).
COPY --from=build --chown=node:node /src/.next/standalone ./web
COPY --from=build --chown=node:node /src/.next/static ./web/.next/static
COPY --from=build --chown=node:node /src/public ./web/public

# Worker, migrate e create-owner.
COPY --from=prod-deps --chown=node:node /src/node_modules ./worker/node_modules
COPY --from=build --chown=node:node /src/dist ./worker/dist
COPY --from=build --chown=node:node /src/drizzle ./worker/drizzle
COPY --from=build --chown=node:node /src/package.json ./worker/package.json

COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh

# Volumes de mídia e backups pertencem ao usuário sem privilégios.
RUN mkdir -p /data/storage /data/backups && chown -R node:node /data

USER node
WORKDIR /app/web
EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "server.js"]
