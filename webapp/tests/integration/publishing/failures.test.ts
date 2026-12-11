import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  mediaAssets,
  NotificationType,
  posts,
  socialAccounts,
} from '@/server/db/schema';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import { runCreateContainer, runPublishContainer } from '@/server/modules/publishing/engine';
import { ConnectionStatus, PostStatus, SocialPlatform } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import {
  ACCESS_TOKEN,
  APP_SECRET,
  callsTo,
  engineHarness,
  GRAPH,
  type Harness,
  logsOf,
  mockCreateContainer,
  mockQuota,
  notificationsOf,
  postRow,
  publishablePost,
} from '../../helpers/publishing';

// tests/Feature/Publishing/PublishFailureHandlingTest.php (INSTAGRAM-301 a INSTAGRAM-306) e o
// tratador de falhas (INSTAGRAM-101 a INSTAGRAM-107, INSTAGRAM-152, INSTAGRAM-153,
// INSTAGRAM-218, INSTAGRAM-219, INSTAGRAM-232, INSTAGRAM-352).

setupTemporaryStorage('rj-publish-fail-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-12-10T12:00:00Z');
const at = (iso: string) => new Date(`2026-12-10T${iso}:00Z`);

let http: FetchMock;
let harness: Harness;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  vi.stubEnv('IG_APP_SECRET', APP_SECRET);
  resetEnvCache();
  http = mockFetch();
  harness = engineHarness();
});

afterEach(async () => {
  await http.restore();
});

function failMedia(externalId: string, status: number, body: unknown, times = 1) {
  http.on('POST', `${GRAPH}/${externalId}/media`).replyJson(body, { status, times });
}

