import type { Job } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ativarAvisos, conferirAvisos, desativarAvisos } from '@/app/_actions/push';
import { getSessionState } from '@/server/auth/current-user';
import {
  createSession,
  SESSION_COOKIE,
  SESSION_IDLE_TIMEOUT_MS,
  validateSessionToken,
} from '@/server/auth/session';
import { clientRestrictedContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { clients, pushSubscriptions, sessions, users } from '@/server/db/schema';
import { getQueue, JobName, parseJobPayload, QueueName } from '@/server/jobs/queues';
import { DomainError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import { createLogger } from '@/server/lib/logger';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { eraseClient } from '@/server/modules/lgpd/erase';
import {
  getPushSubscriptionStatus,
  subscribeToPush,
  unsubscribeFromPush,
} from '@/server/modules/notifications/actions/push-subscriptions';
import { retryFailedJob } from '@/server/modules/system/actions/retry-failed-job';
import { logout } from '@/server/modules/users/actions/logout';
import { requestPasswordReset } from '@/server/modules/users/actions/request-password-reset';
import { resetPassword } from '@/server/modules/users/actions/reset-password';
import { loginAction } from '@/server/modules/users/form-actions';
import { pushConfigFrom, VAPID_GENERATE_COMMAND } from '@/server/push/config';
import { processSendPush, sendPushToUser } from '@/server/push/processor';
import { queuePushes } from '@/server/push/queue';
import { PUSH_SUBSCRIPTIONS_PER_USER } from '@/server/push/subscriptions';
import { ApprovalStatus, RoleName } from '@/shared/enums';
import { PUSH_MESSAGES, publishFailedPush } from '@/shared/rules/push';
import { PUSH_SCHEMA_MESSAGES } from '@/shared/schemas/push';
import { startWorker } from '@/worker/main';
import { processors } from '@/worker/processors';
import { approvalScenario, readyPost, tokenOf } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createPost, createUser, FACTORY_PASSWORD } from '../../helpers/factories';
import { takeActiveJob } from '../../helpers/failed-jobs';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';
import { linkIn, mailsTo, useInlineMail } from '../../helpers/mail';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';
import {
  fakeBrowserSubscription,
  subscribeDevice,
  TEST_VAPID,
  useVapidKeys,
} from '../../helpers/push';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Web Push (passo D3): inscrição e cancelamento pelo navegador (casos de
 * uso e Server Actions), o envio pela fila com o `fetch` interceptado (nada
 * de chamada real: o `MockAgent` recusa qualquer rede), a remoção da
 * inscrição que responde 404/410 e os avisos do fluxo de aprovação — o
 * aprovador recebe "aguardando aprovação" (sem o link com o token) e a equipe
 * recebe a decisão.
 */

const log = createLogger({ component: 'teste' });

async function rowsOf(userId: number) {
  return getDb().select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
}

async function pushJobs() {
  // Fila própria do push desde a Fase E (§8.1): nada de `send-push` na `mail`.
  const mail = await getQueue(QueueName.Mail).getJobs(['waiting', 'delayed']);
  expect(mail.filter((job) => job.name === JobName.SendPush)).toEqual([]);
  const jobs = await getQueue(QueueName.Push).getJobs(['waiting', 'delayed']);
  return jobs.filter((job) => job.name === JobName.SendPush).map((job) => job.data);
}

describe('configuração do Web Push (VAPID)', () => {
  it('sem chaves, com uma só ou inválida: desligado com o motivo e o que fazer, sem derrubar nada', () => {
    const base = { VAPID_SUBJECT: 'mailto:ti@agencia.test' };
    expect(pushConfigFrom({ ...base, VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' })).toEqual({
      enabled: false,
      reason: expect.stringContaining('VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY estão vazias'),
    });
    expect(
      pushConfigFrom({ ...base, VAPID_PUBLIC_KEY: TEST_VAPID.publicKey, VAPID_PRIVATE_KEY: '' }),
    ).toMatchObject({
      enabled: false,
      reason: expect.stringContaining('VAPID_PRIVATE_KEY está vazia'),
    });
    expect(
      pushConfigFrom({
        ...base,
        VAPID_PUBLIC_KEY: 'abc',
        VAPID_PRIVATE_KEY: TEST_VAPID.privateKey,
      }),
    ).toMatchObject({
      enabled: false,
      reason: expect.stringContaining(VAPID_GENERATE_COMMAND),
    });
    expect(
      pushConfigFrom({
        ...base,
        VAPID_PUBLIC_KEY: TEST_VAPID.publicKey,
        VAPID_PRIVATE_KEY: TEST_VAPID.privateKey,
      }),
    ).toEqual({
      enabled: true,
      publicKey: TEST_VAPID.publicKey,
      privateKey: TEST_VAPID.privateKey,
      subject: 'mailto:ti@agencia.test',
    });
  });
});

describe('inscrição e cancelamento pelo navegador', () => {
  useVapidKeys();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('inscreve, confere e cancela só a do próprio usuário; o aparelho passa para quem ativou por último', async () => {
    const ana = await createUser({ role: RoleName.Gestor });
    const bia = await createUser({ role: RoleName.ClientAdmin });
    const device = fakeBrowserSubscription();
    const anaSession = await createSession(ana.id, {});
    const biaSession = await createSession(bia.id, {});
    await subscribeDevice(ana, device, { userAgent: 'Chrome no Android', session: anaSession });
    expect(await rowsOf(ana.id)).toMatchObject([
      {
        endpoint: device.endpoint,
        p256dh: device.p256dh,
        auth: device.auth,
        userAgent: 'Chrome no Android',
      },
    ]);
    expect(
      await getPushSubscriptionStatus(
        await contextFor(ana),
        { endpoint: device.endpoint },
        { sessionId: anaSession.session.id },
      ),
    ).toEqual({
      subscribed: true,
    });
    // Outra pessoa não cancela nem enxerga a inscrição de Ana.
    expect(await unsubscribeFromPush(await contextFor(bia), { endpoint: device.endpoint })).toEqual(
      {
        removed: false,
      },
    );
    expect(
      await getPushSubscriptionStatus(
        await contextFor(bia),
        { endpoint: device.endpoint },
        { sessionId: biaSession.session.id },
      ),
    ).toEqual({
      subscribed: false,
    });
    // O mesmo navegador ativado por Bia passa a avisar Bia (e a sessão dela).
    await subscribeDevice(bia, device, { session: biaSession });
    expect(await rowsOf(ana.id)).toEqual([]);
    expect(await rowsOf(bia.id)).toHaveLength(1);
    expect(await unsubscribeFromPush(await contextFor(bia), { endpoint: device.endpoint })).toEqual(
      {
        removed: true,
      },
    );
    expect(await rowsOf(bia.id)).toEqual([]);
  });

  it('endereço fora dos serviços de push (SSRF), chaves inválidas e NUL: recusa com mensagem, nunca 500', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    const ctx = await contextFor(gestor);
    const meta = { sessionId: (await createSession(gestor.id, {})).session.id };
    const valid = fakeBrowserSubscription();
    for (const endpoint of [
      'http://fcm.googleapis.com/fcm/send/x',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/push',
      'https://fcm.googleapis.com.evil.test/x',
      'https://user:senha@fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://fcm.googleapis.com/x\u0000',
      'nada',
    ]) {
      await expect(subscribeToPush(ctx, { ...valid, endpoint }, meta)).rejects.toBeInstanceOf(
        ValidationError,
      );
    }
    await expect(subscribeToPush(ctx, { ...valid, p256dh: 'curta' }, meta)).rejects.toThrow(
      'O navegador entregou chaves de aviso inválidas',
    );
    await expect(subscribeToPush(ctx, { ...valid, auth: 123 }, meta)).rejects.toBeInstanceOf(
      ValidationError,
    );
    // Os serviços dos navegadores conhecidos passam.
    for (const host of [
      'https://updates.push.services.mozilla.com/wpush/v2/',
      'https://web.push.apple.com/',
      'https://wns2-by3p.notify.windows.com/w/?token=',
    ]) {
      await subscribeToPush(ctx, fakeBrowserSubscription(host), meta);
    }
  });

  it('teto de aparelhos por pessoa: o mais antigo sai; sem usuário (link mágico) → 403', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const ctx = await contextFor(user);
    const meta = { sessionId: (await createSession(user.id, {})).session.id };
    const first = fakeBrowserSubscription();
    await subscribeToPush(ctx, first, meta);
    for (let index = 0; index < PUSH_SUBSCRIPTIONS_PER_USER; index += 1) {
      await subscribeToPush(ctx, fakeBrowserSubscription(), meta);
    }
    const rows = await rowsOf(user.id);
    expect(rows).toHaveLength(PUSH_SUBSCRIPTIONS_PER_USER);
    expect(rows.map((row) => row.endpoint)).not.toContain(first.endpoint);
    await expect(
      subscribeToPush(clientRestrictedContext(1), fakeBrowserSubscription(), meta),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('"Sair" apaga a inscrição da sessão e a deste aparelho presa a outra sessão de quem sai (nunca a de outra pessoa)', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const other = await createUser({ role: RoleName.Gestor });
    const { token } = await subscribeDevice(user);
    const { device: otherDevice } = await subscribeDevice(other);
    await logout(token, { pushEndpoint: otherDevice.endpoint });
    expect(await rowsOf(user.id)).toEqual([]);
    expect(await rowsOf(other.id)).toHaveLength(1);
    // Inscrição deste navegador presa a outra sessão do mesmo usuário: o endereço a apaga.
    const { device } = await subscribeDevice(user);
    const second = await createSession(user.id, {});
    await logout(second.token, { pushEndpoint: device.endpoint });
    expect(await rowsOf(user.id)).toEqual([]);
    // Sem endereço (sem JavaScript) ou com lixo, só sai.
    const third = await createSession(user.id, {});
    await expect(logout(third.token, { pushEndpoint: 'lixo\u0000' })).resolves.toEqual({
      redirectTo: '/entrar',
    });
  });

  it('Server Actions do botão: ativar, conferir e desativar com a sessão do navegador', async () => {
    const user = await createUser({ role: RoleName.ClientAdmin });
    resetFakeRequest();
    const { token } = await createSession(user.id, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
    const device = fakeBrowserSubscription();
    expect(await ativarAvisos(device)).toEqual({ ok: true, message: PUSH_MESSAGES.enabled });
    expect(await conferirAvisos({ endpoint: device.endpoint })).toEqual({
      ok: true,
      data: { subscribed: true },
    });
    const refused = await ativarAvisos({ ...device, endpoint: 'https://evil.test/x' });
    expect(refused).toMatchObject({ ok: false, status: 422 });
    expect(await desativarAvisos({ endpoint: device.endpoint })).toEqual({
      ok: true,
      message: PUSH_MESSAGES.disabled,
    });
    expect(await rowsOf(user.id)).toEqual([]);
  });
});

describe('Web Push desligado (sem chaves VAPID)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('inscrever responde 409 com o texto de cada área; nada é enfileirado', async () => {
    const agency = await createUser({ role: RoleName.Gestor });
    const client = await createUser({ role: RoleName.ClientAdmin });
    await expect(
      subscribeToPush(await contextFor(agency), fakeBrowserSubscription(), {
        sessionId: (await createSession(agency.id, {})).session.id,
      }),
    ).rejects.toThrow(PUSH_MESSAGES.unavailableAgency);
    const error = await subscribeToPush(await contextFor(client), fakeBrowserSubscription(), {
      sessionId: (await createSession(client.id, {})).session.id,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).status).toBe(409);
    expect((error as DomainError).message).toBe(PUSH_MESSAGES.unavailablePortal);
    expect(
      await queuePushes([
        { userId: agency.id, message: { title: 't', body: 'b', url: '/painel', tag: 'x' } },
      ]),
    ).toBe(0);
    expect(
      await sendPushToUser(
        { userId: agency.id, title: 't', body: 'b', url: '/painel', tag: 'x' },
        log,
      ),
    ).toEqual({ sent: 0, removed: 0, failed: 0, skipped: 'disabled' });
  });
});

