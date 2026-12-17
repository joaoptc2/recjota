import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as mediaRoute } from '@/app/api/midia/[ulid]/[variante]/route';
import MediaPage from '@/app/painel/biblioteca/page';
import ClientPage from '@/app/painel/clientes/[ulid]/page';
import IntegrationsPage from '@/app/painel/integracoes/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { resetEnvCache } from '@/server/lib/env';
import { ForbiddenError } from '@/server/lib/errors';
import { putFlash } from '@/server/lib/flash';
import { disconnectCloudAction } from '@/server/modules/cloud/form-actions';
import { getClientCloudSection, getLibraryCloudPicker } from '@/server/modules/cloud/queries';
import { getNewPostPage } from '@/server/modules/posts/queries';
import { CloudProvider, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { cloudAsset, stubCloudEnv } from '../../helpers/cloud';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createCloudConnection, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

// Telas da nuvem renderizadas no servidor com o usuário do cookie: bloco "Arquivos na nuvem"
// da página do cliente (MIDIA-205 a MIDIA-208, MIDIA-366, MIDIA-367, CLIENTES-142,
// CLIENTES-144), seletor da biblioteca (MIDIA-196 a MIDIA-203) e a Saúde das integrações sem
// a nuvem (MIDIA-373, como no Laravel).

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  stubCloudEnv();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

async function html(element: Promise<unknown>): Promise<string> {
  return renderToStaticMarkup((await element) as Parameters<typeof renderToStaticMarkup>[0]);
}

function clientPage(ulid: string, searchParams: Record<string, string> = {}) {
  return ClientPage({
    params: Promise.resolve({ ulid }),
    searchParams: Promise.resolve(searchParams),
  });
}

async function scenario() {
  const client = await createClient({ name: 'Padaria Central', timezone: 'America/Sao_Paulo' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
  const criador = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
  const google = await createCloudConnection({
    clientId: client.id,
    userId: gestor.id,
    accountEmail: 'maria@padariacentral.com.br',
    consentGivenAt: new Date('2026-11-30T02:00:00Z'),
  });
  const onedrive = await createCloudConnection({
    clientId: client.id,
    userId: gestor.id,
    state: 'onedrive',
    status: 'expired',
    accountEmail: 'joao@agencia.onmicrosoft.com',
    lastError:
      'O OneDrive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.',
  });
  await cloudAsset(google, 'arquivo-1');
  await cloudAsset(google, 'arquivo-2');
  await cloudAsset(google, 'apagado', { deletedAt: new Date() });
  return { client, gestor, criador, google, onedrive };
}

describe('página do cliente: Arquivos na nuvem', () => {
  it('gestor: conectar os dois provedores, uma linha por conta com arquivos, data do consentimento no fuso do cliente, Desconectar e Reconectar (MIDIA-205 a MIDIA-207, MIDIA-366, CLIENTES-142, CLIENTES-144)', async () => {
    const { client, gestor, google, onedrive } = await scenario();
    const section = await getClientCloudSection(await contextFor(gestor), client.ulid);
    expect(section.connectLinks).toEqual([
      {
        provider: CloudProvider.GoogleDrive,
        label: 'Google Drive',
        href: `/painel/integracoes/nuvem/google/conectar/${client.ulid}`,
      },
      {
        provider: CloudProvider.OneDrive,
        label: 'OneDrive',
        href: `/painel/integracoes/nuvem/microsoft/conectar/${client.ulid}`,
      },
    ]);
    expect(section.connections).toMatchObject([
      {
        ulid: google.ulid,
        label: 'maria@padariacentral.com.br',
        assetCount: 2,
        authorizedOn: '29/11/2026',
        healthy: true,
        canDisconnect: true,
        reconnectHref: null,
      },
      {
        ulid: onedrive.ulid,
        label: 'joao@agencia.onmicrosoft.com',
        assetCount: 0,
        healthy: false,
        canDisconnect: false,
        reconnectHref: `/painel/integracoes/nuvem/microsoft/conectar/${client.ulid}`,
      },
    ]);

    await signIn(gestor.id);
    const page = await html(clientPage(client.ulid));
    for (const text of [
      'Arquivos na nuvem',
      'Conectar Google Drive',
      'Conectar OneDrive',
      'Google Drive · maria@padariacentral.com.br',
      '2 arquivo(s) importado(s) · autorizado em 29/11/2026',
      'OneDrive · joao@agencia.onmicrosoft.com',
      'O OneDrive não reconhece mais o acesso desta conexão.',
      'Reconectar',
      'Desconectar',
    ]) {
      expect(page).toContain(text);
    }
    // Nenhum token na tela.
    expect(page).not.toMatch(/ya29\.|EwB\.|1\/\/refresh|M\.C5\./);
  });

  it('criador vê as conexões, mas sem Conectar, Reconectar nem Desconectar; sem conexão, o vazio diz para pedir ao gestor (MIDIA-208)', async () => {
    const { client, criador } = await scenario();
    await signIn(criador.id);
    const page = await html(clientPage(client.ulid));
    expect(page).toContain('Google Drive · maria@padariacentral.com.br');
    expect(page).not.toContain('Conectar Google Drive');
    expect(page).not.toContain('>Reconectar<');
    expect(page).not.toContain('Desconectar');
    const { client: empty, criador: other } = await (async () => {
      const c = await createClient({ name: 'Sem Nuvem' });
      return { client: c, criador: await createUser({ role: RoleName.Criador, clients: [c] }) };
    })();
    await signIn(other.id);
    const emptyPage = await html(clientPage(empty.ulid));
    expect(emptyPage).toContain('Nenhuma nuvem conectada');
    expect(emptyPage).toContain(
      'Peça a um gestor de contas para conectar o Google Drive ou o OneDrive deste cliente.',
    );
  });

  it('o retorno da conexão aparece no alerta do topo uma vez só (MIDIA-367)', async () => {
    const { client, gestor } = await scenario();
    await signIn(gestor.id);
    const id = (await putFlash(gestor.id, {
      tone: 'success',
      message:
        'Google Drive conectado ao cliente Padaria Central (maria@padariacentral.com.br). Agora os arquivos dessa conta podem entrar na biblioteca.',
    })) as string;
    const first = await html(clientPage(client.ulid, { retorno: id }));
    expect(first.match(/Google Drive conectado ao cliente Padaria Central/g)).toHaveLength(1);
    const again = await html(clientPage(client.ulid, { retorno: id }));
    expect(again).not.toContain('Google Drive conectado ao cliente');
    // Retornos genéricos pelo ?aviso=/?erro= também existem (quando o Redis não guarda o aviso).
    expect(await html(clientPage(client.ulid, { aviso: 'nuvem-conectada' }))).toContain(
      'Nuvem conectada. Agora os arquivos dessa conta podem entrar na biblioteca.',
    );
    expect(await html(clientPage(client.ulid, { erro: 'nuvem-falhou' }))).toContain(
      'A conexão com a nuvem não foi concluída.',
    );
  });

  it('Desconectar pela Server Action: criador recebe 403 com a mensagem, gestor desconecta (MIDIA-074, MIDIA-164)', async () => {
    const { gestor, criador, google } = await scenario();
    await signIn(criador.id);
    const denied = await disconnectCloudAction(google.ulid);
    expect(denied).toMatchObject({ ok: false, status: 403 });
    await signIn(gestor.id);
    expect(await disconnectCloudAction(google.ulid)).toEqual({
      ok: true,
      message:
        'Google Drive desconectado. 2 arquivo(s) importado(s) continuam na biblioteca, mas só publicam depois de reconectar. Posts agendados com esses arquivos que vencerem antes disso falham; depois de reconectar, use "Publicar de novo" em cada um.',
    });
    expect(await disconnectCloudAction('nao-e-ulid')).toMatchObject({ ok: false, status: 404 });
  });
});

describe('biblioteca: seletor da nuvem', () => {
  it('gestor: "Escolher do" para o provedor com conexão e "Conectar" para o que não tem; criador só escolhe; aprovador do cliente não tem seletor (MIDIA-196, MIDIA-197, MIDIA-199)', async () => {
    const client = await createClient({ name: 'Padaria Central' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const google = await createCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      accountEmail: 'maria@padariacentral.com.br',
    });
    const second = await createCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      accountEmail: 'aaa@padariacentral.com.br',
      status: 'expired',
    });
    const data = await getLibraryCloudPicker(await contextFor(gestor), client.ulid, null);
    expect(data?.providers).toEqual([
      {
        provider: CloudProvider.GoogleDrive,
        label: 'Google Drive',
        connections: [
          {
            ulid: second.ulid,
            label: 'aaa@padariacentral.com.br',
            needsReconnection: true,
            lastError: second.lastError,
          },
          {
            ulid: google.ulid,
            label: 'maria@padariacentral.com.br',
            needsReconnection: false,
            lastError: null,
          },
        ],
        connectHref: `/painel/integracoes/nuvem/google/conectar/${client.ulid}`,
      },
      {
        provider: CloudProvider.OneDrive,
        label: 'OneDrive',
        connections: [],
        connectHref: `/painel/integracoes/nuvem/microsoft/conectar/${client.ulid}`,
      },
    ]);

    await signIn(gestor.id);
    const page = await html(MediaPage({ searchParams: Promise.resolve({}) }));
    expect(page).toContain('data-testid="seletor-nuvem"');
    expect(page).toContain('Escolher do Google Drive');
    expect(page).toContain('Conectar OneDrive');

    const asCriador = await getLibraryCloudPicker(await contextFor(criador), client.ulid, null);
    expect(asCriador?.providers.map((p) => p.connectHref)).toEqual([null, null]);
    await signIn(criador.id);
    const criadorPage = await html(MediaPage({ searchParams: Promise.resolve({}) }));
    expect(criadorPage).toContain('Escolher do Google Drive');
    expect(criadorPage).not.toContain('Conectar OneDrive');

    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    expect(await getLibraryCloudPicker(await contextFor(approver), client.ulid, null)).toBeNull();
    const outsider = await createUser({ role: RoleName.Gestor });
    await expect(
      getLibraryCloudPicker(await contextFor(outsider), client.ulid, null),
    ).resolves.toBeNull();
  });
});

describe('composer: seletor da nuvem dentro da biblioteca', () => {
  it('o composer leva o seletor do cliente para quem envia arquivos; quem não envia não recebe (MIDIA-034, MIDIA-355)', async () => {
    const client = await createClient({ name: 'Padaria Central' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const google = await createCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      accountEmail: 'maria@padariacentral.com.br',
    });
    const page = await getNewPostPage(await contextFor(gestor), { cliente: client.ulid });
    expect(page.kind).toBe('composer');
    const data = page.kind === 'composer' ? page.data : null;
    expect(data?.cloud?.clientUlid).toBe(client.ulid);
    expect(data?.cloud?.folderUlid).toBeNull();
    expect(data?.cloud?.providers[0]?.connections.map((c) => c.ulid)).toEqual([google.ulid]);
    // O "Conectar" do composer leva ao OAuth, que volta à página do cliente (como no Laravel).
    expect(data?.cloud?.providers[1]?.connectHref).toBe(
      `/painel/integracoes/nuvem/microsoft/conectar/${client.ulid}`,
    );
  });
});

describe('Saúde das integrações', () => {
  it('lista só as contas do Instagram: a nuvem fica na página do cliente, como no Laravel (MIDIA-373)', async () => {
    const { client } = await scenario();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const page = await html(IntegrationsPage());
    expect(page).toContain('Integrações');
    expect(page).not.toContain('maria@padariacentral.com.br');
    expect(page).not.toContain('joao@agencia.onmicrosoft.com');
    expect(client.id).toBeGreaterThan(0);
  });
});

describe('entrega da mídia da nuvem', () => {
  it('o original de uma mídia da nuvem nunca é servido: fica no provedor (404, MIDIA-246)', async () => {
    const { gestor, google } = await scenario();
    const asset = await cloudAsset(google, 'arquivo-original');
    await signIn(gestor.id);
    const response = await mediaRoute(
      new Request(`http://localhost:3000/api/midia/${asset.ulid}/original`),
      { params: Promise.resolve({ ulid: asset.ulid, variante: 'original' }) },
    );
    expect(response.status).toBe(404);
  });
});

describe('tenancy das consultas', () => {
  it('bloco do cliente alheio é 403 pela policy do cliente', async () => {
    const { client } = await scenario();
    const outsider = await createUser({ role: RoleName.Gestor });
    await expect(
      getClientCloudSection(await contextFor(outsider), client.ulid),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
