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
    'pg',
    'bullmq',
    'ioredis',
    'playwright-core',
    'pino',
  ],
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: {
    // forbidden() → página 403 em pt-BR (src/app/forbidden.tsx). Ver
    // src/server/lib/page-guards.ts e docs/ARQUITETURA.md, seção 15.
    authInterrupts: true,
  },
};

export default nextConfig;
