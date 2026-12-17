import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTransaction } from '@/server/db/client';
import { cloudConnections } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { listCloudFolder } from '@/server/modules/cloud/browse';
import { issuePickerToken } from '@/server/modules/cloud/picker-token';
import { RoleName } from '@/shared/enums';
import { OAUTH_CALLBACK_BUDGET_MS } from '@/shared/rules/integrations';
import { contextFor } from '../../helpers/auth';
import { GOOGLE_API, GOOGLE_REFRESH, GOOGLE_TOKEN_URL, stubCloudEnv } from '../../helpers/cloud';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createCloudConnection, createUser } from '../../helpers/factories';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { useInlineMail } from '../../helpers/mail';

// Orçamento de tempo das requisições do usuário que falam com a nuvem (a listagem do seletor e o
// token do Google Picker; ARQUITETURA, seção 26, e MIDIA-237): **um prazo só por requisição**,
// que cobre a espera pela trava da conexão, a renovação do token e a chamada seguinte. Respostas
// atrasadas pelo MockAgent (`delay`) contra Postgres e Redis reais.

let http: FetchMock;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  stubCloudEnv();
  http = mockFetch();
});

afterEach(async () => {
  await http.restore();
  vi.unstubAllEnvs();
  resetEnvCache();
});

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NETWORK =
  'Não foi possível falar com o Google Drive agora. Verifique a conexão e tente de novo em alguns minutos.';

/** Gestor com uma conexão do Google cujo token já venceu (a renovação vai acontecer). */
async function expiredTokenSetup() {
  const client = await createClient({ name: 'Padaria Central' });
  const user = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
  const google = await createCloudConnection({
    clientId: client.id,
    userId: user.id,
    state: 'expiredToken',
    refreshToken: GOOGLE_REFRESH,
  });
  return { google, ctx: await contextFor(user) };
}

async function timed<T>(run: () => Promise<T>): Promise<{ result: T; elapsed: number }> {
  const started = performance.now();
  const result = await run();
  return { result, elapsed: performance.now() - started };
}

/**
 * Segura a linha da conexão (`FOR UPDATE`) numa transação à parte até `release()` — ou por 3 s
 * no máximo, para uma espera sem prazo aparecer no tempo medido em vez de travar o teste.
 */
async function holdConnectionLock(connectionId: number) {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
    setTimeout(resolve, 3_000);
  });
  let locked: () => void = () => undefined;
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const holder = withTransaction(async (tx) => {
    await tx
      .select({ id: cloudConnections.id })
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connectionId))
      .for('update');
    locked();
    await released;
  });
  await isLocked;
  return {
    release: async () => {
      release();
      await holder;
    },
  };
}

describe('orçamento de tempo da nuvem nas requisições do usuário', () => {
  it('listagem: renovação e lista lentas cabem num prazo só de 8 s; o que passa vira o erro de rede junto da lista (MIDIA-237)', async () => {
    const { google, ctx } = await expiredTokenSetup();
    // Cada chamada sozinha cabe nos 8 s; juntas (10 s), não.
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json', { delay: 5_000 });
    http.on('GET', `${GOOGLE_API}/drive/v3/files`).replyFixture('google/files_list.json', {
      delay: 5_000,
    });
    const { result, elapsed } = await timed(() =>
      listCloudFolder(ctx, { connectionUlid: google.ulid, folderId: null }),
    );
    expect(result).toEqual({ kind: 'error', message: NETWORK });
    expect(elapsed).toBeGreaterThanOrEqual(OAUTH_CALLBACK_BUDGET_MS - 100);
    expect(elapsed).toBeLessThan(OAUTH_CALLBACK_BUDGET_MS + 1_000);
  }, 20_000);

  it('listagem: com o prazo quase no fim depois da renovação, a lista nem sai (MIDIA-237)', async () => {
    const { google, ctx } = await expiredTokenSetup();
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json', { delay: 800 });
    const { result, elapsed } = await timed(() =>
      listCloudFolder(ctx, { connectionUlid: google.ulid, folderId: null }, { budgetMs: 1_200 }),
    );
    expect(result).toEqual({ kind: 'error', message: NETWORK });
    expect(elapsed).toBeLessThan(1_200 + 300);
    // Só a renovação foi chamada: a lista ficou de fora do orçamento.
    expect(http.calls().map((call) => new URL(call.fullUrl).host)).toEqual([
      'oauth2.googleapis.com',
    ]);
  });

  it('listagem: a espera pela trava de outra renovação também conta no prazo (lock_timeout), sem chamar o provedor', async () => {
    const { google, ctx } = await expiredTokenSetup();
    const lock = await holdConnectionLock(google.id);
    try {
      const { result, elapsed } = await timed(() =>
        listCloudFolder(ctx, { connectionUlid: google.ulid, folderId: null }, { budgetMs: 1_000 }),
      );
      expect(result).toEqual({ kind: 'error', message: NETWORK });
      expect(elapsed).toBeLessThan(1_000 + 500);
      expect(http.calls()).toHaveLength(0);
    } finally {
      await lock.release();
    }
  });

  it('token do Picker: a espera pela trava e a renovação lenta cabem no mesmo prazo; o que passa vira a recusa acionável', async () => {
    const { google, ctx } = await expiredTokenSetup();
    const lock = await holdConnectionLock(google.id);
    let waited: { result: Awaited<ReturnType<typeof issuePickerToken>>; elapsed: number };
    try {
      waited = await timed(() =>
        issuePickerToken(ctx, { connectionUlid: google.ulid }, { budgetMs: 1_000 }),
      );
    } finally {
      await lock.release();
    }
    expect(waited.result).toEqual({ kind: 'reconnect', message: NETWORK, lost: false });
    expect(waited.elapsed).toBeLessThan(1_000 + 500);

    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json', {
      delay: 2_000,
    });
    const slow = await timed(() =>
      issuePickerToken(ctx, { connectionUlid: google.ulid }, { budgetMs: 1_000 }),
    );
    expect(slow.result).toEqual({ kind: 'reconnect', message: NETWORK, lost: false });
    expect(slow.elapsed).toBeLessThan(1_000 + 500);
  });
});
