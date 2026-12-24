import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { closeQueues, getQueue, QueueName } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import { setMailDispatcher } from '@/server/mail/send';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import {
  approveAllAction,
  decideFromQueueAction,
  reissueLinkAction,
  submitFromComposerAction,
  submitFromPostPageAction,
} from '@/server/modules/approvals/form-actions';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { getEditPostPage } from '@/server/modules/posts/queries';
import { ApprovalStatus, PostStatus, RoleName } from '@/shared/enums';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { approvalScenario, linksOf, readyPost, reloadPost, tokenOf } from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * E-mails e avisos com o Redis fora do ar (B-14; ARQUITETURA §6 e §8.1): o `MailOutbox`
 * enfileira tudo de um caso de uso de uma vez (`enqueueMany`: uma espera de até 2 s pela
 * conexão e um `addBulk`), então a resposta não passa de ~2,5 s por mais destinatários e
 * posts que haja; e quem chama usa o que o envio devolveu — a tela diz que o e-mail não
 * saiu, em vez de "a caminho" ou "a equipe foi avisada". Os casos de uso rodam com a fila
 * de verdade (sem trocar o despacho), com o banco no ar e o Redis numa porta fechada.
 */

/** Porta fechada: o Redis "fora do ar" responde com ECONNREFUSED. */
const DOWN_REDIS_URL = 'redis://127.0.0.1:1';
/**
 * Teto da resposta: a espera única pela conexão (2 s) mais o trabalho no banco, com folga
 * para a suíte rodando em paralelo numa máquina carregada (medido: 2,0–2,3 s). Sem o envio
 * único, os casos com vários destinatários ou posts levam 6 s ou mais.
 */
const MAX_RESPONSE_MS = 3_000;
const T0 = new Date('2026-03-10T15:00:00.000Z');

async function signIn(userId: number): Promise<void> {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

async function redisDown(): Promise<void> {
  await closeQueues();
  vi.stubEnv('REDIS_URL', DOWN_REDIS_URL);
  resetEnvCache();
}

async function redisBack(): Promise<void> {
  await closeQueues();
  vi.unstubAllEnvs();
  resetEnvCache();
}

/** Quantos jobs há na fila `mail` (e-mails e pushes), em qualquer estado. */
async function mailQueueTotal(): Promise<number> {
  const counts = await getQueue(QueueName.Mail).getJobCounts();
  return Object.values(counts).reduce((sum, value) => sum + value, 0);
}

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; elapsed: number }> {
  const start = performance.now();
  const value = await work();
  return { value, elapsed: performance.now() - start };
}

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      data.append(key, item);
    }
  }
  return data;
}

/** Equipe da agência no cliente: o gestor e a criadora do cenário, mais duas criadoras. */
async function teamOfFour() {
  const s = await approvalScenario();
  for (const name of ['Criadora Dois', 'Criadora Três']) {
    await createUser({ name, role: RoleName.Criador, clients: [s.client] });
  }
  return s;
}

