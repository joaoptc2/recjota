import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '@/server/auth/session';
import { NotificationType } from '@/server/db/schema';
import { INSTAGRAM_SCOPES } from '@/server/integrations/instagram';
import { resetEnvCache } from '@/server/lib/env';
import { completeInstagramConnection } from '@/server/modules/instagram/actions/complete-connection';
import { disconnectInstagramAccount } from '@/server/modules/instagram/actions/disconnect-account';
import { startInstagramConnection } from '@/server/modules/instagram/actions/start-connection';
import { retryFailedPost } from '@/server/modules/publishing/actions/retry-post';
import { dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import { runCreateContainer } from '@/server/modules/publishing/engine';
import { PostStatus, RoleName } from '@/shared/enums';
import { failedWhileDisconnectedNotice } from '@/shared/rules/integrations';
import { accountRemovedMessage, PUBLISHING_MESSAGES } from '@/shared/rules/publishing';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser, type UserRow } from '../../helpers/factories';
import { type FetchMock, fixture, mockFetch } from '../../helpers/http';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { engineHarness, notificationsOf, postRow, publishablePost } from '../../helpers/publishing';

/**
 * "Desconectar" e reconectar a conta do Instagram com post agendado no intervalo (revisão E3,
 * DESCONECTAR-POSTS-FALHAM-DE-VEZ; INSTAGRAM-383, INSTAGRAM-229). O "Desconectar" não pausa:
 * o post que vence com a conta desconectada falha de vez. O que muda é que o texto diz isso, a
 * falha diz que a conta foi desconectada (não "sem conta vinculada", que mandava escolher outra
 * conta) e a reconexão conta quantos posts precisam de "Publicar de novo" e onde estão.
 */

setupTemporaryStorage('rj-ig-reconnect-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-12-10T12:00:00Z');
const GRAPH = 'https://graph.instagram.com/v23.0';
const APP_SECRET = 'segredo-do-app-reconexao';
const SHORT_TOKEN = (
  fixture('instagram/oauth_access_token.json') as { data: Array<{ access_token: string }> }
).data[0]?.access_token as string;
const LONG_TOKEN = (fixture('instagram/long_lived_token.json') as { access_token: string })
  .access_token;

let http: FetchMock;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  vi.stubEnv('IG_APP_ID', 'app-id-reconexao');
  vi.stubEnv('IG_APP_SECRET', APP_SECRET);
  vi.stubEnv('IG_REDIRECT_URI', 'http://localhost:3000/api/oauth/instagram/callback');
  resetEnvCache();
  http = mockFetch();
});

afterEach(async () => {
  await http.restore();
});

/** As três respostas do callback: troca do code, token longo e o `/me` da conta. */
function mockExchangeFor(account: { externalId: string; username: string | null }): void {
  const oauth = fixture('instagram/oauth_access_token.json') as {
    data: Array<Record<string, unknown>>;
  };
  // A pessoa aceita todas as permissões que o webapp pede (a fixture real tem só as três do
  // Laravel, sem a de métricas, e o retorno ganharia o aviso dela).
  http
    .on('POST', 'https://api.instagram.com/oauth/access_token')
    .replyJson({ data: [{ ...oauth.data[0], permissions: INSTAGRAM_SCOPES.join(',') }] });
  http
    .on('GET', `${GRAPH}/access_token`, {
      query: {
        grant_type: 'ig_exchange_token',
        client_secret: APP_SECRET,
        access_token: SHORT_TOKEN,
      },
    })
    .replyFixture('instagram/long_lived_token.json');
  http
    .on('GET', `${GRAPH}/me`, {
      query: {
        fields: 'id,user_id,username,name,account_type,profile_picture_url',
        access_token: LONG_TOKEN,
      },
    })
    .replyJson({
      ...(fixture('instagram/me.json') as Record<string, unknown>),
      user_id: account.externalId,
      username: account.username,
    });
}

/** Conecta pelo fluxo real (início + callback) e devolve o retorno mostrado na página. */
async function connectThroughOAuth(user: UserRow, clientUlid: string, at: Date) {
  const { session } = await createSession(user.id, {});
  const started = await startInstagramConnection(
    await contextFor(user),
    { clientUlid },
    { sessionId: session.id },
  );
  if (started.kind !== 'redirect') throw new Error('esperava o redirecionamento');
  const state = new URL(started.url).searchParams.get('state');
  return completeInstagramConnection(
    await contextFor(user),
    { state, code: 'codigo', error: null, errorDescription: null },
    { sessionId: session.id },
    { logger: engineHarness().log.logger, now: () => at },
  );
}

