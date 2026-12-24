import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as pickerTokenRoute } from '@/app/api/nuvem/[ulid]/token/route';
import { GET as googleCallback } from '@/app/api/oauth/google/callback/route';
import { GET as microsoftCallback } from '@/app/api/oauth/microsoft/callback/route';
import { GET as connectRoute } from '@/app/painel/integracoes/nuvem/[provedor]/conectar/[ulid]/route';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { activityLog, cloudConnections, mediaAssets } from '@/server/db/schema';
import { decryptSecret } from '@/server/lib/crypto';
import { resetEnvCache } from '@/server/lib/env';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { takeFlash } from '@/server/lib/flash';
import { maskSecret } from '@/server/lib/secret-mask';
import { disconnectCloudAccount } from '@/server/modules/cloud/actions/disconnect-account';
import {
  completeCloudConnection,
  startCloudConnection,
} from '@/server/modules/cloud/actions/oauth';
import { disconnectCloudAction } from '@/server/modules/cloud/form-actions';
import { storePendingCloudAuthorization } from '@/server/modules/cloud/oauth-state';
import { CloudProvider, ConnectionStatus, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import {
  cloudAsset,
  GOOGLE_ACCESS,
  GOOGLE_API,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_FILE_ID,
  GOOGLE_REFRESH,
  GOOGLE_RENEWED,
  GOOGLE_TOKEN_URL,
  GRAPH,
  MS_TOKEN_URL,
  stubCloudEnv,
} from '../../helpers/cloud';
import { dumpRedis, resetDb } from '../../helpers/db';
import {
  createClient,
  createCloudConnection,
  createUser,
  type UserRow,
} from '../../helpers/factories';
import { type FetchMock, fixture, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

// tests/Feature/Integrations/CloudOAuthTest.php (MIDIA-057 a MIDIA-080, MIDIA-309 a MIDIA-321)
// contra Postgres e Redis reais, com o fetch interceptado pelas fixtures de
// tests/fixtures/{google,microsoft}.

let http: FetchMock;

beforeEach(async () => {
  await resetDb();
  resetFakeRequest();
  stubCloudEnv();
  http = mockFetch();
});

afterEach(async () => {
  await http.restore();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function session(user: UserRow) {
  const { token, session: row } = await createSession(user.id, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
  return row;
}

async function setup() {
  const client = await createClient({ name: 'Padaria Central' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
  const row = await session(gestor);
  return { client, gestor, sessionId: row.id };
}

async function startState(user: UserRow, clientUlid: string, sessionId: number, slug = 'google') {
  const result = await startCloudConnection(
    await contextFor(user),
    { providerSlug: slug, clientUlid },
    { sessionId },
  );
  if (result.kind !== 'redirect') throw new Error('esperava o redirecionamento');
  const url = new URL(result.url);
  return { url, state: url.searchParams.get('state') ?? '' };
}

function callbackRequest(slug: 'google' | 'microsoft', query: Record<string, string>) {
  return new Request(
    `http://localhost:3000/api/oauth/${slug}/callback?${new URLSearchParams(query)}`,
  );
}

function mockGoogleHappy(tokenFixture = 'google/token.json') {
  http.on('POST', GOOGLE_TOKEN_URL).replyFixture(tokenFixture);
  http.on('GET', `${GOOGLE_API}/oauth2/v3/userinfo`).replyFixture('google/userinfo.json');
}

describe('conectar (início)', () => {
  it('Google: redireciona com drive.file, offline, consent e o state guardado no Redis só em hash (MIDIA-057, MIDIA-059, MIDIA-223, MIDIA-309)', async () => {
    const { client, gestor, sessionId } = await setup();
    const { url, state } = await startState(gestor, client.ulid, sessionId);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('include_granted_scopes')).toBe('true');
    expect(url.searchParams.get('scope')).toBe(
      'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email',
    );
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://recjota.test/api/oauth/google/callback',
    );
    expect(state).toMatch(/^[A-Za-z0-9]{40}$/);
    // O state em si nunca fica no Redis (só o SHA-256 na chave).
    expect(await dumpRedis()).not.toContain(state);
  });

  it('OneDrive: tenant common com offline_access, Files.Read e Sites.Read.All (MIDIA-231, MIDIA-310)', async () => {
    const { client, gestor, sessionId } = await setup();
    const { url } = await startState(gestor, client.ulid, sessionId, 'microsoft');
    expect(url.origin + url.pathname).toBe(
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    );
    expect(url.searchParams.get('scope')).toBe(
      'openid email offline_access User.Read Files.Read Sites.Read.All',
    );
    expect(url.searchParams.get('response_mode')).toBe('query');
    expect(url.searchParams.get('prompt')).toBe('select_account');
  });

  it('provedor desconhecido → 404; sem credenciais volta ao cliente dizendo o que preencher (MIDIA-058, MIDIA-159, MIDIA-311)', async () => {
    const { client, gestor, sessionId } = await setup();
    const ctx = await contextFor(gestor);
    await expect(
      startCloudConnection(
        ctx,
        { providerSlug: 'dropbox', clientUlid: client.ulid },
        { sessionId },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    const notFound = await connectRoute(
      new Request(`http://localhost:3000/painel/integracoes/nuvem/dropbox/conectar/${client.ulid}`),
      { params: Promise.resolve({ provedor: 'dropbox', ulid: client.ulid }) },
    );
    expect(notFound.status).toBe(404);

    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    resetEnvCache();
    const response = await connectRoute(
      new Request(`http://localhost:3000/painel/integracoes/nuvem/google/conectar/${client.ulid}`),
      { params: Promise.resolve({ provedor: 'google', ulid: client.ulid }) },
    );
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '', 'http://localhost:3000');
    expect(location.pathname).toBe(`/painel/clientes/${client.ulid}`);
    const flash = await takeFlash(gestor.id, location.searchParams.get('retorno'));
    expect(flash?.tone).toBe('error');
    expect(flash?.message).toContain('GOOGLE_CLIENT_ID');
  });

  it('criador → 403; usuário do portal vai para o portal; gestor de outro cliente → 403 (MIDIA-183, MIDIA-184, MIDIA-312)', async () => {
    const { client } = await setup();
    const criador = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    await session(criador);
    const forbidden = await connectRoute(
      new Request(`http://localhost:3000/painel/integracoes/nuvem/google/conectar/${client.ulid}`),
      { params: Promise.resolve({ provedor: 'google', ulid: client.ulid }) },
    );
    expect(forbidden.status).toBe(403);

    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [{ id: client.id }] });
    await session(portal);
    const toPortal = await connectRoute(
      new Request(`http://localhost:3000/painel/integracoes/nuvem/google/conectar/${client.ulid}`),
      { params: Promise.resolve({ provedor: 'google', ulid: client.ulid }) },
    );
    expect(toPortal.status).toBe(302);
    expect(toPortal.headers.get('location')).toBe('/portal');

    const other = await createUser({
      role: RoleName.Gestor,
      clients: [{ id: (await createClient()).id }],
    });
    const row = await session(other);
    await expect(
      startCloudConnection(
        await contextFor(other),
        { providerSlug: 'google', clientUlid: client.ulid },
        { sessionId: row.id },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await getDb().select().from(cloudConnections)).toHaveLength(0);
  });
});

describe('callback', () => {
  it('Google: cria a conexão com tokens cifrados, escopos, validade, consentimento auditado sem segredo (MIDIA-060 a MIDIA-067, MIDIA-313)', async () => {
    const { client, gestor, sessionId } = await setup();
    const { state } = await startState(gestor, client.ulid, sessionId);
    let tokenBody = '';
    http
      .on('POST', GOOGLE_TOKEN_URL, {
        body: (body) => {
          tokenBody = body;
          return true;
        },
      })
      .replyFixture('google/token.json');
    http
      .on('GET', `${GOOGLE_API}/oauth2/v3/userinfo`, {
        headers: { authorization: `Bearer ${GOOGLE_ACCESS}` },
      })
      .replyFixture('google/userinfo.json');
    const log = captureLogger();
    const before = Date.now();
    const response = await googleCallback(callbackRequest('google', { code: '4/0AbCd', state }));
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get('location') ?? '', 'http://localhost:3000');
    expect(location.pathname).toBe(`/painel/clientes/${client.ulid}`);
    expect((await takeFlash(gestor.id, location.searchParams.get('retorno')))?.message).toBe(
      'Google Drive conectado ao cliente Padaria Central (maria@padariacentral.com.br). Agora os arquivos dessa conta podem entrar na biblioteca.',
    );
    const params = new URLSearchParams(tokenBody);
    expect(params.get('grant_type')).toBe('authorization_code');
    expect(params.get('code')).toBe('4/0AbCd');
    expect(params.get('redirect_uri')).toBe('https://recjota.test/api/oauth/google/callback');

    const [row] = await getDb().select().from(cloudConnections);
    expect(row).toMatchObject({
      provider: CloudProvider.GoogleDrive,
      clientId: client.id,
      accountId: '109876543210987654321',
      accountEmail: 'maria@padariacentral.com.br',
      status: ConnectionStatus.Connected,
      consentGivenBy: gestor.id,
      userId: gestor.id,
      lastError: null,
    });
    expect(row?.scopes).toContain('https://www.googleapis.com/auth/drive.file');
    expect(row?.accessToken).not.toContain('ya29');
    expect(decryptSecret(row?.accessToken ?? '')).toBe(GOOGLE_ACCESS);
    expect(decryptSecret(row?.refreshToken ?? '')).toBe(GOOGLE_REFRESH);
    const minutes = ((row?.tokenExpiresAt?.getTime() ?? 0) - before) / 60_000;
    expect(minutes).toBeGreaterThan(55);
    expect(minutes).toBeLessThan(61);

    const audits = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.subjectType, 'cloud_connection'));
    const consent = audits.find((a) => a.event === 'consent');
    expect(consent?.causerId).toBe(gestor.id);
    expect(consent?.description).toBe('Conexão de nuvem autorizada pelo usuário');
    expect(consent?.properties).toMatchObject({
      provedor: 'google_drive',
      conta: 'maria@padariacentral.com.br',
      // MIDIA-066: os escopos concedidos e o token mascarado (4 + "…" + 4), nunca o token.
      escopos: expect.arrayContaining(['https://www.googleapis.com/auth/drive.file']),
      token_mascarado: maskSecret(GOOGLE_ACCESS),
    });
    const masked = (consent?.properties ?? {}) as { token_mascarado?: string };
    expect(masked.token_mascarado).toBe(
      `${Array.from(GOOGLE_ACCESS).slice(0, 4).join('')}…${Array.from(GOOGLE_ACCESS).slice(-4).join('')}`,
    );
    expect(audits.some((a) => a.event === 'created')).toBe(true);
    const everything = JSON.stringify(audits) + log.text() + (await dumpRedis());
    for (const secret of [GOOGLE_ACCESS, GOOGLE_REFRESH, GOOGLE_CLIENT_SECRET, '4/0AbCd']) {
      expect(everything).not.toContain(secret);
    }
  });

  it('OneDrive: e-mail do Graph e tokens EwB/M.C5 (MIDIA-232, MIDIA-233, MIDIA-314)', async () => {
    const { client, gestor, sessionId } = await setup();
    const { state } = await startState(gestor, client.ulid, sessionId, 'microsoft');
    http.on('POST', MS_TOKEN_URL).replyFixture('microsoft/token.json');
    http
      .on('GET', `${GRAPH}/me`, { query: { $select: 'id,displayName,mail,userPrincipalName' } })
      .replyFixture('microsoft/me.json');
    const response = await microsoftCallback(
      callbackRequest('microsoft', { code: 'M.C5.code', state }),
    );
    expect(response.status).toBe(303);
    const [row] = await getDb().select().from(cloudConnections);
    expect(row?.provider).toBe(CloudProvider.OneDrive);
    expect(row?.accountId).toBe('48d31887-5fad-4d73-a9f5-3c356e68a038');
    expect(row?.accountEmail).toBe('joao@agencia.onmicrosoft.com');
    expect(decryptSecret(row?.accessToken ?? '')).toMatch(/^EwB/);
    expect(decryptSecret(row?.refreshToken ?? '')).toMatch(/^M\.C5/);
    expect(row?.scopes).toContain('Sites.Read.All');
  });

  it('perfil com NUL e controles de direção (Google e OneDrive): conecta e grava a conta limpa, sem 500', async () => {
    const { client, gestor, sessionId } = await setup();
    const google = await startState(gestor, client.ulid, sessionId);
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token.json');
    http.on('GET', `${GOOGLE_API}/oauth2/v3/userinfo`).replyJson({
      ...(fixture('google/userinfo.json') as Record<string, unknown>),
      email: 'maria\u0000@padariacentral.com.br\u200f',
      name: 'Maria\u202e da Padaria',
    });
    const first = await googleCallback(
      callbackRequest('google', { code: '4/0AbCd', state: google.state }),
    );
    expect(first.status).toBe(303);

    const microsoft = await startState(gestor, client.ulid, sessionId, 'microsoft');
    http.on('POST', MS_TOKEN_URL).replyFixture('microsoft/token.json');
    http.on('GET', `${GRAPH}/me`).replyJson({
      ...(fixture('microsoft/me.json') as Record<string, unknown>),
      mail: null,
      userPrincipalName: 'joao\u0000@agencia.onmicrosoft.com',
      displayName: 'Jo\u0000ão \u2066da Agência\u2069',
    });
    const second = await microsoftCallback(
      callbackRequest('microsoft', { code: 'M.C5.code', state: microsoft.state }),
    );
    expect(second.status).toBe(303);
    const location = new URL(second.headers.get('location') ?? '', 'http://localhost:3000');
    expect((await takeFlash(gestor.id, location.searchParams.get('retorno')))?.message).toBe(
      'OneDrive conectado ao cliente Padaria Central (joao@agencia.onmicrosoft.com). Agora os arquivos dessa conta podem entrar na biblioteca.',
    );

    const rows = await getDb().select().from(cloudConnections);
    expect(
      rows
        .map((row) => [row.provider, row.accountEmail, row.accountName])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      [CloudProvider.GoogleDrive, 'maria@padariacentral.com.br', 'Maria da Padaria'],
      [CloudProvider.OneDrive, 'joao@agencia.onmicrosoft.com', 'João da Agência'],
    ]);
    const consents = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.event, 'consent'));
    expect(consents.map((entry) => (entry.properties as { conta?: string }).conta).sort()).toEqual([
      'joao@agencia.onmicrosoft.com',
      'maria@padariacentral.com.br',
    ]);
  });

  it('escopos do token com NUL e controles de direção (Google e OneDrive): conecta e grava os escopos limpos, sem 500', async () => {
    const { client, gestor, sessionId } = await setup();
    const google = await startState(gestor, client.ulid, sessionId);
    http.on('POST', GOOGLE_TOKEN_URL).replyJson({
      ...(fixture('google/token.json') as Record<string, unknown>),
      scope: 'https://www.googleapis.com/auth/drive.file\u202e  openid \u0000 x\u0000y',
    });
    http.on('GET', `${GOOGLE_API}/oauth2/v3/userinfo`).replyFixture('google/userinfo.json');
    const first = await googleCallback(
      callbackRequest('google', { code: '4/0AbCd', state: google.state }),
    );
    expect(first.status).toBe(303);

    const microsoft = await startState(gestor, client.ulid, sessionId, 'microsoft');
    http.on('POST', MS_TOKEN_URL).replyJson({
      ...(fixture('microsoft/token.json') as Record<string, unknown>),
      scope: 'Files.Read Sites.Read.All\u200f User.Read x\u0000y \u2066openid\u2069',
    });
    http
      .on('GET', `${GRAPH}/me`, { query: { $select: 'id,displayName,mail,userPrincipalName' } })
      .replyFixture('microsoft/me.json');
    const second = await microsoftCallback(
      callbackRequest('microsoft', { code: 'M.C5.code', state: microsoft.state }),
    );
    expect(second.status).toBe(303);

    const expected = {
      [CloudProvider.GoogleDrive]: ['https://www.googleapis.com/auth/drive.file', 'openid', 'xy'],
      [CloudProvider.OneDrive]: ['Files.Read', 'Sites.Read.All', 'User.Read', 'xy', 'openid'],
    };
    const rows = await getDb().select().from(cloudConnections);
    expect(Object.fromEntries(rows.map((row) => [row.provider, row.scopes]))).toEqual(expected);
    const consents = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.event, 'consent'));
    expect(
      Object.fromEntries(
        consents.map((entry) => {
          const properties = entry.properties as { provedor?: string; escopos?: string[] };
          return [properties.provedor, properties.escopos];
        }),
      ),
    ).toEqual(expected);
    http.assertDone();
  });

  it('state forjado, de outro provedor, vencido, reutilizado, de outra sessão ou de outra pessoa → 403 sem chamar a API (MIDIA-060, MIDIA-265, MIDIA-315)', async () => {
    const { client, gestor, sessionId } = await setup();
    const ctx = await contextFor(gestor);
    const forged = await googleCallback(
      callbackRequest('google', { code: 'x', state: 'A'.repeat(40) }),
    );
    expect(forged.status).toBe(403);
    const body = await forged.text();
    expect(body).toContain(
      'A autorização do Google Drive não corresponde a um pedido iniciado aqui ou expirou.',
    );
    expect(body).not.toContain('A'.repeat(40));

    const google = await startState(gestor, client.ulid, sessionId);
    // State do Google no callback da Microsoft: não vale, e o pedido já foi consumido.
    expect(
      (await microsoftCallback(callbackRequest('microsoft', { code: 'x', state: google.state })))
        .status,
    ).toBe(403);
    expect(
      (await googleCallback(callbackRequest('google', { code: 'x', state: google.state }))).status,
    ).toBe(403);

    // Vencido.
    await storePendingCloudAuthorization(
      'B'.repeat(40),
      { userId: gestor.id, sessionId, clientId: client.id, provider: CloudProvider.GoogleDrive },
      new Date(Date.now() - 16 * 60_000),
    );
    expect(
      (
        await completeCloudConnection(
          ctx,
          {
            providerSlug: 'google',
            state: 'B'.repeat(40),
            code: 'x',
            error: null,
            errorDescription: null,
          },
          { sessionId },
        )
      ).kind,
    ).toBe('invalid-state');

    // De outra sessão do mesmo usuário e de outra pessoa.
    const other = await startState(gestor, client.ulid, sessionId);
    expect(
      (
        await completeCloudConnection(
          ctx,
          {
            providerSlug: 'google',
            state: other.state,
            code: 'x',
            error: null,
            errorDescription: null,
          },
          { sessionId: sessionId + 999 },
        )
      ).kind,
    ).toBe('invalid-state');
    const third = await startState(gestor, client.ulid, sessionId);
    const colleague = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
    expect(
      (
        await completeCloudConnection(
          await contextFor(colleague),
          {
            providerSlug: 'google',
            state: third.state,
            code: 'x',
            error: null,
            errorDescription: null,
          },
          { sessionId },
        )
      ).kind,
    ).toBe('invalid-state');

    expect(http.calls()).toHaveLength(0);
    expect(await getDb().select().from(cloudConnections)).toHaveLength(0);
  });

  it('callback exige sessão da agência: sem sessão vai para o login sem levar o code; usuário do cliente vai para o portal; nada é chamado nem gravado (AUTH-091)', async () => {
    const { client, gestor, sessionId } = await setup();
    const { state } = await startState(gestor, client.ulid, sessionId);
    resetFakeRequest();
    const anonymous = await googleCallback(
      callbackRequest('google', { code: 'codigo-secreto', state }),
    );
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get('location')).toBe('/entrar');
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [{ id: client.id }] });
    await session(portal);
    const toPortal = await googleCallback(
      callbackRequest('google', { code: 'codigo-secreto', state }),
    );
    expect(toPortal.status).toBe(303);
    expect(toPortal.headers.get('location')).toBe('/portal');
    expect(http.calls()).toHaveLength(0);
    expect(await getDb().select().from(cloudConnections)).toHaveLength(0);
  });

  it('duas autorizações abertas (abas) concluem cada uma a sua (MIDIA-354)', async () => {
    const { client, gestor, sessionId } = await setup();
    const first = await startState(gestor, client.ulid, sessionId, 'google');
    const second = await startState(gestor, client.ulid, sessionId, 'microsoft');
    mockGoogleHappy();
    http.on('POST', MS_TOKEN_URL).replyFixture('microsoft/token.json');
    http.on('GET', `${GRAPH}/me`).replyFixture('microsoft/me.json');
    expect(
      (await googleCallback(callbackRequest('google', { code: 'a', state: first.state }))).status,
    ).toBe(303);
    expect(
      (await microsoftCallback(callbackRequest('microsoft', { code: 'b', state: second.state })))
        .status,
    ).toBe(303);
    expect(await getDb().select().from(cloudConnections)).toHaveLength(2);
  });

  it('cancelado, sem code e invalid_grant na troca viram mensagem na página do cliente, nunca 500 (MIDIA-062, MIDIA-063, MIDIA-161, MIDIA-162, MIDIA-316)', async () => {
    const { client, gestor, sessionId } = await setup();
    const ctx = await contextFor(gestor);
    const run = async (input: { code?: string; error?: string; errorDescription?: string }) => {
      const { state } = await startState(gestor, client.ulid, sessionId);
      return completeCloudConnection(
        ctx,
        {
          providerSlug: 'google',
          state,
          code: input.code ?? null,
          error: input.error ?? null,
          errorDescription: input.errorDescription ?? null,
        },
        { sessionId },
      );
    };
    expect(await run({ error: 'access_denied' })).toMatchObject({
      kind: 'back',
      tone: 'error',
      message:
        'A autorização não foi concluída no Google Drive (access_denied). Clique em "Conectar" e aceite todas as permissões.',
    });
    const long = await run({
      error: 'access_denied',
      errorDescription: `${'motivo\u0000'.repeat(40)}`,
    });
    expect(long.kind === 'back' && long.message).toContain('...).');
    expect(long.kind === 'back' && long.message).not.toContain('\u0000');
    expect(await run({})).toMatchObject({
      message: 'O Google Drive não devolveu o código de autorização. Tente conectar novamente.',
    });
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/invalid_grant.json', { status: 400 });
    const grant = await run({ code: 'velho' });
    expect(grant.kind === 'back' && grant.message).toContain('Reconectar');
    expect(await getDb().select().from(cloudConnections)).toHaveLength(0);
  });

  it('autorização sem a permissão do Drive não grava nada e diz o que marcar (decisão de MIDIA-356)', async () => {
    const { client, gestor, sessionId } = await setup();
    const { state } = await startState(gestor, client.ulid, sessionId);
    http.on('POST', GOOGLE_TOKEN_URL).replyJson({
      ...(fixture('google/token.json') as object),
      scope: 'https://www.googleapis.com/auth/userinfo.email openid',
    });
    const result = await completeCloudConnection(
      await contextFor(gestor),
      { providerSlug: 'google', state, code: 'c', error: null, errorDescription: null },
      { sessionId },
    );
    expect(result).toMatchObject({ kind: 'back', tone: 'error' });
    expect(result.kind === 'back' && result.message).toContain(
      'deixe marcada a permissão do Google Drive',
    );
    expect(await getDb().select().from(cloudConnections)).toHaveLength(0);
  });

  it('reconectar a mesma conta atualiza o registro, preserva o refresh token e os arquivos continuam ligados; outra conta cria outro registro (MIDIA-064, MIDIA-065, MIDIA-259, MIDIA-260, MIDIA-317)', async () => {
    const { client, gestor, sessionId } = await setup();
    const existing = await createCloudConnection({
      clientId: client.id,
      state: 'expired',
      accountId: '109876543210987654321',
      refreshToken: '1//refreshAntigoQueContinuaValendo',
    });
    await cloudAsset(existing, GOOGLE_FILE_ID);
    const { state } = await startState(gestor, client.ulid, sessionId);
    mockGoogleHappy('google/token_refreshed.json');
    const result = await completeCloudConnection(
      await contextFor(gestor),
      { providerSlug: 'google', state, code: 'novo', error: null, errorDescription: null },
      { sessionId },
    );
    expect(result.kind === 'back' && result.tone).toBe('success');
    const rows = await getDb().select().from(cloudConnections);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: existing.id,
      status: ConnectionStatus.Connected,
      lastError: null,
    });
    expect(decryptSecret(rows[0]?.accessToken ?? '')).toBe(GOOGLE_RENEWED);
    expect(decryptSecret(rows[0]?.refreshToken ?? '')).toBe('1//refreshAntigoQueContinuaValendo');
    const assets = await getDb()
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.externalAccountId, existing.id));
    expect(assets).toHaveLength(1);

    const second = await startState(gestor, client.ulid, sessionId);
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token.json');
    http
      .on('GET', `${GOOGLE_API}/oauth2/v3/userinfo`)
      .replyJson({ sub: 'outra-conta', email: 'outra@padaria.com.br' });
    await completeCloudConnection(
      await contextFor(gestor),
      {
        providerSlug: 'google',
        state: second.state,
        code: 'c',
        error: null,
        errorDescription: null,
      },
      { sessionId },
    );
    expect(await getDb().select().from(cloudConnections)).toHaveLength(2);
  });

  it('a mesma conta em dois clientes vira dois registros com tokens próprios (MIDIA-068)', async () => {
    const { client, gestor, sessionId } = await setup();
    const other = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const ownerSession = await session(owner);
    for (const target of [client, other]) {
      const { state } = await startState(owner, target.ulid, ownerSession.id);
      mockGoogleHappy();
      await completeCloudConnection(
        await contextFor(owner),
        { providerSlug: 'google', state, code: 'c', error: null, errorDescription: null },
        { sessionId: ownerSession.id },
      );
    }
    const rows = await getDb().select().from(cloudConnections);
    expect(rows.map((r) => r.clientId).sort()).toEqual([client.id, other.id].sort());
    expect(gestor.id).toBeGreaterThan(0);
    expect(sessionId).toBeGreaterThan(0);
  });

  it('cliente excluído entre o início e o retorno → 404 com o pedido consumido (MIDIA-376)', async () => {
    const { client, gestor, sessionId } = await setup();
    const { state } = await startState(gestor, client.ulid, sessionId);
    const { clients } = await import('@/server/db/schema');
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, client.id));
    const response = await googleCallback(callbackRequest('google', { code: 'c', state }));
    expect(response.status).toBe(404);
    expect((await googleCallback(callbackRequest('google', { code: 'c', state }))).status).toBe(
      403,
    );
  });
});

