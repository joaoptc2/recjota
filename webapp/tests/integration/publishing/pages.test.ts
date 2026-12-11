import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicarDeNovo } from '@/app/_actions/publishing';
import PostPage from '@/app/painel/posts/[ulid]/page';
import PortalPostPage from '@/app/portal/posts/[ulid]/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { clients, posts } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { decideFromPortal } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { reschedulePost } from '@/server/modules/posts/actions/reschedule-post';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import { getEditPostPage, getPostDetail } from '@/server/modules/posts/queries';
import { retryFailedPost } from '@/server/modules/publishing/actions/retry-post';
import { ApprovalStatus, PostStatus, RoleName } from '@/shared/enums';
import {
  PUBLISH_UNCONFIRMED_META_KEY,
  PUBLISHING_MESSAGES,
  quotaExhaustedMessage,
  RETRY_MESSAGES,
} from '@/shared/rules/publishing';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createClientSettings,
  createPost,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';
import { publishablePost } from '../../helpers/publishing';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
}));

// A página do post mostra o resultado do motor (seção "Publicação no Instagram"; além do
// Laravel, INSTAGRAM-389) e "Publicar de novo" (POSTS-340, INSTAGRAM-379); o portal mostra só o
// status, nunca erro técnico, tentativa ou fila (INSTAGRAM-173, TELAS-205).

setupTemporaryStorage('rj-publish-pages-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-12-10T12:00:00Z');

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

function markup(element: unknown): string {
  return renderToStaticMarkup(element as Parameters<typeof renderToStaticMarkup>[0]).replaceAll(
    '<!-- -->',
    '',
  );
}

async function agencyPage(ulid: string): Promise<string> {
  return markup(
    await PostPage({ params: Promise.resolve({ ulid }), searchParams: Promise.resolve({}) }),
  );
}

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

