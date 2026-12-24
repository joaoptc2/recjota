import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsPage from '@/app/painel/configuracoes/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { notifications } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { runHeartbeat } from '@/server/modules/system/heartbeat';
import { getSystemHealthPanel } from '@/server/modules/system/queries';
import { ConnectionStatus, RoleName } from '@/shared/enums';
import { INSTAGRAM_MODE_TEXT, INSTAGRAM_ROUTINES } from '@/shared/rules/instagram-mode';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createSocialAccount, createUser } from '../../helpers/factories';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
// Componentes cliente com useRouter (logo da marca d'água das galerias) fora do roteador do Next.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined }),
}));
// O batimento roda aqui sem tratar do disco: o da máquina de teste não pode gerar alerta.
vi.mock(
  '@/server/modules/system/disk',
  async () => (await import('../../helpers/disk')).diskModuleBelowAlert,
);

/**
 * Saúde do sistema e batimento com a publicação automática desligada (Fase 1; ARQUITETURA §34):
 * as rotinas do Instagram aparecem como "Desligada (publicação automática desligada)" — de
 * propósito, não "nunca executado" nem "parado" —, o cartão dos tokens diz "Desligada" e o
 * batimento não manda o alerta de tokens vencendo (ninguém mais os renova).
 */

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-12-11T15:00:00.000Z');
let root: string;

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  root = await mkdtemp(path.join(tmpdir(), 'recjota-ig-off-'));
  vi.stubEnv('BACKUP_PATH', root);
  vi.stubEnv('INSTAGRAM_ENABLED', 'false');
  resetEnvCache();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  resetEnvCache();
  await rm(root, { recursive: true, force: true });
});

async function expiringAccount() {
  const client = await createClient({ name: 'Café Aurora' });
  await createSocialAccount({
    clientId: client.id,
    connectionStatus: ConnectionStatus.Connected,
    tokenExpiresAt: new Date(NOW.getTime() + 24 * 3_600_000),
  });
}

describe('Saúde do sistema com a publicação automática desligada', () => {
  it('as seis rotinas do Instagram aparecem como desligadas de propósito e os tokens não são contados', async () => {
    await expiringAccount();
    const owner = await createUser({ role: RoleName.Owner });
    const panel = await getSystemHealthPanel(await contextFor(owner), NOW);
    expect(panel?.automaticPublishing).toEqual({
      enabled: false,
      routines: INSTAGRAM_ROUTINES.map((routine) => ({
        id: routine.id,
        label: routine.label,
        status: 'Desligada (publicação automática desligada)',
      })),
    });
    expect(panel?.tokens).toEqual({ count: 0, accounts: [] });

    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    resetEnvCache();
    const on = await getSystemHealthPanel(await contextFor(owner), NOW);
    expect(on?.automaticPublishing).toEqual({ enabled: true });
    expect(on?.tokens.count).toBe(1);
  });

  it('a tela: "Desligada" no cartão dos tokens e a lista das rotinas desligadas, sem a lista de tokens nem "nunca executado"', async () => {
    await expiringAccount();
    const owner = await createUser({ role: RoleName.Owner });
    resetFakeRequest();
    const { token } = await createSession(owner.id, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
    const html = renderToStaticMarkup(
      (await SettingsPage()) as Parameters<typeof renderToStaticMarkup>[0],
    ).replaceAll('<!-- -->', '');
    expect(html).toContain('data-testid="tokens-stat-off"');
    expect(html).toContain('data-testid="instagram-routines-off"');
    expect(html.split('data-testid="instagram-routine-off"')).toHaveLength(7);
    for (const routine of INSTAGRAM_ROUTINES) {
      expect(html).toContain(routine.label);
    }
    expect(html.split(INSTAGRAM_MODE_TEXT.routineOff)).toHaveLength(7);
    expect(html).not.toContain('Tokens que vencem em 7 dias');
    expect(html).not.toContain('data-testid="expiring-token"');
    expect(html).not.toContain('nunca executado');
  });

  it('o batimento não avisa dos tokens vencendo (com a flag ligada, avisa)', async () => {
    await expiringAccount();
    const owner = await createUser({ role: RoleName.Owner });
    const log = captureLogger();
    const off = await runHeartbeat({ now: NOW, logger: log.logger });
    expect(off.expiringTokens).toBeNull();
    expect(off.alerts).toEqual({});
    expect(off.status).toBe('ok');
    expect(await getDb().select().from(notifications)).toEqual([]);
    expect(mailsTo(owner.email)).toEqual([]);

    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    resetEnvCache();
    const on = await runHeartbeat({
      now: new Date(NOW.getTime() + 5 * 60_000),
      logger: log.logger,
    });
    expect(on.expiringTokens).toBe(1);
    expect(Object.keys(on.alerts)).toEqual(['tokens_vencendo']);
  });
});