describe('Redis fora do ar: e-mails e avisos depois do commit (B-14)', () => {
  beforeEach(async () => {
    setMailDispatcher(null);
    await resetDb();
    await resetRedis();
  });

  afterEach(async () => {
    await redisBack();
    resetFakeRequest();
  });

  it('"Enviar para aprovação" pela página do post: responde em até ~2,5 s, abre o pedido e diz que o e-mail não saiu (nada de "a caminho")', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const before = await mailQueueTotal();
    await redisDown();

    const { value, elapsed } = await timed(() =>
      submitFromPostPageAction(
        form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: PostStatus.Draft }),
        T0,
      ),
    );
    expect(elapsed).toBeLessThan(MAX_RESPONSE_MS);
    expect(value).toMatchObject({ ok: true, message: APPROVAL_MESSAGES.emailNotSent(1, false) });
    expect(value.ok && value.message).not.toContain('a caminho');
    // O pedido e o link valem: a tela os mostra para copiar.
    expect(value.ok ? value.data?.links : []).toHaveLength(1);
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);

    await redisBack();
    expect(await mailQueueTotal()).toBe(before);
  });

  it('"Enviar para aprovação" pelo composer: vai à página do post com o aviso de e-mail que não saiu', async () => {
    const s = await approvalScenario({ approvers: 3 });
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    // O formulário que o composer aberto manda (campos da tela, versão e token).
    const screen = await getEditPostPage(s.ctx.gestor, post.ulid);
    await redisDown();

    const { value, elapsed } = await timed(() =>
      submitFromComposerAction(
        form({
          clientUlid: screen.client.ulid,
          postUlid: post.ulid,
          expectedVersion: String(screen.post?.version),
          expectedLockVersion: String(screen.post?.lockVersion),
          expectedStatus: PostStatus.Draft,
          type: screen.initial.type,
          caption: screen.initial.caption,
          firstComment: screen.initial.firstComment,
          socialAccount: screen.initial.socialAccount,
          campaign: screen.initial.campaign,
          scheduledAt: screen.initial.scheduledAt,
          media: screen.initial.media.map((item) => item.ulid),
        }),
        T0,
      ),
    );
    expect(elapsed).toBeLessThan(MAX_RESPONSE_MS);
    expect(value).toMatchObject({ ok: true });
    expect(value.ok ? value.redirectTo : '').toContain('aviso=enviado-sem-email');
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);
  });

  it('decisão pela fila com equipe de quatro: responde em até ~2,5 s (não 2 s por pessoa) e diz que a equipe não foi avisada por e-mail', async () => {
    const s = await teamOfFour();
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
    await signIn(s.approver?.id ?? 0);
    const before = await mailQueueTotal();
    await redisDown();

    const { value, elapsed } = await timed(() =>
      decideFromQueueAction(
        form({ postUlid: post.ulid, decision: ApprovalStatus.Approved, expectedVersion: '1' }),
        T0,
      ),
    );
    expect(elapsed).toBeLessThan(MAX_RESPONSE_MS);
    expect(value).toEqual({
      ok: true,
      message: APPROVAL_MESSAGES.decisionRecordedTeamNotNotified,
    });
    expect((await reloadPost(post)).status).toBe(PostStatus.Approved);

    await redisBack();
    expect(await mailQueueTotal()).toBe(before);
  });

  it('"Aprovar todos" com três posts e equipe de quatro: um envio só no fim, em até ~2,5 s, com o aviso na mensagem', async () => {
    const s = await teamOfFour();
    const items: string[] = [];
    for (let i = 0; i < 3; i++) {
      const post = await readyPost(s.client.id, s.account.id, { caption: `Post ${i + 1} #cafe` });
      await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
      items.push(`${post.ulid}:1`);
    }
    await signIn(s.approver?.id ?? 0);
    const before = await mailQueueTotal();
    await redisDown();

    const { value, elapsed } = await timed(() => approveAllAction(form({ item: items }), T0));
    expect(elapsed).toBeLessThan(MAX_RESPONSE_MS);
    expect(value).toEqual({
      ok: true,
      message: `${APPROVAL_MESSAGES.approvedMany(3)} ${APPROVAL_MESSAGES.approvedManyTeamNotNotified}`,
    });

    await redisBack();
    expect(await mailQueueTotal()).toBe(before);
  });

  it('decisão pelo link mágico: a resposta ao cliente não diz que a equipe já foi avisada', async () => {
    const s = await teamOfFour();
    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
    await redisDown();

    const { value, elapsed } = await timed(() =>
      decideByMagicLink(
        tokenOf(sent.links[0]?.url ?? ''),
        { postUlid: post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'Trocar a foto' },
        T0,
      ),
    );
    expect(elapsed).toBeLessThan(MAX_RESPONSE_MS);
    expect(value.message).toBe(
      APPROVAL_MESSAGES.decidedByLinkTeamNotNotified(ApprovalStatus.ChangesRequested),
    );
    expect(value.message).not.toContain('recebeu');
  });

  it('"Reemitir": o link novo vale e aparece, e o retorno diz que o e-mail não saiu', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
    const [link] = await linksOf(post);
    await signIn(s.gestor.id);
    await redisDown();

    const { value, elapsed } = await timed(() => reissueLinkAction(link?.ulid ?? ''));
    expect(elapsed).toBeLessThan(MAX_RESPONSE_MS);
    expect(value).toMatchObject({ ok: true, message: APPROVAL_MESSAGES.linkReissuedEmailFailed });
    expect(value.ok ? value.data?.links : []).toHaveLength(1);
  });

  it('com o Redis no ar, o envio conta os e-mails que entraram e a mensagem continua "a caminho"', async () => {
    const s = await approvalScenario({ approvers: 2 });
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const before = await mailQueueTotal();
    const result = await submitFromPostPageAction(
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: PostStatus.Draft }),
      T0,
    );
    expect(result).toMatchObject({ ok: true, message: APPROVAL_MESSAGES.sentToClient(2) });
    expect(await mailQueueTotal()).toBe(before + 2);
  });
});

describe('MailOutbox.flush devolve o que entrou e o que não entrou', () => {
  afterEach(() => {
    setMailDispatcher(null);
  });

  it('despacho que falha: o e-mail conta como não enviado, e o seguinte ainda é tentado', async () => {
    const delivered: string[] = [];
    setMailDispatcher(async (job) => {
      if (job.to.includes('a@agencia.test')) {
        throw new Error('SMTP fora');
      }
      delivered.push(...job.to);
    });
    const outbox = new MailOutbox();
    const data = { name: 'Ana', resetUrl: 'http://localhost:3000/redefinir', expiresInMinutes: 60 };
    outbox.add('password-reset', 'a@agencia.test', data);
    outbox.add('password-reset', 'b@agencia.test', data);
    expect(await outbox.flush()).toEqual({
      mails: { queued: 1, failed: 1 },
      pushes: { queued: 0, failed: 0 },
    });
    expect(delivered).toEqual(['b@agencia.test']);
    expect(outbox.size).toBe(0);
  });

  it('"absorb" traz os pendentes de outra caixa (e a esvazia)', () => {
    const data = { name: 'Ana', resetUrl: 'http://localhost:3000/redefinir', expiresInMinutes: 60 };
    const post = new MailOutbox();
    post.add('password-reset', 'a@agencia.test', data);
    const all = new MailOutbox();
    all.absorb(post);
    expect(all.recipients()).toEqual(['a@agencia.test']);
    expect(post.size).toBe(0);
  });
});