describe('falha permanente', () => {
  it('erro 190 falha de vez com instrução para reconectar, marca a conta como expirada e avisa uma vez (INSTAGRAM-301, INSTAGRAM-105, INSTAGRAM-152, INSTAGRAM-351)', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId);
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media`)
      .replyFixture('instagram/error_190.json', { status: 400 });
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('failed:container');
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.publishAttempts).toBe(1);
    expect(row.nextAttemptAt).toBeNull();
    expect(row.lockedAt).toBeNull();
    expect(row.lastError).toBe(
      `O acesso da conta @${setup.account.username} foi revogado ou expirou. Reconecte a conta em Integrações e reagende o post.`,
    );
    const [account] = await getDb()
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, setup.account.id));
    expect(account?.connectionStatus).toBe(ConnectionStatus.Expired);
    expect(account?.lastError).toBe(
      'O Instagram não reconhece mais o acesso desta conta. Clique em "Reconectar" e autorize novamente.',
    );
    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.logName, 'SocialAccount'));
    expect(audit).toHaveLength(1);
    // Aviso de falha (não o de conta expirada) ao gestor e ao autor, uma vez cada.
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(2);
    expect(await notificationsOf(NotificationType.SocialAccountExpired)).toHaveLength(0);
    // Sem retry: o despachante não pega mais o post.
    const later = await dispatchDuePosts({
      now: new Date(NOW.getTime() + 3_600_000),
      logger: harness.log.logger,
      enqueue: async () => undefined,
    });
    expect(later.dispatched).toBe(0);
    const failureLog = harness.log.withMessage('Publicação falhou')[0];
    expect(failureLog).toMatchObject({
      level: 'error',
      post_id: setup.post.id,
      etapa: 'container',
      tentativa: 1,
      permanente: true,
      proxima: null,
    });
  });

  it('código 10 e mídia recusada (100) são permanentes com a mensagem acionável (INSTAGRAM-152, INSTAGRAM-101)', async () => {
    const denied = await publishablePost({ now: NOW });
    mockQuota(http, denied.account.externalId);
    http
      .on('POST', `${GRAPH}/${denied.account.externalId}/media`)
      .replyFixture('instagram/error_10_permission.json', { status: 403 });
    await runCreateContainer({ postId: denied.post.id, version: 1 }, harness.deps(NOW));
    const deniedRow = await postRow(denied.post.id);
    expect(deniedRow.lastErrorIsPermanent).toBe(true);
    expect(deniedRow.lastError).toBe(
      `A conta @${denied.account.username} não concedeu as permissões necessárias. Reconecte a conta em Integrações aceitando todas as permissões.`,
    );

    const rejected = await publishablePost({ now: NOW, clientName: 'Padaria Sol' });
    mockQuota(http, rejected.account.externalId);
    http
      .on('POST', `${GRAPH}/${rejected.account.externalId}/media`)
      .replyFixture('instagram/error_100_media.json', { status: 400 });
    await runCreateContainer({ postId: rejected.post.id, version: 1 }, harness.deps(NOW));
    const rejectedRow = await postRow(rejected.post.id);
    expect(rejectedRow.lastErrorIsPermanent).toBe(true);
    expect(rejectedRow.lastError).toContain('aspect ratio');
  });

  it('mídia original ausente no disco falha de vez com o nome do arquivo (INSTAGRAM-304, MIDIA-171)', async () => {
    const setup = await publishablePost({ now: NOW });
    const [asset] = await getDb()
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, setup.media[0]?.id ?? 0));
    await unlink(path.join(getEnv().STORAGE_PATH, asset?.localPath ?? ''));
    mockQuota(http, setup.account.externalId);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.lastError).toContain('não foi encontrado');
    expect(row.lastError).toContain(asset?.filename ?? '?');
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
  });

  it('post sem mídia falha de vez com a instrução, sem criar container (INSTAGRAM-148, INSTAGRAM-073)', async () => {
    const setup = await publishablePost({ now: NOW, kinds: [] });
    mockQuota(http, setup.account.externalId);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.lastError).toBe('O post não tem mídia anexada. Adicione a mídia e reagende.');
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
  });

  it('conta desconectada falha sem chamar a API; conta conectada sem token falha antes do HTTP com 190 (INSTAGRAM-305, INSTAGRAM-060, INSTAGRAM-352, INSTAGRAM-146)', async () => {
    const expired = await publishablePost({
      now: NOW,
      account: { connectionStatus: ConnectionStatus.Expired },
    });
    const result = await runCreateContainer(
      { postId: expired.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('failed:account');
    expect(http.calls()).toHaveLength(0);
    const row = await postRow(expired.post.id);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.lastError).toBe(
      `A conta @${expired.account.username} está desconectada. Reconecte a conta em Integrações e reagende o post.`,
    );

    const noToken = await publishablePost({
      now: NOW,
      clientName: 'Padaria Sol',
      account: { accessToken: null },
    });
    const outcome = await runCreateContainer(
      { postId: noToken.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(outcome.outcome).toBe('failed:quota');
    expect(http.calls()).toHaveLength(0);
    const noTokenRow = await postRow(noToken.post.id);
    expect(noTokenRow.lastErrorIsPermanent).toBe(true);
    expect(noTokenRow.lastError).toContain('foi revogado ou expirou');
    const logs = await logsOf(noToken.post.id);
    expect(logs[0]).toMatchObject({ stage: 'quota', succeeded: false });
    expect(logs[0]?.error).toContain('não tem token de acesso');
  });

  it('e-mail de falha traz o motivo e o link do post, sem token (INSTAGRAM-306, INSTAGRAM-154)', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId);
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media`)
      .replyFixture('instagram/error_190.json', { status: 400 });
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const mail = mailsTo(setup.author.email)[0];
    expect(mail?.subject).toBe('Post não publicado — Café Aurora');
    expect(mail?.text).toContain('foi revogado ou expirou');
    expect(mail?.text).toContain(`/painel/posts/${setup.post.ulid}`);
    expect(JSON.stringify(mail)).not.toContain(ACCESS_TOKEN);
    const row = await postRow(setup.post.id);
    expect(row.lastError).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(await logsOf(setup.post.id))).not.toContain(ACCESS_TOKEN);
    expect(harness.log.text()).not.toContain(ACCESS_TOKEN);
  });
});

