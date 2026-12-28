import { createECDH, createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, defineConfig, devices } from '@playwright/test';
import {
  E2E_APP_DATABASE_URL,
  E2E_APP_KEY,
  E2E_BACKUP_PATH,
  E2E_FAKE_APIS_PORT,
  E2E_GALLERY_ZIP_DISK_RESERVE_BYTES,
  E2E_OWNER_DATABASE_URL,
  E2E_PORT,
  E2E_REDIS_URL,
  E2E_RUN_NAME,
  E2E_STORAGE_PATH,
} from './tests/e2e/run-env';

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
const PORT = E2E_PORT;
/** Banco e prefixo do Redis próprios de cada porta (a 3100 mantém os nomes de sempre). */
const RUN_NAME = E2E_RUN_NAME;
// "localhost" (e não 127.0.0.1): o Chromium aceita cookie `secure` em
// http://localhost, como o servidor de produção grava o da sessão.
const baseURL = `http://localhost:${PORT}`;
/**
 * O servidor e o worker conectam só com o papel do app (`E2E_APP_DATABASE_URL`, só leitura e
 * escrita); o dono (`E2E_OWNER_DATABASE_URL`) vai como MIGRATION_DATABASE_URL só para o
 * scripts/e2e-db.ts (o serviço `migrate` do compose), e o scripts/e2e-server.mjs o tira do
 * ambiente do servidor e do worker, como o compose (achado AUD-05, tests/e2e/run-env.ts).
 */
const DATABASE_URL = E2E_APP_DATABASE_URL;
const MIGRATION_DATABASE_URL = E2E_OWNER_DATABASE_URL;
const REDIS_URL = E2E_REDIS_URL;
/** Pasta de arquivos do e2e (tests/e2e/run-env.ts): absoluta, esvaziada a cada execução. */
const STORAGE_PATH = E2E_STORAGE_PATH;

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

// Chave fixa só para os testes (32 bytes em base64, tests/e2e/run-env.ts): nunca usada fora daqui.

/**
 * Par VAPID só do e2e, derivado de um texto fixo (o mesmo em todo processo do
 * Playwright, sem chave gravada no repositório): liga o botão "Avisos neste
 * aparelho". O e2e nunca dispara um push de verdade — a inscrição é imitada no
 * navegador (tests/e2e/painel.spec.ts) e é de um usuário só do teste.
 */
function e2eVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(createHash('sha256').update('recjota-e2e-vapid').digest());
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: ecdh.getPrivateKey().toString('base64url'),
  };
}
const E2E_VAPID = e2eVapidKeys();

export default defineConfig({
  testDir: './tests/e2e',
  // Depois dos webServers e antes do primeiro teste: para a suíte com a mensagem de quanto
  // liberar se o disco do STORAGE_PATH do e2e estiver abaixo do mínimo (tests/e2e/disk-guard.ts).
  globalSetup: './tests/e2e/global-setup.ts',
  // Pasta de rastros por porta: o Playwright esvazia a pasta de saída no início de cada
  // execução, e duas execuções simultâneas na mesma pasta apagavam os rastros uma da outra
  // (ENOENT ao fechar o contexto). A 3100 mantém o "test-results" de sempre.
  outputDir: PORT === 3100 ? 'test-results' : `test-results-${PORT}`,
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
  webServer: [
    {
      // APIs externas falsas (Instagram, Google Drive e OneDrive), com as fixtures reais: o servidor do Next e o worker
      // chamam aqui em vez de graph.instagram.com / api.instagram.com (seção 24).
      command: 'node scripts/e2e-fake-apis.mjs',
      url: `http://127.0.0.1:${E2E_FAKE_APIS_PORT}/__health`,
      reuseExistingServer: process.env.E2E_REUSE_SERVER === '1',
      timeout: 30_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
      env: { PORT: String(E2E_FAKE_APIS_PORT) },
    },
    {
      command:
        'npx tsx --import ./scripts/server-only-hook.mjs scripts/e2e-db.ts && node scripts/e2e-server.mjs',
      // A verificação de vida (banco e Redis), como o healthcheck do Docker: o /api/health
      // completo fica 503 até o primeiro batimento do worker (que sai assim que ele sobe).
      url: `${baseURL}/api/health/live`,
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
        MIGRATION_DATABASE_URL,
        REDIS_URL,
        REDIS_PREFIX: RUN_NAME,
        STORAGE_PATH,
        BACKUP_PATH: E2E_BACKUP_PATH,
        MAIL_DRIVER: 'log',
        LOG_LEVEL: 'warn',
        AGENCY_NAME: 'Agência Demo',
        VAPID_PUBLIC_KEY: E2E_VAPID.publicKey,
        VAPID_PRIVATE_KEY: E2E_VAPID.privateKey,
        VAPID_SUBJECT: 'mailto:e2e@recjota.test',
        // Publicação automática ligada (Fase 1, ARQUITETURA §34): os specs do motor, das métricas
        // e do painel continuam cobrindo o comportamento antigo; "Marcar como publicado" aparece
        // nos dois modos. `E2E_INSTAGRAM_ENABLED=false` sobe o servidor no modo organizador.
        INSTAGRAM_ENABLED: process.env.E2E_INSTAGRAM_ENABLED ?? 'true',
        // Instagram do e2e: credenciais falsas e as APIs no servidor falso (só loopback; em
        // produção de verdade o env.ts recusa a troca).
        IG_APP_ID: 'e2e-app-id',
        IG_APP_SECRET: 'e2e-segredo-do-app',
        IG_WEBHOOK_VERIFY_TOKEN: 'e2e-verificacao',
        // Nuvem do e2e (passo C3, seção 26): credenciais falsas; os callbacks saem do APP_URL.
        GOOGLE_CLIENT_ID: 'e2e-google.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'e2e-segredo-do-google',
        GOOGLE_API_KEY: 'e2e-chave-da-api-do-google',
        MS_CLIENT_ID: '00000000-0000-0000-0000-0000000e2e00',
        MS_CLIENT_SECRET: 'e2e-segredo-da-microsoft',
        INTEGRATIONS_FAKE_BASE_URL: `http://127.0.0.1:${E2E_FAKE_APIS_PORT}`,
        // Reserva de disco do .zip das galerias (tests/e2e/run-env.ts): 64 MiB em vez dos 5 GiB de
        // produção, para os specs do .zip não dependerem do disco livre da máquina. Só loopback:
        // em produção de verdade o env.ts recusa a variável e a reserva fica nos 5 GiB.
        E2E_GALLERY_ZIP_DISK_RESERVE_BYTES: String(E2E_GALLERY_ZIP_DISK_RESERVE_BYTES),
        // Domínio do site (ARQUITETURA §33, tests/e2e/site-dominio.spec.ts): o mesmo servidor
        // aberto por http://127.0.0.1:<porta> é o "domínio do site" (só a página inicial; o resto vai
        // para o APP_URL, http://localhost:<porta>). Os demais specs usam o localhost e não mudam.
        SITE_HOSTS: process.env.E2E_SITE_HOSTS ?? '127.0.0.1',
      },
    },
  ],
});
