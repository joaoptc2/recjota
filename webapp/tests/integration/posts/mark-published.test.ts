import { and, asc, eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import PostPage from '@/app/painel/posts/[ulid]/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { activityLog, approvalLinks, clients, MorphType, posts } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { markPostPublished } from '@/server/modules/posts/actions/mark-published';
import { markPublishedAction } from '@/server/modules/posts/form-actions';
import { getPostDetail } from '@/server/modules/posts/queries';
import { PostStatus, RoleName } from '@/shared/enums';
import { MANUAL_PUBLISH_MESSAGES, notMarkableMessage } from '@/shared/rules/manual-publish';
import { MARK_PUBLISHED_FIELDS as F } from '@/shared/schemas/publishing';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createApprovalLink,
  createClient,
  createPost,
  createUser,
  type PostRow,
} from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
}));

/**
 * "Marcar como publicado" (Fase 1, o organizador; ARQUITETURA §34): o caso de uso contra o banco
 * real — autorização por papel, tenancy, situação, `lock_version`, data no fuso do cliente, link,
 * links de aprovação revogados e auditoria — e a página do post nos dois modos da flag.
 */

const NOW = new Date('2026-12-10T12:00:00.000Z');

async function reload(post: Pick<PostRow, 'id'>): Promise<PostRow> {
  const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
  if (row === undefined) throw new Error('post sumiu');
  return row;
}