describe('envio pela fila (fetch interceptado)', () => {
  useVapidKeys();
  let http: FetchMock;
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    http = mockFetch();
  });
  afterEach(async () => {
    await http.restore();
  });

  it('só quem tem aparelho inscrito gera job; o job leva título, texto, caminho e tag', async () => {
    const withDevice = await createUser({ role: RoleName.Gestor });
    const without = await createUser({ role: RoleName.Gestor });
    await subscribeDevice(withDevice);
    const message = {
      title: 'Título',
      body: 'Texto',
      url: '/painel/posts/01J',
      tag: 'decisao-01J-v1',
    };
    expect(
      await queuePushes([
        { userId: withDevice.id, message },
        { userId: without.id, message },
      ]),
    ).toBe(1);
    expect(await pushJobs()).toEqual([{ userId: withDevice.id, ...message }]);
  });

  it('201 entrega e marca o uso; 404 e 410 apagam a inscrição; 500 fica para a próxima (cabeçalhos VAPID, corpo cifrado, TTL de 1 dia)', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const session = await createSession(user.id, {});
    const ok = fakeBrowserSubscription();
    const gone = fakeBrowserSubscription('https://updates.push.services.mozilla.com/wpush/v2/');
    const missing = fakeBrowserSubscription('https://web.push.apple.com/');
    const broken = fakeBrowserSubscription('https://wns2-by3p.notify.windows.com/w/?token=');
    for (const device of [ok, gone, missing, broken]) {
      await subscribeDevice(user, device, { session });
    }
    http
      .on('POST', ok.endpoint, {
        headers: {
          authorization: /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/,
          'content-encoding': 'aes128gcm',
          ttl: '86400',
          urgency: 'normal',
        },
      })
      .reply('', { status: 201 });
    http.on('POST', gone.endpoint).reply('', { status: 410 });
    http.on('POST', missing.endpoint).reply('', { status: 404 });
    http.on('POST', broken.endpoint).reply('erro', { status: 500 });

    const result = await sendPushToUser(
      {
        userId: user.id,
        title: 'Aprovação pendente — Acme',
        body: 'Um post espera',
        url: '/portal/aprovacoes',
        tag: 't',
      },
      log,
    );
    expect(result).toEqual({ sent: 1, removed: 2, failed: 1 });
    http.assertDone();
    const rows = await rowsOf(user.id);
    expect(rows.map((row) => row.endpoint).sort()).toEqual([ok.endpoint, broken.endpoint].sort());
    expect(rows.find((row) => row.endpoint === ok.endpoint)?.lastUsedAt).toBeInstanceOf(Date);
    expect(rows.find((row) => row.endpoint === broken.endpoint)?.lastUsedAt).toBeNull();
    // O conteúdo vai cifrado: o texto não aparece no corpo da requisição.
    const sent = http.calls().find((call) => call.origin === new URL(ok.endpoint).origin);
    expect(String(sent?.body ?? '')).not.toContain('Aprovação pendente');
  });

  it('falha de rede não derruba o job; usuário desativado não recebe e perde as inscrições', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const { device } = await subscribeDevice(user);
    http.on('POST', device.endpoint).replyWithError(new Error('ECONNRESET'));
    expect(
      await sendPushToUser(
        { userId: user.id, title: 't', body: 'b', url: '/painel', tag: 'x' },
        log,
      ),
    ).toEqual({ sent: 0, removed: 0, failed: 1 });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, user.id));
    expect(
      await sendPushToUser(
        { userId: user.id, title: 't', body: 'b', url: '/painel', tag: 'x' },
        log,
      ),
    ).toEqual({ sent: 0, removed: 0, failed: 0, skipped: 'inactive' });
    expect(await rowsOf(user.id)).toEqual([]);
  });
});

