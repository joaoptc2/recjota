import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * Dois projetos:
 * - unit: lógica pura, sem serviços (`tests/unit`).
 * - integration: contra Postgres e Redis reais (`tests/integration`). O
 *   globalSetup cria um banco-modelo com as migrations; cada processo de
 *   teste clona o modelo num banco próprio (ver tests/helpers/db.ts).
 *
 *   npm test                                 (os dois)
 *   npx vitest run --project unit            (sem serviços)
 *   npx vitest run --project integration     (precisa de npm run services:up)
 */

const src = fileURLToPath(new URL('./src', import.meta.url));
const serverOnlyStub = fileURLToPath(new URL('./tests/helpers/server-only.ts', import.meta.url));

// Chave fixa só para testes (32 bytes em base64): nunca usada fora daqui.
const TEST_APP_KEY = 'dGVzdC1vbmx5LWFwcC1rZXktcmVjam90YS0zMmJ5dGU=';

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${src}/` },
      // 'server-only' lança fora do Next; nos testes vira módulo vazio.
      { find: /^server-only$/, replacement: serverOnlyStub },
    ],
  },
  test: {
    environment: 'node',
    pool: 'forks',
    isolate: true,
    // vi.stubEnv() é desfeito ao fim de cada teste.
    unstubEnvs: true,
    // Os testes rodam com fuso diferente de UTC de propósito: nada pode
    // depender do fuso da máquina.
    env: {
      TZ: 'America/Manaus',
      NODE_ENV: 'test',
      APP_URL: 'http://localhost:3000',
      APP_KEY: TEST_APP_KEY,
      MAIL_DRIVER: 'memory',
      LOG_LEVEL: 'silent',
      AGENCY_DEFAULT_TIMEZONE: 'America/Sao_Paulo',
      IG_API_VERSION: 'v23.0',
      // Fase 1 (ARQUITETURA §34): em produção a publicação automática vem desligada; os testes
      // existentes do motor, das métricas, do relatório mensal e do painel rodam com ela ligada,
      // e os testes do modo organizador a desligam com vi.stubEnv('INSTAGRAM_ENABLED', 'false').
      INSTAGRAM_ENABLED: 'true',
    },
    setupFiles: ['./tests/setup/common.ts'],
    exclude: ['**/node_modules/**', '**/.next/**', '**/.tmp/**', '**/dist/**', 'tests/e2e/**'],
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.{ts,tsx}'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['./tests/setup/global-integration.ts'],
          setupFiles: ['./tests/setup/integration.ts'],
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/app/**', 'src/**/*.d.ts'],
      reporter: ['text', 'html'],
    },
  },
});
