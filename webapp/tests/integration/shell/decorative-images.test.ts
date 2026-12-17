import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import MagicLinkPage from '@/app/aprovar/[token]/page';
import MagicLinkBatchPage from '@/app/aprovar/lote/[token]/page';
import AgencyApprovalsPage from '@/app/painel/aprovacoes/page';
import CalendarPage from '@/app/painel/calendario/page';
import EditPostPage from '@/app/painel/posts/[ulid]/editar/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { issueBatchLink, issuePostLink } from '@/server/modules/approvals/links';
import { PostType } from '@/shared/enums';
import { approvalScenario } from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createApproval,
  createMediaAsset,
  createPost,
  daysFromNow,
} from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * Imagens decorativas (TELAS-430): as miniaturas que ficam ao lado de um texto que já diz o que
 * é (a legenda, o tipo, a data) saem com `alt=""`, como no Laravel — um `alt` com o nome do
 * arquivo faria o leitor de tela repetir o que a linha já diz. Na Grade do calendário, o
 * quadrado é um link só com a imagem: o nome acessível vem do `aria-label` do link.
 */

type Element = Parameters<typeof renderToStaticMarkup>[0];

function markup(element: unknown): string {
  return renderToStaticMarkup(element as Element).replaceAll('<!-- -->', '');
}

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

/** As tags `<img>` do HTML cujo `src` contém o trecho (a miniatura procurada). */
function imagesWith(html: string, src: string): string[] {
  return (html.match(/<img\b[^>]*>/g) ?? []).filter((tag) => tag.includes(src));
}

function expectDecorative(html: string, src: string, where: string): void {
  const images = imagesWith(html, src);
  expect(images.length, `${where}: miniatura na tela`).toBeGreaterThan(0);
  for (const tag of images) {
    expect(tag, where).toMatch(/\balt=""/);
  }
}

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('imagens decorativas', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('miniaturas decorativas com alt vazio: fila, calendário, composer, preview e link mágico (TELAS-430)', async () => {
    const s = await approvalScenario();
    const thumbOf = async (name: string) =>
      createMediaAsset({
        clientId: s.client.id,
        filename: `${name}.jpg`,
        localThumbPath: `clients/${s.client.id}/derivados/${name}-thumb.webp`,
      });

    // Calendário: um rascunho na Lista e um publicado na Grade.
    const draftMedia = await thumbOf('rascunho');
    const draft = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      type: PostType.FeedImage,
      caption: 'Rascunho com foto',
      scheduledAt: new Date('2026-04-01T13:30:00Z'),
    });
    await attachMediaToPost(draft, draftMedia);
    const publishedMedia = await thumbOf('publicado');
    const published = await createPost({
      clientId: s.client.id,
      state: 'published',
      caption: 'Publicado com foto',
      publishedAt: new Date('2026-03-20T15:00:00Z'),
    });
    await attachMediaToPost(published, publishedMedia);

    // Fila e link mágico: um post com duas mídias (a tira do link) aguardando o cliente.
    const first = await thumbOf('primeira');
    const second = await thumbOf('segunda');
    const awaiting = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'awaitingClient',
      type: PostType.Carousel,
      caption: 'Carrossel para aprovar',
      scheduledAt: daysFromNow(10),
    });
    await attachMediaToPost(awaiting, first);
    await attachMediaToPost(awaiting, second);
    await createApproval({ post: awaiting });

    await signIn(s.gestor.id);
    const list = markup(
      await CalendarPage({
        searchParams: Promise.resolve({ view: 'lista', anchor: '2026-04-01' }),
      }),
    );
    expectDecorative(list, `/api/midia/${draftMedia.ulid}/miniatura`, 'Lista do calendário');

    const grid = markup(
      await CalendarPage({
        searchParams: Promise.resolve({ view: 'grade', anchor: '2026-03-25' }),
      }),
    );
    expectDecorative(grid, `/api/midia/${publishedMedia.ulid}/miniatura`, 'Grade do calendário');
    // O quadrado da Grade é um link só com a imagem: o nome vem do aria-label.
    expect(grid).toContain('aria-label="Publicado em 20/03/2026: Publicado com foto"');

    const queue = markup(await AgencyApprovalsPage({ searchParams: Promise.resolve({}) }));
    expectDecorative(queue, `/api/midia/${first.ulid}/miniatura`, 'fila de aprovação');

    // Composer e preview do Instagram (a mesma miniatura nos dois).
    const composer = markup(
      await EditPostPage({
        params: Promise.resolve({ ulid: draft.ulid }),
        searchParams: Promise.resolve({}),
      }),
    );
    const composerImages = imagesWith(composer, `/api/midia/${draftMedia.ulid}/miniatura`);
    expect(composerImages.length, 'composer e preview').toBeGreaterThanOrEqual(2);
    expectDecorative(composer, `/api/midia/${draftMedia.ulid}/miniatura`, 'composer e preview');

    // Link mágico (tira de miniaturas) e lote (capa ao lado da legenda), sem login.
    resetFakeRequest();
    const single = await issuePostLink(getDb(), {
      post: awaiting,
      recipient: null,
      createdBy: s.gestor.id,
      deadlineHours: 48,
      now: new Date(),
    });
    const link = markup(await MagicLinkPage({ params: Promise.resolve({ token: single.token }) }));
    expect(link).toContain('Carrossel para aprovar');
    expectDecorative(link, '/aprovar/midia/', 'tira do link mágico');

    const batch = await issueBatchLink(getDb(), {
      clientId: s.client.id,
      recipient: null,
      createdBy: s.gestor.id,
      deadlineHours: 48,
      now: new Date(),
    });
    const lote = markup(
      await MagicLinkBatchPage({ params: Promise.resolve({ token: batch.token }) }),
    );
    expect(lote).toContain('Carrossel para aprovar');
    expectDecorative(lote, '/aprovar/midia/', 'lote');
  });
});