describe('"Desconectar" com post agendado no intervalo e reconexão', () => {
  it('o post que vence com a conta desconectada falha de vez dizendo que a conta foi desconectada (não "sem conta vinculada"), o aviso leva o mesmo texto; reconectar no mesmo cliente diz quantos falharam e onde, e "Publicar de novo" devolve o post à fila', async () => {
    const setup = await publishablePost({ now: NOW, status: 'scheduled' });
    const owner = await createUser({ role: RoleName.Owner });
    const handle = `@${setup.account.username}`;
    const disconnected = await disconnectInstagramAccount(
      await contextFor(owner),
      { accountUlid: setup.account.ulid },
      NOW,
    );
    expect(disconnected.message).toContain('falham; depois de reconectar, use "Publicar de novo"');

    const harness = engineHarness();
    const run = await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    expect(run.outcome).toBe('failed:account');
    const failed = await postRow(setup.post.id);
    expect(failed.status).toBe(PostStatus.Failed);
    expect(failed.lastErrorIsPermanent).toBe(true);
    expect(failed.lastError).toBe(accountRemovedMessage(handle));
    expect(failed.lastError).not.toBe(PUBLISHING_MESSAGES.noAccount);
    expect(http.calls()).toHaveLength(0);
    const warnings = await notificationsOf(NotificationType.PostPublishFailed);
    expect(warnings.length).toBeGreaterThan(0);
    for (const warning of warnings) {
      expect((warning.data as { motivo?: string }).motivo).toBe(accountRemovedMessage(handle));
    }

    // Reconecta a mesma conta no mesmo cliente uma hora depois.
    mockExchangeFor(setup.account);
    const back = await connectThroughOAuth(
      owner,
      setup.client.ulid,
      new Date(NOW.getTime() + 3_600_000),
    );
    expect(back).toMatchObject({ kind: 'back', tone: 'success' });
    if (back.kind !== 'back') throw new Error('esperava o retorno à página do cliente');
    expect(back.message).toContain(`Conta ${handle} conectada ao cliente ${setup.client.name}.`);
    expect(back.message.endsWith(failedWhileDisconnectedNotice(1))).toBe(true);
    // Nada voltou à fila sozinho: o despachante não pega o post falho.
    const later = new Date(NOW.getTime() + 2 * 3_600_000);
    const idle = await dispatchDuePosts({
      now: later,
      logger: harness.log.logger,
      enqueue: async () => undefined,
    });
    expect(idle.dispatched).toBe(0);

    // "Publicar de novo" agenda para agora e o despachante pega.
    const retried = await retryFailedPost(
      await contextFor(owner),
      { postUlid: setup.post.ulid },
      later,
    );
    expect(retried.status).toBe(PostStatus.Scheduled);
    const dispatched = await dispatchDuePosts({
      now: new Date(later.getTime() + 120_000),
      logger: harness.log.logger,
      enqueue: async () => undefined,
    });
    expect(dispatched.dispatched).toBe(1);
  });

  it('reconectar sem post falho no intervalo não acrescenta nada; a conta que passa para outro cliente não conta os posts do cliente antigo', async () => {
    const setup = await publishablePost({ now: NOW, status: 'scheduled' });
    const owner = await createUser({ role: RoleName.Owner });
    await disconnectInstagramAccount(
      await contextFor(owner),
      { accountUlid: setup.account.ulid },
      NOW,
    );
    await runCreateContainer({ postId: setup.post.id, version: 1 }, engineHarness().deps(NOW));
    expect((await postRow(setup.post.id)).status).toBe(PostStatus.Failed);

    const other = await createClient({ name: 'Outro Cliente' });
    mockExchangeFor(setup.account);
    const moved = await connectThroughOAuth(owner, other.ulid, NOW);
    if (moved.kind !== 'back') throw new Error('esperava o retorno à página do cliente');
    expect(moved.tone).toBe('success');
    expect(moved.message).not.toContain('falhou enquanto');
    expect(moved.message).not.toContain('falharam enquanto');

    // Primeira conexão de uma conta nova: sem nada a contar.
    const fresh = await createClient({ name: 'Cliente Novo' });
    mockExchangeFor({ externalId: '17841499999999999', username: 'conta.nova' });
    const first = await connectThroughOAuth(owner, fresh.ulid, NOW);
    if (first.kind !== 'back') throw new Error('esperava o retorno à página do cliente');
    expect(first.message).toBe(
      `Conta @conta.nova conectada ao cliente Cliente Novo. O acesso é renovado automaticamente; validade atual até ${first.message.match(/até (\d{2}\/\d{2}\/\d{4})\./)?.[1]}.`,
    );
  });
});