async function setup(state: 'approved' | 'scheduled' = 'approved') {
  const client = await createClient({ name: 'Café Aurora', timezone: 'America/Sao_Paulo' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  const post = await createPost({ clientId: client.id, state, scheduledAt: NOW });
  return { client, gestor, post };
}

function input(post: PostRow, extra: Record<string, string | undefined> = {}) {
  return { postUlid: post.ulid, expectedLockVersion: String(post.lockVersion), ...extra };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('era esperado um erro');
}

function setInstagram(enabled: boolean) {
  vi.stubEnv('INSTAGRAM_ENABLED', enabled ? 'true' : 'false');
  resetEnvCache();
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

describe('markPostPublished (caso de uso)', () => {
  it('gestor marca um post aprovado: vira "Publicado" agora, sem link, e os links de aprovação que valiam são revogados', async () => {
    const { gestor, post } = await setup('approved');
    const { link: valid } = await createApprovalLink({ post });
    const { link: alreadyRevoked } = await createApprovalLink({
      post,
      revokedAt: new Date('2026-12-01T00:00:00Z'),
    });

    const result = await markPostPublished(await contextFor(gestor), input(post), NOW);

    expect(result.message).toBe('Post marcado como publicado.');
    expect(result.revokedLinks).toBe(1);
    const row = await reload(post);
    expect(row).toMatchObject({
      status: PostStatus.Published,
      externalPermalink: null,
      lockedAt: null,
      nextAttemptAt: null,
      lastError: null,
    });
    expect(row.publishedAt?.toISOString()).toBe(NOW.toISOString());
    expect(row.lockVersion).toBeGreaterThan(post.lockVersion);
    const links = await getDb()
      .select({ id: approvalLinks.id, revokedAt: approvalLinks.revokedAt })
      .from(approvalLinks)
      .where(eq(approvalLinks.postId, post.id));
    const byId = new Map(links.map((link) => [link.id, link.revokedAt?.toISOString() ?? null]));
    expect(byId.get(valid.id)).toBe(NOW.toISOString());
    expect(byId.get(alreadyRevoked.id)).toBe('2026-12-01T00:00:00.000Z');
  });

  it('post agendado com data e hora local no fuso do cliente (São Paulo, UTC−3) e o link do Instagram normalizado', async () => {
    const { gestor, post } = await setup('scheduled');
    await markPostPublished(
      await contextFor(gestor),
      input(post, {
        publishedAt: '2026-12-10T08:30',
        permalink: '  https://WWW.Instagram.com/p/ABC123/  ',
      }),
      NOW,
    );
    const row = await reload(post);
    expect(row.status).toBe(PostStatus.Published);
    expect(row.publishedAt?.toISOString()).toBe('2026-12-10T11:30:00.000Z');
    expect(row.externalPermalink).toBe('https://www.instagram.com/p/ABC123/');
  });

  it('auditoria: a mudança de status (updated) e a linha "Marcado como publicado" com a data, o link e quem marcou', async () => {
    const { gestor, post } = await setup('scheduled');
    await markPostPublished(
      await contextFor(gestor),
      input(post, { permalink: 'https://instagram.com/reel/XYZ/' }),
      NOW,
    );
    const rows = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectType, MorphType.Post), eq(activityLog.subjectId, post.id)))
      .orderBy(asc(activityLog.id));
    expect(rows.map((row) => row.event)).toEqual(['updated', 'marked_published']);
    expect(rows[0]?.properties).toMatchObject({
      attributes: { status: PostStatus.Published },
      old: { status: PostStatus.Scheduled },
    });
    expect(rows[1]).toMatchObject({
      description: 'Marcado como publicado',
      causerId: gestor.id,
      properties: {
        previous_status: PostStatus.Scheduled,
        published_at: NOW.toISOString(),
        external_permalink: 'https://instagram.com/reel/XYZ/',
        revoked_links: 0,
      },
    });
  });

  it('autorização por papel: owner e admin marcam; criador, client_admin e client_viewer recebem 403 e o post não muda', async () => {
    const { client, post } = await setup('approved');
    for (const role of [RoleName.Criador, RoleName.ClientAdmin, RoleName.ClientViewer]) {
      const user = await createUser({ role, clients: [client] });
      const error = await rejection(
        markPostPublished(await contextFor(user), input(await reload(post)), NOW),
      );
      expect(error, role).toBeInstanceOf(ForbiddenError);
      expect((error as ForbiddenError).status).toBe(403);
    }
    expect((await reload(post)).status).toBe(PostStatus.Approved);

    const admin = await createUser({ role: RoleName.Admin });
    await markPostPublished(await contextFor(admin), input(await reload(post)), NOW);
    expect((await reload(post)).status).toBe(PostStatus.Published);

    const other = await createPost({ clientId: client.id, state: 'scheduled', scheduledAt: NOW });
    const owner = await createUser({ role: RoleName.Owner });
    await markPostPublished(await contextFor(owner), input(other), NOW);
    expect((await reload(other)).status).toBe(PostStatus.Published);
  });

  it('tenancy: gestor de outro cliente recebe 403 (não 404) e o post fica como estava; ULID inexistente ou malformado → 404', async () => {
    const { post } = await setup('approved');
    const otherClient = await createClient({ name: 'Outra Marca' });
    const outsider = await createUser({ role: RoleName.Gestor, clients: [otherClient] });
    const ctx = await contextFor(outsider);
    expect(await rejection(markPostPublished(ctx, input(post), NOW))).toBeInstanceOf(
      ForbiddenError,
    );
    expect((await reload(post)).status).toBe(PostStatus.Approved);

    const ghost = { ...post, ulid: '01JZZZZZZZZZZZZZZZZZZZZZZZ' };
    expect(await rejection(markPostPublished(ctx, input(ghost), NOW))).toBeInstanceOf(
      NotFoundError,
    );
    expect(
      await rejection(markPostPublished(ctx, { ...input(post), postUlid: 'nao-e-ulid' }, NOW)),
    ).toBeInstanceOf(NotFoundError);
  });

  it('situação que não deixa (rascunho, aguardando cliente, falhou, já publicado): 409 com o motivo e o que fazer', async () => {
    const { client, gestor } = await setup();
    const ctx = await contextFor(gestor);
    const cases = [
      ['draft', 'Envie o post para aprovação'],
      ['awaitingClient', 'Envie o post para aprovação'],
      ['failed', 'Reagende o post pelo calendário'],
      ['published', 'já está marcado como publicado'],
    ] as const;
    for (const [state, hint] of cases) {
      const post = await createPost({ clientId: client.id, state, scheduledAt: NOW });
      const error = await rejection(markPostPublished(ctx, input(post), NOW));
      expect(error, state).toBeInstanceOf(DomainError);
      expect((error as DomainError).status).toBe(409);
      expect((error as DomainError).code).toBe('post_not_markable');
      expect((error as DomainError).message).toContain(hint);
      expect((await reload(post)).status).toBe(post.status);
    }
    const draft = await createPost({ clientId: client.id, state: 'draft' });
    expect(((await rejection(markPostPublished(ctx, input(draft), NOW))) as Error).message).toBe(
      'Este post está "Rascunho" e só pode ser marcado como publicado quando está "Aprovado" ou "Agendado". Envie o post para aprovação e marque depois que o cliente aprovar.',
    );
  });

  it('lock_version: o post mudou depois que a tela abriu → 409 neutro e nada é gravado; sem o token → erro de validação', async () => {
    const { gestor, post } = await setup('approved');
    const ctx = await contextFor(gestor);
    // Outra gravação qualquer (o trigger soma o lock_version).
    await getDb()
      .update(posts)
      .set({ caption: 'Editado em outra aba' })
      .where(eq(posts.id, post.id));
    const error = await rejection(markPostPublished(ctx, input(post), NOW));
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).status).toBe(409);
    expect((error as DomainError).code).toBe('post_version_conflict');
    expect((error as DomainError).message).toBe(MANUAL_PUBLISH_MESSAGES.conflict);
    expect((await reload(post)).status).toBe(PostStatus.Approved);

    const missing = await rejection(
      markPostPublished(ctx, { postUlid: post.ulid, expectedLockVersion: '' }, NOW),
    );
    expect(missing).toBeInstanceOf(ValidationError);
    expect((missing as ValidationError).fieldErrors[F.expectedLockVersion]).toEqual([
      MANUAL_PUBLISH_MESSAGES.version,
    ]);
  });

  it('data no futuro, data que não existe e link que não é do Instagram: erro no campo, com o que fazer', async () => {
    const { gestor, post } = await setup('approved');
    const ctx = await contextFor(gestor);
    const future = await rejection(
      markPostPublished(ctx, input(post, { publishedAt: '2026-12-10T09:05' }), NOW),
    );
    expect((future as ValidationError).fieldErrors[F.publishedAt]).toEqual([
      MANUAL_PUBLISH_MESSAGES.publishedAtFuture,
    ]);
    // O minuto de agora vale (a tela manda sem os segundos).
    const sameMinute = new Date('2026-12-10T12:00:45.000Z');
    for (const bad of ['2026-02-30T10:00', '10/12/2026 09:00']) {
      const error = await rejection(
        markPostPublished(ctx, input(post, { publishedAt: bad }), sameMinute),
      );
      expect((error as ValidationError).fieldErrors[F.publishedAt], bad).toEqual([
        MANUAL_PUBLISH_MESSAGES.publishedAt,
      ]);
    }
    for (const bad of [
      'http://www.instagram.com/p/ABC/',
      'https://instagram.com.evil.example/p/ABC/',
      'https://www.instagram.com/',
      'javascript:alert(1)',
      'https://facebook.com/p/ABC/',
      'https://user:senha@instagram.com/p/ABC/',
    ]) {
      const error = await rejection(markPostPublished(ctx, input(post, { permalink: bad }), NOW));
      expect(error, bad).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors[F.permalink], bad).toEqual([
        MANUAL_PUBLISH_MESSAGES.permalink,
      ]);
    }
    expect((await reload(post)).status).toBe(PostStatus.Approved);
    await markPostPublished(ctx, input(post, { publishedAt: '2026-12-10T09:00' }), sameMinute);
    expect((await reload(post)).publishedAt?.toISOString()).toBe('2026-12-10T12:00:00.000Z');
  });

  it('cliente arquivado: 404 com o motivo; post travado pelo motor (publicação automática ligada): 409', async () => {
    const { client, gestor, post } = await setup('approved');
    const admin = await createUser({ role: RoleName.Admin });
    const locked = await createPost({
      clientId: client.id,
      state: 'scheduled',
      scheduledAt: NOW,
      lockedAt: new Date(NOW.getTime() - 60_000),
    });
    const lockedError = await rejection(
      markPostPublished(await contextFor(gestor), input(locked), NOW),
    );
    expect((lockedError as DomainError).message).toBe(MANUAL_PUBLISH_MESSAGES.locked);

    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, client.id));
    const archived = await rejection(markPostPublished(await contextFor(admin), input(post), NOW));
    expect(archived).toBeInstanceOf(NotFoundError);
    expect((archived as Error).message).toContain('arquivado');
  });

  it('vale também com a publicação automática desligada (o modo organizador é o caso principal)', async () => {
    setInstagram(false);
    const { gestor, post } = await setup('scheduled');
    await markPostPublished(await contextFor(gestor), input(post), NOW);
    expect((await reload(post)).status).toBe(PostStatus.Published);
  });

  it('corrida: duas pessoas marcam o mesmo post ao mesmo tempo (a mesma tela) — uma vale, a outra recebe 409 dizendo que ele já está publicado, e a auditoria tem uma linha só', async () => {
    const { client, gestor, post } = await setup('approved');
    const admin = await createUser({ role: RoleName.Admin });
    const results = await Promise.allSettled([
      markPostPublished(await contextFor(gestor), input(post), NOW),
      markPostPublished(
        await contextFor(admin),
        input(post, { permalink: 'https://www.instagram.com/p/OUTRO/' }),
        NOW,
      ),
    ]);
    const ok = results.filter((result) => result.status === 'fulfilled');
    const refused = results.filter((result) => result.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const error = (refused[0] as PromiseRejectedResult).reason as DomainError;
    expect(error).toBeInstanceOf(DomainError);
    expect(error.status).toBe(409);
    expect(error.code).toBe('post_not_markable');
    expect(error.message).toBe(notMarkableMessage(PostStatus.Published));
    const rows = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.event, 'marked_published'), eq(activityLog.subjectId, post.id)));
    expect(rows).toHaveLength(1);
    expect((await reload(post)).status).toBe(PostStatus.Published);
    expect(client.id).toBe(post.clientId);
  });

  it('"Publicado em" que veio da tela sem mexer (o "agora" de quando a página abriu) vale como o agora do envio, não a hora em que a página abriu', async () => {
    const { gestor, post } = await setup('approved');
    // A página abriu às 07:00 em São Paulo (10:00 UTC) e o post só foi marcado às 09:00 (12:00 UTC).
    await markPostPublished(
      await contextFor(gestor),
      input(post, { publishedAt: '2026-12-10T07:00', publishedAtShown: '2026-12-10T07:00' }),
      NOW,
    );
    expect((await reload(post)).publishedAt?.toISOString()).toBe(NOW.toISOString());

    // Trocado na tela: vale o que a pessoa escolheu.
    const other = await createPost({
      clientId: post.clientId,
      state: 'approved',
      scheduledAt: NOW,
    });
    await markPostPublished(
      await contextFor(gestor),
      input(other, { publishedAt: '2026-12-10T06:30', publishedAtShown: '2026-12-10T07:00' }),
      NOW,
    );
    expect((await reload(other)).publishedAt?.toISOString()).toBe('2026-12-10T09:30:00.000Z');
  });
});