describe('avisos do fluxo de aprovação no aparelho', () => {
  useInlineMail();
  useVapidKeys();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('o aprovador recebe "Aprovação pendente" que leva ao cartão no portal (nunca o link com o token); a equipe recebe a decisão', async () => {
    const s = await approvalScenario({ client: { name: 'Acme Café' } });
    const approver = s.approver;
    if (approver === undefined || s.ctx.approver === null) throw new Error('sem aprovador');
    const member = s.gestor;
    await subscribeDevice(approver);
    await subscribeDevice(member);
    const post = await readyPost(s.client.id, s.account.id, { caption: 'Promoção de verão' });

    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    const link = sent.links[0];
    if (link === undefined) throw new Error('sem link');
    const requested = await pushJobs();
    expect(requested).toEqual([
      {
        userId: approver.id,
        title: 'Aprovação pendente — Acme Café',
        body: 'Um post espera o seu aval: Promoção de verão',
        url: `/portal/aprovacoes?post=${post.ulid}#post-${post.ulid}`,
        tag: `aprovacao-${post.ulid}-v1`,
        // O marcador do cliente (exclusão LGPD, §30) vai no job, não ao aparelho.
        clientUlid: s.client.ulid,
      },
    ]);
    expect(JSON.stringify(requested)).not.toContain(tokenOf(link.url));
    expect(JSON.stringify(requested)).not.toContain('/aprovar/');

    await resetRedis();
    await decideByMagicLink(tokenOf(link.url), {
      postUlid: post.ulid,
      decision: ApprovalStatus.Approved,
      name: 'Marcos',
    });
    const decided = await pushJobs();
    expect(decided).toEqual([
      expect.objectContaining({
        userId: member.id,
        title: 'Marcos aprovou um post — Acme Café',
        body: 'Promoção de verão',
        url: `/painel/posts/${post.ulid}`,
        tag: `decisao-${post.ulid}-v1`,
        clientUlid: s.client.ulid,
      }),
    ]);
  });
});