async function scenario(columns: Partial<typeof posts.$inferInsert>) {
  const client = await createClient({ name: 'Café Aurora', timezone: 'America/Sao_Paulo' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  const criador = await createUser({ role: RoleName.Criador, clients: [client] });
  const account = await createSocialAccount({ clientId: client.id, username: 'cafe_aurora' });
  const post = await createPost({
    clientId: client.id,
    socialAccountId: account.id,
    createdBy: criador.id,
    approvalStatus: ApprovalStatus.Approved,
    approvedVersion: 1,
    currentVersion: 1,
    scheduledAt: new Date(NOW.getTime() - 3_600_000),
    ...columns,
  });
  return { client, gestor, criador, account, post };
}

describe('página do post: seção "Publicação no Instagram"', () => {
  it('publicado: data no fuso do cliente e "Ver no Instagram" em outra aba; link fora do instagram.com vira "indisponível"', async () => {
    const { gestor, post } = await scenario({
      status: PostStatus.Published,
      publishedAt: NOW,
      externalPermalink: 'https://www.instagram.com/p/CxYz123AbCd/',
      publishAttempts: 2,
    });
    await signIn(gestor.id);
    const html = await agencyPage(post.ulid);
    expect(html).toContain('Publicação no Instagram');
    expect(html).toContain('Publicado em 10/12/2026 09:00.');
    expect(html).toContain(
      '<a href="https://www.instagram.com/p/CxYz123AbCd/" target="_blank" rel="noopener noreferrer"',
    );
    expect(html).toContain('Ver no Instagram');
    expect(html).not.toContain('Tentativa');

    await getDb()
      .update(posts)
      .set({ externalPermalink: 'javascript:alert(1)' })
      .where(eq(posts.id, post.id));
    const unsafe = await agencyPage(post.ulid);
    expect(unsafe).not.toContain('alert(1)');
    expect(unsafe).toContain('Link do Instagram indisponível');
  });

  it('falhou transitório: motivo, próxima tentativa, "Tentativa 2 de 6" e "Publicar de novo" só para quem agenda', async () => {
    const { gestor, criador, post } = await scenario({
      status: PostStatus.Failed,
      publishAttempts: 2,
      lastError:
        'O Instagram não terminou de processar a mídia em 5 minutos. O sistema vai tentar de novo automaticamente.',
      lastErrorIsPermanent: false,
      nextAttemptAt: new Date('2026-12-10T12:06:00Z'),
    });
    await signIn(gestor.id);
    const html = await agencyPage(post.ulid);
    expect(html).toContain('O Instagram não terminou de processar a mídia em 5 minutos.');
    expect(html).toContain(
      'O sistema tenta de novo sozinho em 10/12/2026 09:06. (Tentativa 2 de 6.)',
    );
    expect(html).toContain('Publicar de novo');

    await signIn(criador.id);
    const asCreator = await agencyPage(post.ulid);
    expect(asCreator).toContain('Publicação no Instagram');
    expect(asCreator).not.toContain('Publicar de novo');
    expect(asCreator).toContain(
      'Para publicar de novo, peça a quem pode agendar posts deste cliente.',
    );
  });

  it('falhou de vez: "não vai tentar de novo"; publicando: o aviso de processamento; aprovado sem erro: sem a seção', async () => {
    const failed = await scenario({
      status: PostStatus.Failed,
      publishAttempts: 1,
      lastError:
        'O acesso da conta @cafe_aurora foi revogado ou expirou. Reconecte a conta em Integrações e reagende o post.',
      lastErrorIsPermanent: true,
    });
    await signIn(failed.gestor.id);
    expect(await agencyPage(failed.post.ulid)).toContain(
      'O sistema não vai tentar de novo sozinho. (Tentativa 1 de 6.)',
    );

    const publishing = await scenario({ status: PostStatus.Publishing, lockedAt: NOW });
    await signIn(publishing.gestor.id);
    expect(await agencyPage(publishing.post.ulid)).toContain(
      'O Instagram está processando a mídia deste post.',
    );

    const approved = await scenario({ status: PostStatus.Approved });
    await signIn(approved.gestor.id);
    expect(await agencyPage(approved.post.ulid)).not.toContain('Publicação no Instagram');
  });

  it('falhou porque o Instagram já publicou: sem "Publicar de novo", com o que conferir (INSTAGRAM-346)', async () => {
    const { gestor, criador, post } = await scenario({
      status: PostStatus.Failed,
      publishAttempts: 1,
      lastError: PUBLISHING_MESSAGES.alreadyPublished,
      lastErrorIsPermanent: true,
    });
    await signIn(gestor.id);
    const html = await agencyPage(post.ulid);
    expect(html).toContain(PUBLISHING_MESSAGES.alreadyPublished);
    expect(html).not.toContain('Publicar de novo</');
    expect(html).toContain(RETRY_MESSAGES.alreadyPublished);

    // O criador não reagenda: o próximo passo dele é pedir a quem pode agendar.
    await signIn(criador.id);
    const asCreator = await agencyPage(post.ulid);
    expect(asCreator).toContain(RETRY_MESSAGES.alreadyPublishedAskScheduler);
    expect(asCreator).not.toContain('reagende pelo calendário');
  });

  it('6ª falha no media_publish sem resposta: sem "Publicar de novo" e com o dado do aviso de conferir o perfil (M10)', async () => {
    const { gestor, criador, post } = await scenario({
      status: PostStatus.Failed,
      publishAttempts: 6,
      lastError: 'Falhou 6 vezes seguidas; o sistema parou de tentar.',
      lastErrorIsPermanent: true,
      externalContainerId: '17889455560051444',
      containerCreatedAt: NOW,
      publishMeta: { [PUBLISH_UNCONFIRMED_META_KEY]: true },
    });
    await signIn(gestor.id);
    const detail = await getPostDetail(await contextFor(gestor), post.ulid);
    expect(detail.publication).toMatchObject({
      kind: 'failed',
      canRetry: false,
      alreadyPublished: false,
      unconfirmedPublish: true,
    });
    const html = await agencyPage(post.ulid);
    expect(html).not.toContain('Publicar de novo</');
    // No lugar do botão, o que conferir e o caminho (não o "peça a quem pode agendar").
    expect(html).toContain(RETRY_MESSAGES.unconfirmedPublish);
    expect(html).not.toContain('Para publicar de novo, peça a quem pode agendar');

    // O criador não reagenda: o mesmo aviso termina pedindo a quem pode agendar.
    await signIn(criador.id);
    expect((await getPostDetail(await contextFor(criador), post.ulid)).publication).toMatchObject({
      unconfirmedPublish: true,
      canReschedule: false,
    });
    const asCreator = await agencyPage(post.ulid);
    expect(asCreator).toContain(RETRY_MESSAGES.unconfirmedPublishAskScheduler);
    expect(asCreator).not.toContain('reagende pelo calendário');
  });

  it('reagendado por cota: o aviso com o @ e a data no fuso do cliente; reagendar pelo calendário tira o aviso velho', async () => {
    const handle = '@cafe_aurora_com_um_nome_de_usuario_bem_comprido';
    const message = quotaExhaustedMessage(
      handle,
      50,
      new Date('2026-12-11T09:30:00Z'),
      'America/Sao_Paulo',
    );
    const { gestor, post } = await scenario({
      status: PostStatus.Scheduled,
      scheduledAt: new Date('2026-12-11T09:30:00Z'),
      lastError: message,
      lastErrorIsPermanent: false,
    });
    await signIn(gestor.id);
    const html = await agencyPage(post.ulid);
    expect(html).toContain('Publicação no Instagram');
    expect(html).toContain(
      `A conta ${handle} atingiu o limite de 50 publicações em 24h do Instagram. O post foi reagendado automaticamente para 11/12/2026 06:30.`,
    );
    expect(html).not.toContain('Publicar de novo');

    await reschedulePost(await contextFor(gestor), post.ulid, new Date('2026-12-12T15:00:00Z'));
    const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
    expect(row?.lastError).toBeNull();
    const after = await agencyPage(post.ulid);
    expect(after).not.toContain('reagendado automaticamente');
    expect(after).not.toContain('Publicação no Instagram');
  });

  it('reagendado por cota e depois editado no composer: a aprovação com publicação automática não traz de volta o aviso com a data velha (M09)', async () => {
    const quotaAt = new Date('2026-12-11T09:30:00Z');
    const setup = await publishablePost({
      now: NOW,
      status: 'scheduled',
      clientName: 'Café Aurora',
      post: {
        scheduledAt: quotaAt,
        lastError: quotaExhaustedMessage('@conta', 50, quotaAt, 'America/Sao_Paulo'),
      },
    });
    await getDb()
      .update(clients)
      .set({ timezone: 'America/Sao_Paulo' })
      .where(eq(clients.id, setup.client.id));
    await createClientSettings(setup.client, { autoPublishOnApproval: true });
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [setup.client] });
    const ctx = await contextFor(setup.gestor);
    const screen = await getEditPostPage(ctx, setup.post.ulid);
    if (screen.post === null) throw new Error('composer sem post');
    // A pessoa muda a data no composer: o post volta para o cliente.
    await savePostDraft(
      ctx,
      {
        clientUlid: screen.client.ulid,
        postUlid: screen.post.ulid,
        expectedVersion: String(screen.post.version),
        expectedLockVersion: String(screen.post.lockVersion),
        type: screen.initial.type,
        caption: screen.initial.caption,
        firstComment: screen.initial.firstComment,
        socialAccount: screen.initial.socialAccount,
        campaign: screen.initial.campaign,
        scheduledAt: '2026-12-20T15:00',
        media: screen.initial.media.map((item) => item.ulid),
      },
      { mode: 'save' },
    );
    let [row] = await getDb().select().from(posts).where(eq(posts.id, setup.post.id));
    expect(row).toMatchObject({ status: PostStatus.AwaitingClient, lastError: null });

    await submitPostForApproval(ctx, { postUlid: setup.post.ulid }, NOW);
    await decideFromPortal(
      await contextFor(approver),
      { postUlid: setup.post.ulid, decision: 'approved' },
      NOW,
    );
    [row] = await getDb().select().from(posts).where(eq(posts.id, setup.post.id));
    expect(row).toMatchObject({ status: PostStatus.Scheduled, lastError: null });
    expect(row?.scheduledAt?.toISOString()).toBe('2026-12-20T18:00:00.000Z');
    expect((await getPostDetail(ctx, setup.post.ulid)).publication).toBeNull();
    await signIn(setup.gestor.id);
    expect(await agencyPage(setup.post.ulid)).not.toContain('reagendado automaticamente');
  });

  it('portal: só o status, sem motivo técnico, tentativa, fila nem "Publicar de novo"', async () => {
    const { client, post } = await scenario({
      status: PostStatus.Failed,
      publishAttempts: 3,
      lastError: 'Falhou 6 vezes seguidas; código 190 da Graph API',
      lastErrorIsPermanent: true,
    });
    const viewer = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(viewer.id);
    const html = markup(await PortalPostPage({ params: Promise.resolve({ ulid: post.ulid }) }));
    expect(html).toContain('Falhou');
    for (const technical of [
      'Graph API',
      '190',
      'Tentativa',
      'Publicar de novo',
      'Publicação no Instagram',
      'token',
    ]) {
      expect(html).not.toContain(technical);
    }
  });
});

