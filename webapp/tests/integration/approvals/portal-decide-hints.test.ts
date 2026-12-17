import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PortalHomePage from '@/app/portal/(inicio)/page';
import PortalPostPage from '@/app/portal/posts/[ulid]/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getPortalHome } from '@/server/modules/portal/queries';
import { approvalScenario } from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { createApproval, createPost } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/portal',
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * Portal (Fase E, passo E3): o caminho para Aprovações em "Seu painel" só promete decisão quando
 * há o que decidir (pedido pendente da versão atual), e o estado vazio dos comentários do "Post
 * para revisão" só fala em aprovar/reprovar para quem decide aquele post agora.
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

const DECIDE_HINT = 'Para aprovar, pedir ajustes ou reprovar, use Aprovações.';

describe('portal: decidir só o que há para decidir (APROVACAO-285, APROVACAO-331)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('post aguardando sem pedido da versão atual (aprovado e editado depois): a faixa conta como no Laravel, mas o caminho é "Ver em Aprovações", não "Decidir"', async () => {
    const s = await approvalScenario();
    if (s.approver === undefined || s.ctx.approver === null) throw new Error('sem aprovador');
    // Editado depois de aprovado: volta a aguardar o cliente na versão 2, com o pedido da 1.
    const edited = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      currentVersion: 2,
      caption: 'Editado depois de aprovado',
    });
    await createApproval({ post: { ...edited, currentVersion: 1 } });

    const home = await getPortalHome(s.ctx.approver);
    expect(home.awaitingTitle).toBe('1 post aguarda sua aprovação');
    expect(home.canDecide).toBe(false);
    await signIn(s.approver.id);
    let html = markup(await PortalHomePage());
    expect(html).toContain('1 post aguarda sua aprovação');
    expect(html).toContain('Ver em Aprovações');
    expect(html).not.toContain('Decidir em Aprovações');

    // Com um pedido pendente da versão atual (em outro post), há o que decidir: "Decidir".
    const pending = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post: pending });
    expect((await getPortalHome(s.ctx.approver)).canDecide).toBe(true);
    html = markup(await PortalHomePage());
    expect(html).toContain('2 posts aguardam sua aprovação');
    expect(html).toContain('Decidir em Aprovações');

    // O visualizador nunca decide: "Ver", mesmo com o pedido pendente.
    await signIn(s.viewer.id);
    html = markup(await PortalHomePage());
    expect(html).toContain('2 posts aguardam aprovação');
    expect(html).toContain('Ver em Aprovações');
    expect(html).not.toContain('Decidir em Aprovações');
  });

  it('"Post para revisão" sem comentários: o caminho para decidir só para quem decide este post agora; o visualizador e o post sem pedido leem só o convite para comentar', async () => {
    const s = await approvalScenario();
    if (s.approver === undefined) throw new Error('sem aprovador');
    const withRequest = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post: withRequest });
    const published = await createPost({ clientId: s.client.id, state: 'published' });
    const edited = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      currentVersion: 2,
    });
    await createApproval({ post: { ...edited, currentVersion: 1 } });
    const page = async (ulid: string) =>
      markup(await PortalPostPage({ params: Promise.resolve({ ulid }) }));

    await signIn(s.approver.id);
    const decides = await page(withRequest.ulid);
    expect(decides).toContain('Nenhum comentário ainda');
    expect(decides).toContain(`Escreva abaixo para falar com a equipe. ${DECIDE_HINT}`);
    expect(decides).toContain('Decidir em Aprovações');
    for (const ulid of [published.ulid, edited.ulid]) {
      const html = await page(ulid);
      expect(html).toContain('Escreva abaixo para falar com a equipe.');
      expect(html).not.toContain(DECIDE_HINT);
      expect(html).not.toContain('Decidir em Aprovações');
    }

    await signIn(s.viewer.id);
    const viewer = await page(withRequest.ulid);
    expect(viewer).toContain('Escreva abaixo para falar com a equipe.');
    expect(viewer).not.toContain(DECIDE_HINT);
    expect(viewer).not.toContain('Decidir em Aprovações');
  });
});
