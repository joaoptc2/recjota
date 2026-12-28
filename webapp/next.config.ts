import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));

const nextConfig: NextConfig = {
  // Servidor mínimo em .next/standalone para a imagem Docker.
  output: 'standalone',
  // O repositório tem outro package-lock.json na raiz (Laravel): fixa a raiz
  // do projeto aqui para o rastreamento e o Turbopack não subirem um nível.
  outputFileTracingRoot: projectRoot,
  turbopack: {
    root: projectRoot,
  },
  // Pacotes nativos ou com arquivos lidos em tempo de execução: carregados
  // por require do Node, fora do bundle do servidor.
  serverExternalPackages: [
    'sharp',
    '@node-rs/argon2',
    '@node-rs/bcrypt',
    'pg',
    'bullmq',
    'ioredis',
    'playwright-core',
    'pino',
  ],
  // Arquivos que o rastreamento do standalone não vê e o servidor carrega em
  // tempo de execução. O file-type vai empacotado no chunk do servidor, mas o
  // fileTypeFromFile (envio de mídia, /m/<token>) faz `import('strtok3')` com
  // especificador não literal (webpackIgnore): sem isto, na imagem (que roda
  // de /app/web, sem node_modules acima) todo envio caía em
  // ERR_MODULE_NOT_FOUND. O e2e roda o standalone fora da árvore do projeto
  // e confere os import() dinâmicos dos chunks (scripts/e2e-server.mjs).
  outputFileTracingIncludes: {
    '/*': ['node_modules/strtok3/**/*'],
  },
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: {
    // forbidden() → página 403 em pt-BR (src/app/forbidden.tsx). Ver
    // src/server/lib/page-guards.ts e docs/ARQUITETURA.md, seção 15.
    authInterrupts: true,
    // Server Actions ficam no limite padrão (1 MB). Arquivo maior (logo do
    // cliente) vai por route handler com teto próprio (src/server/lib/request-body.ts).
    //
    // O proxy (src/proxy.ts) guarda em memória o corpo de toda requisição
    // antes de qualquer handler (e antes da autenticação), até este limite; o
    // padrão do Next é 10 MB. Acima do limite o corpo chega CORTADO ao
    // handler, sem erro: todo teto de route handler fica abaixo daqui (o
    // teste tests/unit/lib/request-body.test.ts confere). O envio de mídia
    // (até 100 MB, POST /api/midia/enviar) fica fora do matcher do proxy e
    // vai em stream para o disco (tests/unit/lib/proxy-matcher.test.ts).
    proxyClientMaxBodySize: '3mb',
  },
};

export default nextConfig;
