import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, defineConfig, devices } from '@playwright/test';

/**
 * E2E (Playwright) dos fluxos críticos, em celular (390 px) e desktop.
 *
 *   npm run services:up && npm run build && npm run e2e
 *
 * O webServer recria o banco `recjota_e2e` (migrations + seed de
 * demonstração, scripts/e2e-db.ts) e sobe o build standalone na porta 3100
 * como a imagem Docker (scripts/e2e-server.mjs: copiado para fora da árvore
 * do projeto, sem node_modules acima, como /app/web), em modo produção (CSP,
 * cookies `secure`, service worker). Cada
 * teste manda um IP próprio em X-Forwarded-For (tests/e2e/fixtures.ts), para
 * os limites de tentativas por IP (20 logins por minuto) valerem por teste:
 * a suíte não quebra por ficar mais rápida nem por ganhar testes.
 *
 * Execuções simultâneas (outra worktree ou agente nos mesmos serviços): com
 * outra porta (`E2E_PORT=3200 npm run e2e`) o banco e o prefixo do Redis
 * também mudam (`recjota_3200_e2e`); na mesma porta, a segunda execução
 * falha logo dizendo que a porta está ocupada, em vez de rodar contra o
 * servidor (e o banco) da outra. Reaproveitar um servidor já no ar só com
 * `E2E_REUSE_SERVER=1`.
 */
const PORT = Number(process.env.E2E_PORT ?? 3100);
/** Banco e prefixo do Redis próprios de cada porta (a 3100 mantém os nomes de sempre). */
const RUN_NAME = PORT === 3100 ? 'recjota_e2e' : `recjota_${PORT}_e2e`;
// "localhost" (e não 127.0.0.1): o Chromium aceita cookie `secure` em
// http://localhost, como o servidor de produção grava o da sessão.
const baseURL = `http://localhost:${PORT}`;
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? `postgres://postgres@127.0.0.1:54329/${RUN_NAME}`;
const REDIS_URL = process.env.E2E_REDIS_URL ?? 'redis://127.0.0.1:63799';
/**
 * Pasta de arquivos (logos enviadas) própria de cada porta, fora do build:
 * caminho absoluto, porque o servidor standalone roda de outra pasta (a cópia
 * fora do projeto). O scripts/e2e-db.ts a esvazia no início de cada execução.
 */
const STORAGE_PATH = join(process.cwd(), '.tmp', `e2e-storage-${PORT}`);

/**
 * Navegador: o do Playwright instalado. Se a revisão esperada não estiver
 * baixada (ambiente com navegadores pré-instalados de outra versão), usa
 * E2E_CHROMIUM_PATH ou o Chromium disponível em PLAYWRIGHT_BROWSERS_PATH.
 */
function chromiumExecutable(): string | undefined {
  if (process.env.E2E_CHROMIUM_PATH) {
    return process.env.E2E_CHROMIUM_PATH;
  }
  try {
    if (existsSync(chromium.executablePath())) {
      return undefined;
    }
  } catch {
    // Sem caminho padrão: procura abaixo.
  }
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const candidates = [
    base ? join(base, 'chromium_headless_shell') : null,
    base ? join(base, 'chromium') : null,
    '/usr/bin/chromium',
  ];
  return candidates.find(
    (candidate): candidate is string => candidate !== null && existsSync(candidate),
  );
}

const executablePath = chromiumExecutable();

// Chave fixa só para os testes (32 bytes em base64): nunca usada fora daqui.
const E2E_APP_KEY = 'ZTJlLW9ubHktYXBwLWtleS1yZWNqb3RhLTMyLWJ5dGU=';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [
    {
      name: 'mobile',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1366, height: 900 },
      },
    },
  ],
  webServer: {
    command:
      'npx tsx --import ./scripts/server-only-hook.mjs scripts/e2e-db.ts && node scripts/e2e-server.mjs',
    url: `${baseURL}/api/health`,
    reuseExistingServer: process.env.E2E_REUSE_SERVER === '1',
    timeout: 180_000,
    // SIGTERM (e não o SIGKILL padrão): o scripts/e2e-server.mjs encerra o servidor e o
    // worker e apaga a cópia do standalone em $TMPDIR (~80 MB por porta).
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    env: {
      PORT: String(PORT),
      APP_URL: baseURL,
      APP_KEY: E2E_APP_KEY,
      DATABASE_URL,
      REDIS_URL,
      REDIS_PREFIX: RUN_NAME,
      STORAGE_PATH,
      MAIL_DRIVER: 'log',
      LOG_LEVEL: 'warn',
      AGENCY_NAME: 'Agência Demo',
    },
  },
});
