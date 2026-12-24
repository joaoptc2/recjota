import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as oauthCallback } from '@/app/api/oauth/instagram/callback/route';
import { GET as webhookGet, POST as webhookPost } from '@/app/api/webhooks/instagram/route';
import EditClientPage from '@/app/painel/clientes/[ulid]/editar/page';
import ClientPage from '@/app/painel/clientes/[ulid]/page';
import { GET as connectStart } from '@/app/painel/integracoes/instagram/conectar/[ulid]/route';
import IntegrationsPage from '@/app/painel/integracoes/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { resetEnvCache } from '@/server/lib/env';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { getCloudOverview } from '@/server/modules/cloud/queries';
import { computeApprovalReadiness } from '@/server/modules/posts/approval-readiness';
import { getNewPostPage } from '@/server/modules/posts/queries';
import { RoleName } from '@/shared/enums';
import { COMPOSER_MESSAGES } from '@/shared/rules/posts';
import { approvalScenario, readyPost } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createCloudConnection,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * Telas sem Instagram (Fase 1, o organizador; ARQUITETURA §34): com `INSTAGRAM_ENABLED=false`,
 * Integrações mostra só o Google Drive e o OneDrive, a página do cliente perde "Contas
 * conectadas", as rotas do Instagram (OAuth, conectar, webhook) respondem 404 e o composer e o
 * envio para aprovação não exigem conta. Ligada, tudo como antes.
 */

function setInstagram(enabled: boolean) {
  vi.stubEnv('INSTAGRAM_ENABLED', enabled ? 'true' : 'false');
  resetEnvCache();
}

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