describe('a inscrição vive com a sessão em que foi ativada (PUSH-SESSAO)', () => {
  useInlineMail();
  useVapidKeys();
  let http: FetchMock;
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
    http = mockFetch();
  });
  afterEach(async () => {
    await http.restore();
  });

  const message = {
    title: 'Aprovação pendente — Acme',
    body: 'Um post espera o seu aval: legenda ainda não publicada',
    url: '/portal/aprovacoes',
    tag: 'aprovacao-x-v1',
  };

  it('redefinir a senha (aparelho perdido) encerra as sessões e apaga as inscrições: nada mais é enfileirado nem enviado', async () => {
    const user = await createUser({ role: RoleName.ClientAdmin, email: 'ana@cliente.test' });
    await subscribeDevice(user);
    await subscribeDevice(user);
    expect(await rowsOf(user.id)).toHaveLength(2);

    await requestPasswordReset({ email: 'ana@cliente.test' });
    const [mail] = mailsTo('ana@cliente.test');
    if (mail === undefined) throw new Error('sem e-mail de redefinição');
    const url = linkIn(mail, '/redefinir-senha/');
    await resetPassword({
      token: decodeURIComponent(url.pathname.replace('/redefinir-senha/', '')),
      email: 'ana@cliente.test',
      password: 'nova-senha-123',
      passwordConfirmation: 'nova-senha-123',
    });

    expect(await getDb().select().from(sessions).where(eq(sessions.userId, user.id))).toEqual([]);
    expect(await rowsOf(user.id)).toEqual([]);
    expect(await queuePushes([{ userId: user.id, message }])).toBe(0);
    expect(await sendPushToUser({ userId: user.id, ...message }, log)).toEqual({
      sent: 0,
      removed: 0,
      failed: 0,
    });
    expect(http.calls()).toEqual([]);
  });

  it('sessão vencida: nada é enfileirado, o worker não manda e apaga; a validação que derruba a sessão leva a inscrição junto', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const expired = await subscribeDevice(user);
    const alive = await subscribeDevice(user);
    await getDb()
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(sessions.id, expired.session.id));
    http.on('POST', alive.device.endpoint).reply('', { status: 201 });

    // Só o aparelho da sessão viva conta e recebe.
    expect(await sendPushToUser({ userId: user.id, ...message }, log)).toEqual({
      sent: 1,
      removed: 1,
      failed: 0,
    });
    http.assertDone();
    expect((await rowsOf(user.id)).map((row) => row.endpoint)).toEqual([alive.device.endpoint]);

    // Sem nenhuma sessão viva: nem job.
    await getDb()
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(sessions.id, alive.session.id));
    expect(await queuePushes([{ userId: user.id, message }])).toBe(0);
    expect((await validateSessionToken(alive.token)).status).toBe('none');
    expect(await rowsOf(user.id)).toEqual([]);
  });

  it('a sessão no banco nunca sobrevive ao cookie: páginas (cookie só leitura) não a renovam, e quando o cookie vence no navegador o aparelho para de receber (PUSH-SESSAO-COOKIE)', async () => {
    const user = await createUser({ role: RoleName.ClientAdmin });
    // Entrou há quase 30 dias: o cookie gravado no login vence em 10 minutos.
    const loginAt = new Date(Date.now() - SESSION_IDLE_TIMEOUT_MS + 10 * 60_000);
    const session = await createSession(user.id, {}, { now: loginAt });
    const cookieExpires = session.session.expiresAt;
    await subscribeDevice(user, undefined, { session });

    // A pessoa navega pelas páginas (Server Component: o cookie não pode ser gravado),
    // com a renovação de 15 minutos vencida.
    resetFakeRequest({ cookiesReadOnly: true });
    fakeRequest.cookies.set(SESSION_COOKIE, {
      name: SESSION_COOKIE,
      value: session.token,
      options: {},
    });
    expect((await getSessionState()).status).toBe('active');
    const [row] = await getDb().select().from(sessions).where(eq(sessions.id, session.session.id));
    expect(row?.expiresAt.getTime()).toBeLessThanOrEqual(cookieExpires.getTime());

    // 20 minutos depois (tudo andando para trás junto): o cookie venceu no navegador.
    await getDb()
      .update(sessions)
      .set({
        expiresAt: sql`${sessions.expiresAt} - interval '20 minutes'`,
        lastSeenAt: sql`${sessions.lastSeenAt} - interval '20 minutes'`,
      })
      .where(eq(sessions.id, session.session.id));
    // Antes, o banco tinha ganhado mais 30 dias na página: o push seguia para o aparelho
    // deslogado (com nome de cliente e trecho de legenda na tela de bloqueio).
    expect(await queuePushes([{ userId: user.id, message }])).toBe(0);
    expect(await sendPushToUser({ userId: user.id, ...message }, log)).toMatchObject({ sent: 0 });
    expect(http.calls()).toEqual([]);
  });

  it('"Sair" encerra a sessão e a inscrição dela mesmo sem o endereço (sem JavaScript); o outro aparelho continua', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const phone = await subscribeDevice(user);
    const laptop = await subscribeDevice(user);
    await logout(phone.token);
    expect((await rowsOf(user.id)).map((row) => row.endpoint)).toEqual([laptop.device.endpoint]);
  });

  it('entrar com outra conta no mesmo navegador encerra a sessão anterior dele e os avisos dela', async () => {
    const ana = await createUser({ role: RoleName.ClientAdmin, email: 'ana@cliente.test' });
    await createUser({ role: RoleName.Gestor, email: 'bia@agencia.test' });
    const { token } = await subscribeDevice(ana);
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
    const form = new FormData();
    form.set('email', 'bia@agencia.test');
    form.set('password', FACTORY_PASSWORD);
    expect(await loginAction(form)).toMatchObject({ ok: true, redirectTo: '/painel' });
    expect(fakeRequest.cookies.get(SESSION_COOKIE)?.value).not.toBe(token);
    expect((await validateSessionToken(token)).status).toBe('none');
    expect(await rowsOf(ana.id)).toEqual([]);
  });

  it('conferir: outra pessoa vê "desativado"; a mesma pessoa noutra sessão deste navegador fica com a inscrição, presa à sessão atual', async () => {
    const ana = await createUser({ role: RoleName.Gestor });
    const bia = await createUser({ role: RoleName.Gestor });
    const { device, session } = await subscribeDevice(ana);
    const biaSession = await createSession(bia.id, {});
    expect(
      await getPushSubscriptionStatus(
        await contextFor(bia),
        { endpoint: device.endpoint },
        { sessionId: biaSession.session.id },
      ),
    ).toEqual({ subscribed: false });
    expect(
      await getPushSubscriptionStatus(
        await contextFor(ana),
        { endpoint: device.endpoint },
        { sessionId: session.id },
      ),
    ).toEqual({ subscribed: true });
    // O cookie da sessão antiga sumiu deste navegador (ex.: limpo à mão) e Ana entrou de novo.
    const again = await createSession(ana.id, {});
    expect(
      await getPushSubscriptionStatus(
        await contextFor(ana),
        { endpoint: device.endpoint },
        { sessionId: again.session.id },
      ),
    ).toEqual({ subscribed: true });
    const [row] = await rowsOf(ana.id);
    expect(row?.sessionId).toBe(again.session.id);
    await logout(again.token);
    expect(await rowsOf(ana.id)).toEqual([]);
  });

  it('inscrever exige uma sessão viva do próprio usuário (sessão de outra pessoa ou vencida → recusa com mensagem, nada gravado)', async () => {
    const ana = await createUser({ role: RoleName.Gestor });
    const bia = await createUser({ role: RoleName.Gestor });
    const biaSession = await createSession(bia.id, {});
    await expect(
      subscribeToPush(await contextFor(ana), fakeBrowserSubscription(), {
        sessionId: biaSession.session.id,
        userAgent: null,
      }),
    ).rejects.toBeInstanceOf(DomainError);
    const old = await createSession(ana.id, {});
    await getDb()
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, old.session.id));
    await expect(
      subscribeToPush(await contextFor(ana), fakeBrowserSubscription(), {
        sessionId: old.session.id,
        userAgent: null,
      }),
    ).rejects.toThrow('Sua sessão neste aparelho terminou');
    expect(await rowsOf(ana.id)).toEqual([]);
  });
});