describe('"Publicar de novo" (retryFailedPost)', () => {
  it('gestor devolve o post à fila: agendado no próximo minuto com tentativas, erro, lock e container zerados', async () => {
    // Falha definitiva sem container (fora do media_publish o tratador nunca o mantém).
    const { gestor, post } = await scenario({
      status: PostStatus.Failed,
      publishAttempts: 6,
      lastError: 'Falhou 6 vezes seguidas',
      lastErrorIsPermanent: true,
      lockedAt: NOW,
    });
    const result = await retryFailedPost(
      await contextFor(gestor),
      { postUlid: post.ulid },
      new Date('2026-12-10T12:30:42Z'),
    );
    expect(result).toEqual({ status: PostStatus.Scheduled, message: RETRY_MESSAGES.queued });
    const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
    expect(row).toMatchObject({
      status: PostStatus.Scheduled,
      publishAttempts: 0,
      lastError: null,
      lastErrorIsPermanent: false,
      lockedAt: null,
      externalContainerId: null,
      currentVersion: 2,
      approvedVersion: 2,
    });
    expect(row?.scheduledAt?.toISOString()).toBe('2026-12-10T12:30:00.000Z');
  });

  it('aprovação de outra versão volta para rascunho; post que não falhou → 409; criador → 403; outro cliente → 403; cliente arquivado → 404', async () => {
    const stale = await scenario({
      status: PostStatus.Failed,
      currentVersion: 3,
      approvedVersion: 2,
      lastErrorIsPermanent: true,
      lastError: 'x',
    });
    const back = await retryFailedPost(
      await contextFor(stale.gestor),
      { postUlid: stale.post.ulid },
      NOW,
    );
    expect(back).toEqual({ status: PostStatus.Draft, message: RETRY_MESSAGES.backToDraft });

    const published = await scenario({ status: PostStatus.Published, publishedAt: NOW });
    await expect(
      retryFailedPost(await contextFor(published.gestor), { postUlid: published.post.ulid }, NOW),
    ).rejects.toMatchObject({ status: 409, message: RETRY_MESSAGES.notFailed });

    const failed = await scenario({ status: PostStatus.Failed, lastError: 'x' });
    await expect(
      retryFailedPost(await contextFor(failed.criador), { postUlid: failed.post.ulid }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const outsider = await createUser({ role: RoleName.Gestor, clients: [published.client] });
    await expect(
      retryFailedPost(await contextFor(outsider), { postUlid: failed.post.ulid }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const owner = await createUser({ role: RoleName.Owner });
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, failed.client.id));
    await expect(
      retryFailedPost(await contextFor(owner), { postUlid: failed.post.ulid }, NOW),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('a Server Action responde a mensagem; ULID malformado → 404 com mensagem, sem 500', async () => {
    const { gestor, post } = await scenario({ status: PostStatus.Failed, lastError: 'x' });
    await signIn(gestor.id);
    const ok = await publicarDeNovo(post.ulid);
    expect(ok).toMatchObject({ ok: true, message: RETRY_MESSAGES.queued });
    const again = await publicarDeNovo(post.ulid);
    expect(again).toMatchObject({ ok: false, message: RETRY_MESSAGES.notFailed });
    const malformed = await publicarDeNovo('nao-e-ulid\u0000');
    expect(malformed).toMatchObject({ ok: false, status: 404 });
    // O caso de uso valida a entrada com o schema: qualquer coisa que não seja ULID é 404.
    for (const input of [undefined, 42, { postUlid: post.ulid }, `${post.ulid}0`, ' '.repeat(26)]) {
      await expect(
        retryFailedPost(await contextFor(gestor), { postUlid: input }, NOW),
      ).rejects.toBeInstanceOf(NotFoundError);
    }
  });
});