async function html(element: Promise<unknown>): Promise<string> {
  return renderToStaticMarkup((await element) as Parameters<typeof renderToStaticMarkup>[0]);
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

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('rotas do Instagram com a publicação automática desligada', () => {
  it('OAuth, "Conectar Instagram" e webhook (GET e POST) respondem 404 sem tocar em nada; ligada, não', async () => {
    setInstagram(false);
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const callback = await oauthCallback(
      new Request('http://localhost/api/oauth/instagram/callback?code=abc&state=xyz'),
    );
    expect(callback.status).toBe(404);
    expect(await callback.text()).toContain('Conexão com o Instagram desligada');

    const connect = await connectStart(
      new Request(`http://localhost/painel/integracoes/instagram/conectar/${client.ulid}`),
      { params: Promise.resolve({ ulid: client.ulid }) },
    );
    expect(connect.status).toBe(404);
    expect(connect.headers.get('location')).toBeNull();

    const verify = await webhookGet(
      new Request(
        'http://localhost/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=x&hub.challenge=42',
      ),
    );
    expect(verify.status).toBe(404);
    expect(await verify.text()).not.toContain('42');
    const delivery = await webhookPost(
      new Request('http://localhost/api/webhooks/instagram', { method: 'POST', body: '{}' }),
    );
    expect(delivery.status).toBe(404);

    // Ligada, o webhook volta a validar (aqui recusa o token errado, mas não é 404).
    setInstagram(true);
    const on = await webhookGet(
      new Request(
        'http://localhost/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=x&hub.challenge=42',
      ),
    );
    expect(on.status).not.toBe(404);
  });
});

describe('Integrações e página do cliente sem Instagram', () => {
  async function scenario() {
    const padaria = await createClient({ name: 'Padaria Central' });
    const other = await createClient({ name: 'Outra Marca' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: padaria.id }] });
    await createSocialAccount({
      clientId: padaria.id,
      username: 'padaria_central',
      state: 'expiringSoon',
    });
    await createCloudConnection({
      clientId: padaria.id,
      userId: gestor.id,
      accountEmail: 'maria@padaria.test',
    });
    await createCloudConnection({
      clientId: padaria.id,
      userId: gestor.id,
      state: 'expired',
      accountEmail: 'joao@padaria.test',
    });
    await createCloudConnection({ clientId: other.id, accountEmail: 'alheio@outra.test' });
    return { padaria, gestor };
  }

  it('Integrações: só as nuvens dos clientes alcançados, com indicadores e o caminho para o cliente; nada de Instagram, token ou cota', async () => {
    setInstagram(false);
    const { padaria, gestor } = await scenario();
    const overview = await getCloudOverview(await contextFor(gestor));
    expect(overview.stats).toEqual({ total: 2, healthy: 1, needReconnect: 1 });
    expect(overview.connections.map((row) => row.clientName)).toEqual([
      'Padaria Central',
      'Padaria Central',
    ]);
    expect(overview.connections[1]?.lastError).toMatch(/Reconectar/);

    await signIn(gestor.id);
    const page = await html(IntegrationsPage());
    expect(page).toContain('Google Drive e OneDrive conectados aos clientes');
    expect(page).toContain('maria@padaria.test');
    expect(page).toContain(`/painel/clientes/${padaria.ulid}#arquivos-na-nuvem`);
    expect(page).not.toContain('alheio@outra.test');
    for (const technical of ['padaria_central', 'Token vence', 'Últimas 20 chamadas', 'cota']) {
      expect(page).not.toContain(technical);
    }

    // Ligada: a saúde das contas do Instagram, como antes.
    setInstagram(true);
    const automatic = await html(IntegrationsPage());
    expect(automatic).toContain('padaria_central');
    expect(automatic).toContain('Token vence em &lt; 7 dias');
  });

  it('Integrações sem nuvem nenhuma: o estado vazio diz onde conectar', async () => {
    setInstagram(false);
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const page = await html(IntegrationsPage());
    expect(page).toContain('Nenhuma nuvem conectada');
    expect(page).toContain('na página de cada cliente, em &quot;Arquivos na nuvem&quot;');
  });

  it('página do cliente: sem "Contas conectadas" nem aviso de token; "Arquivos na nuvem" na largura toda; ligada, a seção volta', async () => {
    setInstagram(false);
    const { padaria, gestor } = await scenario();
    await signIn(gestor.id);
    const page = () =>
      html(
        ClientPage({
          params: Promise.resolve({ ulid: padaria.ulid }),
          searchParams: Promise.resolve({}),
        }),
      );
    const off = await page();
    expect(off).not.toContain('Contas conectadas');
    expect(off).not.toContain('padaria_central');
    expect(off).not.toContain('Conectar Instagram');
    expect(off).toContain('Arquivos na nuvem');
    expect(off).toContain('lg:col-span-3" aria-labelledby="arquivos-na-nuvem"');

    setInstagram(true);
    const on = await page();
    expect(on).toContain('Contas conectadas');
    expect(on).toContain('padaria_central');
  });

  it('"Publicar ao aprovar" vira "Agendar ao aprovar" (página e edição do cliente): sem fila de publicação, o post aprovado só vai para "Agendado"; ligada, o texto de sempre', async () => {
    const { padaria, gestor } = await scenario();
    await signIn(gestor.id);
    const params = { params: Promise.resolve({ ulid: padaria.ulid }) };
    const pages = () =>
      Promise.all([
        html(ClientPage({ ...params, searchParams: Promise.resolve({}) })),
        html(EditClientPage({ ...params, searchParams: Promise.resolve({}) })),
      ]);

    setInstagram(false);
    const [detailOff, editOff] = await pages();
    expect(detailOff).toContain('Agendar ao aprovar');
    expect(detailOff).not.toContain('Publicar ao aprovar');
    expect(editOff).toContain(
      'Agendar ao aprovar: o post aprovado vai direto para &quot;Agendado&quot;, na data planejada (sem data, na hora da aprovação)',
    );
    expect(editOff).not.toContain('fila de publicação');

    setInstagram(true);
    const [detailOn, editOn] = await pages();
    expect(detailOn).toContain('Publicar ao aprovar');
    expect(editOn).toContain(
      'Publicar ao aprovar: o post aprovado já vai para a fila de publicação',
    );
  });
});

describe('composer e envio para aprovação sem conta do Instagram', () => {
  it('desligada: o composer sabe do modo, a conferência não pede conta e o post sem conta vai para o cliente; ligada, a conta continua obrigatória', async () => {
    useInlineMail();
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, { socialAccountId: null });

    setInstagram(true);
    const blocked = await computeApprovalReadiness(s.ctx.gestor, post);
    expect(blocked.blockers).toContain(COMPOSER_MESSAGES.chooseAccount);
    const composerOn = await getNewPostPage(s.ctx.gestor, { cliente: s.client.ulid });
    expect(composerOn.kind === 'composer' && composerOn.data.instagramEnabled).toBe(true);

    setInstagram(false);
    const composerOff = await getNewPostPage(s.ctx.gestor, { cliente: s.client.ulid });
    expect(composerOff.kind === 'composer' && composerOff.data.instagramEnabled).toBe(false);
    const ready = await computeApprovalReadiness(s.ctx.gestor, post);
    expect(ready.blockers).toEqual([]);
    const result = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    expect(result.outcome).toBe('client');
  });
});