describe('falha transitória e backoff', () => {
  it('5xx entra no backoff 12:01, 12:06, 12:21, 13:21, 17:21 e desiste na sexta tentativa com um aviso só (INSTAGRAM-302, INSTAGRAM-107, INSTAGRAM-153, INSTAGRAM-021)', async () => {
    const setup = await publishablePost({ now: NOW });
    const external = setup.account.externalId;
    mockQuota(http, external);
    failMedia(external, 500, { error: { message: 'Service temporarily unavailable', code: 2 } }, 6);
    const expected = ['12:01', '12:06', '12:21', '13:21', '17:21'];
    let now = NOW;
    for (const [index, next] of expected.entries()) {
      const queued: unknown[] = [];
      const dispatched = await dispatchDuePosts({
        now,
        logger: harness.log.logger,
        enqueue: async (items) => {
          queued.push(...items);
        },
      });
      expect(dispatched.dispatched).toBe(1);
      expect(
        (await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(now)))
          .outcome,
      ).toBe('failed:container');
      const row = await postRow(setup.post.id);
      expect(row.status).toBe(PostStatus.Failed);
      expect(row.publishAttempts).toBe(index + 1);
      expect(row.lastErrorIsPermanent).toBe(false);
      expect(row.nextAttemptAt?.toISOString()).toBe(at(next).toISOString());
      // Antes da hora, o despachante não pega.
      const early = await dispatchDuePosts({
        now: new Date(at(next).getTime() - 1000),
        logger: harness.log.logger,
        enqueue: async () => undefined,
      });
      expect(early.dispatched).toBe(0);
      now = at(next);
    }
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(0);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(now));
    const row = await postRow(setup.post.id);
    expect(row.publishAttempts).toBe(6);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.nextAttemptAt).toBeNull();
    expect(row.lastError).toMatch(
      /^Falhou 6 vezes seguidas; o sistema parou de tentar\. Último erro: /,
    );
    expect(row.lastError).toMatch(/Corrija e reagende o post\.$/);
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(2);
    const logs = await logsOf(setup.post.id);
    expect(logs.filter((log) => log.stage === 'container').map((log) => log.attempt)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
    const after = await dispatchDuePosts({
      now: new Date(now.getTime() + 86_400_000),
      logger: harness.log.logger,
      enqueue: async () => undefined,
    });
    expect(after.dispatched).toBe(0);
    http.assertDone();
  });

  it('falha de rede, rate limit (4), 190 com HTTP 5xx (que marca a conta) e resposta sem id são transitórios (INSTAGRAM-303, INSTAGRAM-232, INSTAGRAM-218, INSTAGRAM-219)', async () => {
    const network = await publishablePost({ now: NOW });
    mockQuota(http, network.account.externalId);
    http
      .on('POST', `${GRAPH}/${network.account.externalId}/media`)
      .replyWithError(new Error('ECONNRESET'));
    await runCreateContainer({ postId: network.post.id, version: 1 }, harness.deps(NOW));

    const limited = await publishablePost({ now: NOW, clientName: 'Padaria Sol' });
    mockQuota(http, limited.account.externalId);
    http
      .on('POST', `${GRAPH}/${limited.account.externalId}/media`)
      .replyFixture('instagram/error_4.json', { status: 400 });
    await runCreateContainer({ postId: limited.post.id, version: 1 }, harness.deps(NOW));

    const token5xx = await publishablePost({ now: NOW, clientName: 'Loja Lua' });
    mockQuota(http, token5xx.account.externalId);
    http
      .on('POST', `${GRAPH}/${token5xx.account.externalId}/media`)
      .replyFixture('instagram/error_190.json', { status: 502 });
    await runCreateContainer({ postId: token5xx.post.id, version: 1 }, harness.deps(NOW));

    const malformed = await publishablePost({ now: NOW, clientName: 'Loja Mar' });
    mockQuota(http, malformed.account.externalId);
    http.on('POST', `${GRAPH}/${malformed.account.externalId}/media`).replyJson({ ok: true });
    await runCreateContainer({ postId: malformed.post.id, version: 1 }, harness.deps(NOW));

    for (const setup of [network, limited, token5xx, malformed]) {
      const row = await postRow(setup.post.id);
      expect(row.status).toBe(PostStatus.Failed);
      expect(row.lastErrorIsPermanent).toBe(false);
      expect(row.publishAttempts).toBe(1);
      expect(row.nextAttemptAt?.toISOString()).toBe(at('12:01').toISOString());
    }
    // 190 com 5xx é transitório para o post, mas marca a conta mesmo assim (a marcação só
    // olha o código, como no Laravel); as outras contas seguem conectadas.
    const accounts = await getDb().select().from(socialAccounts);
    expect(
      Object.fromEntries(accounts.map((account) => [account.id, account.connectionStatus])),
    ).toEqual({
      [network.account.id]: ConnectionStatus.Connected,
      [limited.account.id]: ConnectionStatus.Connected,
      [token5xx.account.id]: ConnectionStatus.Expired,
      [malformed.account.id]: ConnectionStatus.Connected,
    });
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(0);
    const warn = harness.log.withMessage('Publicação falhou');
    expect(warn.map((line) => line.level)).toEqual(['warn', 'warn', 'warn', 'warn']);
    http.assertDone();
  });

  it('falha no media_publish passa pelo tratador na etapa publish com a tentativa corrente (INSTAGRAM-095, INSTAGRAM-102)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        externalContainerId: '17889455560051444',
        containerCreatedAt: NOW,
        lockedAt: NOW,
        publishAttempts: 2,
      },
    });
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`)
      .replyJson({ error: { message: 'boom', code: 2 } }, { status: 503 });
    const result = await runPublishContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('failed:publish');
    const logs = await logsOf(setup.post.id);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ stage: 'publish', attempt: 3, succeeded: false });
    expect(logs[0]?.request).toEqual({
      creation_id: '17889455560051444',
      access_token: 'IGAA…0000',
    });
    const row = await postRow(setup.post.id);
    expect(row.publishAttempts).toBe(3);
    // 3ª falha: espera 15 min.
    expect(row.nextAttemptAt?.toISOString()).toBe(at('12:15').toISOString());
  });
});

describe('conta inválida', () => {
  it('o motor não confere a plataforma da conta: conta conectada do mesmo cliente segue para a Graph API do Instagram, como no Laravel (INSTAGRAM-353)', async () => {
    const setup = await publishablePost({
      now: NOW,
      account: { platform: SocialPlatform.Facebook },
    });
    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId);
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('container_created');
    http.assertDone();
  });

  it('post sem conta e conta de outro cliente falham de vez sem usar o token dela (INSTAGRAM-323, INSTAGRAM-147, INSTAGRAM-171)', async () => {
    const other = await publishablePost({ now: NOW, clientName: 'Outro Cliente' });
    const setup = await publishablePost({ now: NOW, clientName: 'Café Aurora' });
    await getDb()
      .update(posts)
      .set({ socialAccountId: other.account.id })
      .where(eq(posts.id, setup.post.id));
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    let row = await postRow(setup.post.id);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.lastError).toBe(
      'A conta do Instagram vinculada pertence a outro cliente. Escolha uma conta deste cliente e reagende.',
    );
    expect(http.calls()).toHaveLength(0);

    const none = await publishablePost({
      now: NOW,
      clientName: 'Sem Conta',
      post: { socialAccountId: null },
    });
    await runCreateContainer({ postId: none.post.id, version: 1 }, harness.deps(NOW));
    row = await postRow(none.post.id);
    expect(row.lastError).toBe(
      'O post não tem conta do Instagram vinculada. Escolha a conta e reagende.',
    );
    expect(http.calls()).toHaveLength(0);
    // O post do outro cliente seguiu intacto.
    expect((await postRow(other.post.id)).status).toBe(PostStatus.Approved);
  });
});