describe('desconectar e token do Picker', () => {
  it('publicação automática desligada (Fase 1, ARQUITETURA §34): o aviso de "Desconectar" não promete publicação nem "Publicar de novo" — os arquivos importados continuam na biblioteca', async () => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'false');
    resetEnvCache();
    const { client, gestor } = await setup();
    const connection = await createCloudConnection({ clientId: client.id });
    await cloudAsset(connection, 'a');
    await cloudAsset(connection, 'b');
    const result = await disconnectCloudAccount(await contextFor(gestor), {
      connectionUlid: connection.ulid,
    });
    expect(result.message).toBe(
      'Google Drive desconectado. 2 arquivo(s) importado(s) continuam na biblioteca; para importar novos, conecte de novo.',
    );
    expect(result.message).not.toMatch(/publica|Publicar de novo/i);
  });

  it('desconectar apaga os tokens, marca revoked, audita e avisa quantos arquivos dependem; aceita conexão expirada pela Server Action; outro cliente → 403 (MIDIA-074 a MIDIA-076, MIDIA-164, MIDIA-165, MIDIA-261, MIDIA-318, MIDIA-359)', async () => {
    const { client, gestor } = await setup();
    const connection = await createCloudConnection({ clientId: client.id });
    await cloudAsset(connection, 'a');
    await cloudAsset(connection, 'b');
    await cloudAsset(connection, 'c', { deletedAt: new Date() });
    const result = await disconnectCloudAccount(await contextFor(gestor), {
      connectionUlid: connection.ulid,
    });
    expect(result.message).toBe(
      'Google Drive desconectado. 2 arquivo(s) importado(s) continuam na biblioteca, mas só publicam depois de reconectar. Posts agendados com esses arquivos que vencerem antes disso falham; depois de reconectar, use "Publicar de novo" em cada um.',
    );
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id));
    expect(row).toMatchObject({
      status: ConnectionStatus.Revoked,
      accessToken: null,
      refreshToken: null,
      tokenExpiresAt: null,
      lastError:
        'Conexão desfeita pela equipe. Clique em "Reconectar" para voltar a usar arquivos desta conta.',
    });
    expect(
      await getDb()
        .select()
        .from(mediaAssets)
        .where(eq(mediaAssets.externalAccountId, connection.id)),
    ).toHaveLength(3);
    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.event, 'disconnect'));
    expect(audit[0]?.properties).toMatchObject({ provedor: 'google_drive', assets_afetados: 2 });
    expect(audit[0]?.causerId).toBe(gestor.id);

    const outsider = await createUser({
      role: RoleName.Gestor,
      clients: [{ id: (await createClient()).id }],
    });
    const other = await createCloudConnection({ clientId: client.id });
    await expect(
      disconnectCloudAccount(await contextFor(outsider), { connectionUlid: other.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const criador = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    await expect(
      disconnectCloudAccount(await contextFor(criador), { connectionUlid: other.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      disconnectCloudAccount(await contextFor(gestor), { connectionUlid: 'nao-existe' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    // Sem conexão: zero arquivos (MIDIA-164).
    expect(
      (await disconnectCloudAccount(await contextFor(gestor), { connectionUlid: other.ulid }))
        .message,
    ).toBe('Google Drive desconectado.');

    // MIDIA-261: a tela só oferece "Desconectar" na conexão saudável, mas a ação aceita a
    // conexão em qualquer situação — aqui uma `expired`, pela Server Action com a sessão do gestor.
    const expired = await createCloudConnection({ clientId: client.id, state: 'expired' });
    await cloudAsset(expired, 'd');
    expect(await disconnectCloudAction(expired.ulid)).toEqual({
      ok: true,
      message:
        'Google Drive desconectado. 1 arquivo(s) importado(s) continuam na biblioteca, mas só publicam depois de reconectar. Posts agendados com esses arquivos que vencerem antes disso falham; depois de reconectar, use "Publicar de novo" em cada um.',
    });
    const [revoked] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, expired.id));
    expect(revoked).toMatchObject({
      status: ConnectionStatus.Revoked,
      accessToken: null,
      refreshToken: null,
      tokenExpiresAt: null,
      lastError:
        'Conexão desfeita pela equipe. Clique em "Reconectar" para voltar a usar arquivos desta conta.',
    });
    const expiredAudit = (
      await getDb().select().from(activityLog).where(eq(activityLog.event, 'disconnect'))
    ).filter((entry) => entry.subjectId === expired.id);
    expect(expiredAudit).toHaveLength(1);
    expect(expiredAudit[0]).toMatchObject({ causerId: gestor.id });
    expect(expiredAudit[0]?.properties).toMatchObject({
      provedor: 'google_drive',
      assets_afetados: 1,
    });
  });

  it('token do Picker: sai renovado, sem cache, para quem alcança o cliente (criador inclusive); outro cliente → 403; OneDrive → 404 (MIDIA-077 a MIDIA-080, MIDIA-188, MIDIA-264, MIDIA-319)', async () => {
    const { client, gestor } = await setup();
    const connection = await createCloudConnection({ clientId: client.id, state: 'expiredToken' });
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/token_refreshed.json');
    const route = (ulid: string) =>
      pickerTokenRoute(new Request(`http://localhost:3000/api/nuvem/${ulid}/token`), {
        params: Promise.resolve({ ulid }),
      });
    const ok = await route(connection.ulid);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store, private');
    const body = (await ok.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      access_token: GOOGLE_RENEWED,
      api_key: 'AIzaSyChaveDaApiDaGoogle',
      app_id: '123456789012',
    });
    expect(typeof body.expires_at).toBe('string');
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id));
    expect(decryptSecret(row?.accessToken ?? '')).toBe(GOOGLE_RENEWED);

    const criador = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    await session(criador);
    expect((await route(connection.ulid)).status).toBe(200);

    const outsider = await createUser({
      role: RoleName.Gestor,
      clients: [{ id: (await createClient()).id }],
    });
    await session(outsider);
    const forbidden = await route(connection.ulid);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ erro: expect.stringContaining('não tem permissão') });
    const onedrive = await createCloudConnection({ clientId: client.id, state: 'onedrive' });
    // A policy vem antes do 404 de provedor (MIDIA-264).
    expect((await route(onedrive.ulid)).status).toBe(403);
    await session(gestor);
    expect((await route(onedrive.ulid)).status).toBe(404);

    resetFakeRequest();
    const anonymous = await route(connection.ulid);
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({ erro: expect.stringContaining('Entre de novo') });
  });

  it('token do Picker com refresh revogado: 409 com "Reconectar", conexão expired e aviso uma vez (MIDIA-078, MIDIA-320)', async () => {
    const { client, gestor } = await setup();
    const connection = await createCloudConnection({ clientId: client.id, state: 'expiredToken' });
    http.on('POST', GOOGLE_TOKEN_URL).replyFixture('google/invalid_grant.json', { status: 400 });
    const response = await pickerTokenRoute(new Request('http://localhost:3000/x'), {
      params: Promise.resolve({ ulid: connection.ulid }),
    });
    expect(response.status).toBe(409);
    const refused = (await response.json()) as { erro: string; reconectar: boolean };
    expect(refused.erro).toContain('Reconectar');
    // A tela troca "Abrir o Google Drive" pela caixa "Reconectar" (MIDIA-395).
    expect(refused.reconectar).toBe(true);
    const [row] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id));
    expect(row?.status).toBe(ConnectionStatus.Expired);
    // Conexão já quebrada: 409 com o last_error, sem chamar o provedor.
    const again = await pickerTokenRoute(new Request('http://localhost:3000/x'), {
      params: Promise.resolve({ ulid: connection.ulid }),
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ erro: row?.lastError, reconectar: true });
    expect(gestor.id).toBeGreaterThan(0);
  });
});