describe('"Marcar como publicado" pela Server Action e pela página do post', () => {
  async function signIn(userId: number) {
    resetFakeRequest();
    const { token } = await createSession(userId, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
  }

  async function page(ulid: string): Promise<string> {
    return renderToStaticMarkup(
      (await PostPage({
        params: Promise.resolve({ ulid }),
        searchParams: Promise.resolve({}),
      })) as Parameters<typeof renderToStaticMarkup>[0],
    ).replaceAll('<!-- -->', '');
  }

  function form(post: PostRow, values: Record<string, string>) {
    const data = new FormData();
    data.set(F.postUlid, post.ulid);
    data.set(F.expectedLockVersion, String(post.lockVersion));
    for (const [key, value] of Object.entries(values)) {
      data.set(key, value);
    }
    return data;
  }

  it('Server Action: sucesso com a mensagem; recusa com o erro no campo e o que foi digitado de volta', async () => {
    const { gestor, post } = await setup('approved');
    await signIn(gestor.id);
    const bad = await markPublishedAction(
      form(post, { [F.publishedAt]: '2026-12-10T08:00', [F.permalink]: 'https://exemplo.com/x' }),
    );
    expect(bad).toMatchObject({
      ok: false,
      errors: { [F.permalink]: [MANUAL_PUBLISH_MESSAGES.permalink] },
      values: { publishedAt: '2026-12-10T08:00', permalink: 'https://exemplo.com/x' },
    });
    const ok = await markPublishedAction(
      form(post, { [F.publishedAt]: '2026-12-10T08:00', [F.permalink]: '' }),
    );
    expect(ok).toEqual({ ok: true, message: 'Post marcado como publicado.' });
    expect((await reload(post)).status).toBe(PostStatus.Published);
  });

  it('publicação automática desligada: post aprovado mostra só "Marcar como publicado" (sem "Publicação no Instagram"); o criador vê o que fazer', async () => {
    setInstagram(false);
    const { client, gestor, post } = await setup('approved');
    await signIn(gestor.id);
    const html = await page(post.ulid);
    expect(html).toContain('data-testid="post-mark-published"');
    expect(html).toContain('Marcar como publicado');
    expect(html).toContain('Publicado em');
    expect(html).toContain('Link do post no Instagram (opcional)');
    expect(html).toContain('No fuso do cliente (horário de Brasília)');
    expect(html).not.toContain('Publicação no Instagram');
    expect(html).not.toContain('Publicar de novo');

    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const detail = await getPostDetail(await contextFor(criador), post.ulid);
    expect(detail.markPublished).toEqual({
      canMark: false,
      hint: 'Quando o post for ao ar no Instagram, peça a quem pode publicar posts deste cliente para marcá-lo como publicado aqui.',
    });
  });

  it('publicação automática desligada: post que falhou não mostra o erro do Instagram nem as tentativas, e diz como voltar a "Agendado"; o adiamento por cota some', async () => {
    setInstagram(false);
    const { client, gestor } = await setup();
    const failed = await createPost({
      clientId: client.id,
      state: 'failed',
      publishAttempts: 3,
      lastError: 'Token da conta expirado. Reconecte a conta para retomar a publicação.',
    });
    await signIn(gestor.id);
    const html = await page(failed.ulid);
    expect(html).toContain('>Publicação<');
    expect(html).toContain('Reagende-o pelo calendário');
    expect(html).not.toContain('Token da conta expirado');
    expect(html).not.toContain('Tentativa');
    expect(html).not.toContain('Publicar de novo');
    expect(html).not.toContain('data-testid="post-mark-published"');

    const quota = await createPost({
      clientId: client.id,
      state: 'scheduled',
      scheduledAt: NOW,
      lastError: 'A conta @x atingiu o limite de 50 publicações em 24h do Instagram.',
    });
    const detail = await getPostDetail(await contextFor(gestor), quota.ulid);
    expect(detail.publication).toBeNull();
    expect(detail.markPublished).toMatchObject({ canMark: true });
  });

  it('post publicado: "Publicado em <data> · Ver no Instagram" no fuso do cliente; marcado sem link, só a data (sem o aviso de link indisponível)', async () => {
    setInstagram(false);
    const { gestor, post } = await setup('scheduled');
    const ctx = await contextFor(gestor);
    await markPostPublished(
      ctx,
      input(post, {
        publishedAt: '2026-12-10T08:30',
        permalink: 'https://www.instagram.com/p/ABC/',
      }),
      NOW,
    );
    await signIn(gestor.id);
    const html = await page(post.ulid);
    expect(html).toContain('Publicado em 10/12/2026 08:30');
    expect(html).toMatch(
      /Publicado em 10\/12\/2026 08:30<span aria-hidden="true"> · <\/span><a href="https:\/\/www\.instagram\.com\/p\/ABC\/"/,
    );
    expect(html).toContain('Ver no Instagram');
    expect(html).not.toContain('data-testid="post-mark-published"');

    const other = await setup('approved');
    await markPostPublished(await contextFor(other.gestor), input(other.post), NOW);
    const detail = await getPostDetail(await contextFor(other.gestor), other.post.ulid);
    expect(detail.publication).toMatchObject({
      kind: 'published',
      permalink: null,
      linkMissingNote: false,
      automatic: false,
    });
  });

  it('publicação automática ligada: o post aprovado ganha "Marcar como publicado" sem a seção do motor, que continua igual nos outros estados', async () => {
    setInstagram(true);
    const { gestor, post } = await setup('approved');
    await signIn(gestor.id);
    const html = await page(post.ulid);
    expect(html).toContain('data-testid="post-mark-published"');
    expect(html).not.toContain('Publicação no Instagram');
    const detail = await getPostDetail(await contextFor(gestor), post.ulid);
    expect(detail.publication).toBeNull();
    expect(detail.markPublished).toMatchObject({ canMark: true, lockVersion: post.lockVersion });
  });
});