describe('inscrição forjada que passaria no formato (PUSH-P256DH-PONTO, PUSH-ENDPOINT-MULTIBYTE)', () => {
  useVapidKeys();
  let http: FetchMock;
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    http = mockFetch();
  });
  afterEach(async () => {
    await http.restore();
  });

  it('p256dh no formato certo mas fora da curva P-256: recusada na inscrição com mensagem', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const session = await createSession(user.id, {});
    const forged = { ...fakeBrowserSubscription(), p256dh: `B${'A'.repeat(86)}` };
    await expect(
      subscribeToPush(await contextFor(user), forged, {
        sessionId: session.session.id,
        userAgent: null,
      }),
    ).rejects.toThrow('O navegador entregou chaves de aviso inválidas');
    expect(await rowsOf(user.id)).toEqual([]);
  });

  it('chave inválida já gravada (importada ou de antes da regra): o job não cai, ela sai como morta e os outros aparelhos recebem', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const gone = await subscribeDevice(
      user,
      fakeBrowserSubscription('https://updates.push.services.mozilla.com/wpush/v2/'),
    );
    const ok = await subscribeDevice(user);
    const forged = fakeBrowserSubscription();
    await getDb()
      .insert(pushSubscriptions)
      .values({
        userId: user.id,
        sessionId: ok.session.id,
        endpoint: forged.endpoint,
        p256dh: `B${'A'.repeat(86)}`,
        auth: forged.auth,
      });
    http.on('POST', gone.device.endpoint).reply('', { status: 410 });
    http.on('POST', ok.device.endpoint).reply('', { status: 201 });
    expect(
      await sendPushToUser(
        { userId: user.id, title: 't', body: 'b', url: '/painel', tag: 'x' },
        log,
      ),
    ).toEqual({ sent: 1, removed: 2, failed: 0 });
    http.assertDone();
    expect((await rowsOf(user.id)).map((row) => row.endpoint)).toEqual([ok.device.endpoint]);
  });

  it('endereço longo com caracteres de vários bytes: recusado no formato (422), nunca erro de banco com a credencial no log', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const session = await createSession(user.id, {});
    const cjk = Array.from({ length: 2000 }, (_, index) =>
      String.fromCodePoint(0x4e00 + (index % 2000)),
    ).join('');
    const endpoint = `https://fcm.googleapis.com/fcm/send/${cjk}`;
    const error = await subscribeToPush(
      await contextFor(user),
      { ...fakeBrowserSubscription(), endpoint },
      { sessionId: session.session.id, userAgent: null },
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).message).toBe(PUSH_SCHEMA_MESSAGES.endpoint);
    expect(await rowsOf(user.id)).toEqual([]);
  });
});

