import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import EditPostPage from '@/app/painel/posts/[ulid]/editar/page';
import PostPage from '@/app/painel/posts/[ulid]/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { clients, mediaFolders, postVersions } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { createPostComment } from '@/server/modules/approvals/actions/comment';
import { getPostApprovalPanel } from '@/server/modules/approvals/queries';
import {
  createMediaFolder,
  deleteMediaFolder,
  renameMediaFolder,
} from '@/server/modules/media/actions/folders';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import { getEditPostPage, getPostDetail } from '@/server/modules/posts/queries';
import { RoleName } from '@/shared/enums';
import { commentsOf, mediaUlidsOf, readyPost } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createSocialAccount, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * Cliente arquivado nos posts, nos comentários e nas pastas da biblioteca
 * (B-03): como evento, tarefa, campanha, briefing, decisão e envio, nada
 * muda nele. Só owner/admin o alcançam (o contexto tira o arquivado de quem
 * é vinculado), e hoje ele só nasce da importação. A página do post abre
 * para leitura, sem "Editar post" nem o formulário de comentário; a edição,
 * o salvamento, o comentário e renomear/excluir pasta respondem 404 sem
 * gravar.
 */

const ARCHIVED_EDIT =
  'O cliente deste post foi arquivado, e o post não pode mais ser editado nem comentado. Volte para a lista de clientes.';

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

type Element = Parameters<typeof renderToStaticMarkup>[0];

function markup(element: unknown): string {
  return renderToStaticMarkup(element as Element).replaceAll('<!-- -->', '');
}

async function httpError(promise: Promise<unknown>): Promise<number | null> {
  try {
    await promise;
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_HTTP_ERROR_FALLBACK;')) {
      return Number(digest.split(';')[1]);
    }
    throw error;
  }
  return null;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Esperava uma recusa, mas a chamada terminou sem erro.');
    },
    (error: unknown) => error,
  );
}

async function archivedScenario() {
  const client = await createClient({ name: 'Arquivada', timezone: 'America/Sao_Paulo' });
  const owner = await createUser({ role: RoleName.Owner });
  const account = await createSocialAccount({ clientId: client.id, username: 'arquivada' });
  const post = await readyPost(client.id, account.id, { caption: 'Antes do arquivamento' });
  const ctx = await contextFor(owner);
  const stories = await createMediaFolder(ctx, {
    clientUlid: client.ulid,
    parentUlid: null,
    name: 'Stories',
  });
  const reels = await createMediaFolder(ctx, {
    clientUlid: client.ulid,
    parentUlid: null,
    name: 'Reels',
  });
  await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, client.id));
  return { client, owner, account, post, ctx, stories: stories.folder, reels: reels.folder };
}

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('cliente arquivado: post, comentário e pastas (B-03)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('página do post só para leitura (sem editar, comentar nem enviar); a edição responde 404', async () => {
    const s = await archivedScenario();

    const detail = await getPostDetail(s.ctx, s.post.ulid);
    expect(detail.permissions).toEqual({
      canEdit: false,
      canComment: false,
      canCommentInternally: false,
    });
    const panel = await getPostApprovalPanel(s.ctx, s.post.ulid);
    expect(panel.sendLabel).toBeNull();
    expect(panel.sendNote).toBe(
      'O cliente deste post foi arquivado, e os posts dele não vão mais para aprovação.',
    );

    const refused = await rejection(getEditPostPage(s.ctx, s.post.ulid));
    expect(refused).toBeInstanceOf(NotFoundError);
    expect((refused as Error).message).toBe(ARCHIVED_EDIT);

    await signIn(s.owner.id);
    const render = async (ulid: string) =>
      markup(
        await PostPage({ params: Promise.resolve({ ulid }), searchParams: Promise.resolve({}) }),
      );
    // Controle: o mesmo post num cliente ativo mostra "Editar post" e o campo do comentário.
    const active = await createClient({ name: 'Ativa' });
    const activeAccount = await createSocialAccount({ clientId: active.id, username: 'ativa' });
    const activePost = await readyPost(active.id, activeAccount.id, { caption: 'Cliente ativo' });
    const activeHtml = await render(activePost.ulid);
    expect(activeHtml).toContain('Editar post');
    expect(activeHtml).toContain('name="body"');

    const html = await render(s.post.ulid);
    expect(html).toContain('Antes do arquivamento');
    expect(html).not.toContain('Editar post');
    expect(html).not.toContain('name="body"');
    expect(html).toContain('os posts dele não vão mais para aprovação');
    expect(
      await httpError(
        EditPostPage({
          params: Promise.resolve({ ulid: s.post.ulid }),
          searchParams: Promise.resolve({}),
        }),
      ),
    ).toBe(404);
  });

  it('salvar o post (salvamento automático e "Salvar rascunho") responde 404 com a mensagem do arquivado, sem "escolha outro cliente"', async () => {
    const s = await archivedScenario();
    for (const mode of ['autosave', 'save'] as const) {
      const refused = await rejection(
        savePostDraft(
          s.ctx,
          {
            postUlid: s.post.ulid,
            expectedVersion: '1',
            type: 'feed_image',
            caption: `Depois do arquivamento (${mode})`,
            socialAccount: s.account.ulid,
            media: await mediaUlidsOf(s.post),
          },
          { mode },
        ),
      );
      expect(refused, mode).toBeInstanceOf(NotFoundError);
      expect((refused as Error).message, mode).toBe(ARCHIVED_EDIT);
    }
    const versions = await getDb()
      .select()
      .from(postVersions)
      .where(eq(postVersions.postId, s.post.id));
    expect(versions).toHaveLength(0);
  });

  it('comentar responde 404 sem gravar', async () => {
    const s = await archivedScenario();
    const refused = await rejection(
      createPostComment(s.ctx, { postUlid: s.post.ulid, body: 'Comentário tardio' }),
    );
    expect(refused).toBeInstanceOf(NotFoundError);
    expect((refused as Error).message).toBe(ARCHIVED_EDIT);
    expect(await commentsOf(s.post)).toHaveLength(0);
  });

  it('renomear e excluir pasta respondem 404 (a mesma resposta de "Nova pasta" nesse cliente) sem gravar', async () => {
    const s = await archivedScenario();
    const create = await rejection(
      createMediaFolder(s.ctx, { clientUlid: s.client.ulid, parentUlid: null, name: 'Nova' }),
    );
    expect(create).toBeInstanceOf(NotFoundError);
    const rename = await rejection(renameMediaFolder(s.ctx, s.stories.ulid, { name: 'Novo' }));
    expect(rename).toBeInstanceOf(NotFoundError);
    expect((rename as Error).message).toBe((create as Error).message);
    const remove = await rejection(deleteMediaFolder(s.ctx, s.reels.ulid));
    expect(remove).toBeInstanceOf(NotFoundError);
    expect((remove as Error).message).toBe((create as Error).message);

    const folders = await getDb()
      .select({ ulid: mediaFolders.ulid, name: mediaFolders.name })
      .from(mediaFolders)
      .where(eq(mediaFolders.clientId, s.client.id))
      .orderBy(mediaFolders.id);
    expect(folders).toEqual([
      { ulid: s.stories.ulid, name: 'Stories' },
      { ulid: s.reels.ulid, name: 'Reels' },
    ]);
  });
});