describe('usuário excluído (soft delete) não recebe push (RECIPIENTS-SOFTDELETE)', () => {
  useVapidKeys();
  let http: FetchMock;
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    http = mockFetch();
  });
  afterEach(async () => {
    await http.restore();
  });

  it('excluído com is_active ainda verdadeiro: nada enviado e as inscrições saem', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    await subscribeDevice(user);
    await getDb().update(users).set({ deletedAt: new Date() }).where(eq(users.id, user.id));
    expect(
      await sendPushToUser(
        { userId: user.id, title: 't', body: 'b', url: '/painel', tag: 'x' },
        log,
      ),
    ).toEqual({ sent: 0, removed: 0, failed: 0, skipped: 'inactive' });
    expect(http.calls()).toEqual([]);
    expect(await rowsOf(user.id)).toEqual([]);
  });
});

describe('o worker descarta o aviso de post ou cliente que não existe mais (revisão E4, LGPD-PUSH-FALHO-REENVIADO)', () => {
  useVapidKeys();
  let http: FetchMock;
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    http = mockFetch();
  });
  afterEach(async () => {
    await http.restore();
  });

  it('post e cliente vivos: entrega; cliente arquivado, cliente excluído de vez (com os posts), só o marcador de um cliente que sumiu ou só o post sumido (job de antes do marcador): descarta sem erro e sem envio, com um log só com ids', async () => {
    const member = await createUser({ role: RoleName.Gestor });
    const { device } = await subscribeDevice(member);
    const client = await createClient({ name: 'Cliente Que Sai' });
    const post = await createPost({ clientId: client.id, caption: 'Legenda que não pode vazar' });
    const job = {
      userId: member.id,
      ...publishFailedPush({
        clientName: client.name,
        caption: post.caption,
        typeLabel: 'Imagem',
        postUlid: post.ulid,
        version: 1,
      }),
      clientUlid: client.ulid,
    };
    const capture = captureLogger();
    // O que o descarte grava no próprio job (revisão E5): só ids, sem o título e a legenda.
    const scrubbed: unknown[] = [];
    const fakeJob = {
      id: 'job-de-teste',
      updateData: async (data: unknown) => {
        scrubbed.push(data);
      },
    } as unknown as Job;
    const context = { job: fakeJob, logger: capture.logger };
    http.on('POST', device.endpoint).reply('', { status: 201 });
    expect(await processSendPush(job, context)).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(scrubbed).toEqual([]);
    http.assertDone();
    const gone = { sent: 0, removed: 0, failed: 0, skipped: 'gone' };

    // Cliente arquivado (soft delete): o post continua no banco, mas o aviso não sai.
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, client.id));
    expect(await processSendPush(job, context)).toEqual(gone);

    // Cliente excluído de vez: os posts saem em cascata.
    await getDb().update(clients).set({ deletedAt: null }).where(eq(clients.id, client.id));
    await eraseClient(client.id, { causerId: null, logger: createLogger({ component: 'teste' }) });
    expect(await processSendPush(job, context)).toEqual(gone);
    // Só o marcador cita o cliente (caminho e tag sem ULID).
    expect(await processSendPush({ ...job, url: '/painel', tag: 'aviso' }, context)).toEqual(gone);
    // Job de antes do marcador: só o post (caminho e tag) cita o cliente.
    const { clientUlid: _marker, ...withoutMarker } = job;
    expect(await processSendPush(withoutMarker, context)).toEqual(gone);

    // Nenhum envio depois do primeiro; o log de cada descarte só tem ids.
    expect(http.calls()).toHaveLength(1);
    const lines = capture.withMessage(
      'Push descartado: o post ou o cliente citado não existe mais',
    );
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatchObject({
      user_id: member.id,
      client_ulid: client.ulid,
      citados: [client.ulid, post.ulid],
    });
    expect(lines[2]).toMatchObject({ citados: [client.ulid] });
    expect(lines[3]).toMatchObject({ client_ulid: null, citados: [post.ulid] });
    expect(capture.text()).not.toContain('Cliente Que Sai');
    expect(capture.text()).not.toContain('Legenda que não pode vazar');
    // Cada descarte reduziu o job aos ids (revisão E5, LGPD-RESTO-NA-FILA).
    const ids = { discarded: true, userId: member.id, url: job.url, tag: job.tag };
    expect(scrubbed).toEqual([
      { ...ids, clientUlid: client.ulid },
      { ...ids, clientUlid: client.ulid },
      { ...ids, url: '/painel', tag: 'aviso', clientUlid: client.ulid },
      ids,
    ]);
    expect(JSON.stringify(scrubbed)).not.toContain('Cliente Que Sai');
    expect(JSON.stringify(scrubbed)).not.toContain('Legenda que não pode vazar');
  });

  it('aviso em andamento na hora da exclusão (a limpeza não alcança o job travado): o worker o descarta e tira o título e a legenda do próprio job; falhando depois (trava perdida), o registro falho só tem ids, e o "Tentar de novo" nele só o descarta outra vez, sem envio (revisão E5, LGPD-RESTO-NA-FILA)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const member = await createUser({ role: RoleName.Gestor });
    await subscribeDevice(member);
    const client = await createClient({ name: 'Cliente Sonda Sai' });
    const post = await createPost({ clientId: client.id, caption: 'Legenda sonda privada' });
    await getQueue(QueueName.Push).add(JobName.SendPush, {
      userId: member.id,
      ...publishFailedPush({
        clientName: client.name,
        caption: post.caption,
        typeLabel: 'Imagem',
        postUlid: post.ulid,
        version: 1,
      }),
      clientUlid: client.ulid,
    });
    const active = await takeActiveJob(QueueName.Push);
    const jobId = String(active.job.id);
    const stored = async () => (await getQueue(QueueName.Push).getJob(jobId))?.data;
    try {
      await eraseClient(client.id, { causerId: owner.id, logger: log });
      // Travado pelo worker, o job continua no Redis com o nome e a legenda.
      expect(JSON.stringify(await stored())).toContain('Cliente Sonda Sai');

      const capture = captureLogger();
      const data = parseJobPayload(JobName.SendPush, active.job.data);
      expect(await processSendPush(data, { job: active.job, logger: capture.logger })).toEqual({
        sent: 0,
        removed: 0,
        failed: 0,
        skipped: 'gone',
      });
      const ids = {
        discarded: true,
        userId: member.id,
        url: `/painel/posts/${post.ulid}`,
        tag: data.tag,
        clientUlid: client.ulid,
      };
      expect(await stored()).toEqual(ids);
      expect(capture.text()).not.toContain('Cliente Sonda Sai');

      // A gravação do resultado falha depois (trava perdida): o falho fica 14 dias, só com ids.
      await active.fail('trava perdida');
    } finally {
      await active.close();
    }
    const failed = await getQueue(QueueName.Push).getFailed(0, -1);
    expect(failed.map((job) => job.data)).toEqual([
      expect.objectContaining({ discarded: true, userId: member.id }),
    ]);
    expect(JSON.stringify(failed.map((job) => job.data))).not.toMatch(
      /Cliente Sonda Sai|Legenda sonda privada|Post não publicado/,
    );

    // "Tentar de novo": o worker só o descarta de novo; nada sai para o aparelho.
    await retryFailedJob(await contextFor(owner), { ref: `${QueueName.Push}:${jobId}` });
    const handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Push] });
    try {
      await vi.waitFor(
        async () => {
          expect(await getQueue(QueueName.Push).getJobState(jobId)).toBe('completed');
        },
        { timeout: 10_000, interval: 50 },
      );
    } finally {
      await handle.stop();
    }
    const done = await getQueue(QueueName.Push).getJob(jobId);
    expect(done?.returnvalue).toEqual({ sent: 0, removed: 0, failed: 0, skipped: 'gone' });
    expect(done?.data).toEqual(expect.objectContaining({ discarded: true }));
    expect(http.calls()).toEqual([]);
  });

  it('aviso que não cita post nem cliente (sem ULID e sem marcador) segue como antes', async () => {
    const member = await createUser({ role: RoleName.Gestor });
    const { device } = await subscribeDevice(member);
    http.on('POST', device.endpoint).reply('', { status: 201 });
    const context = { job: {} as Job, logger: log };
    expect(
      await processSendPush(
        { userId: member.id, title: 't', body: 'b', url: '/painel', tag: 'x' },
        context,
      ),
    ).toEqual({ sent: 1, removed: 0, failed: 0 });
    http.assertDone();
  });
});
