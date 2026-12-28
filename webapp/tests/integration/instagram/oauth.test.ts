import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as callbackRoute } from '@/app/api/oauth/instagram/callback/route';
import { ERROR_CONTENT } from '@/components/errors/error-content';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { activityLog, clients, clientUser, MorphType, socialAccounts } from '@/server/db/schema';
import { INSTAGRAM_SCOPES } from '@/server/integrations/instagram';
import { getRedis } from '@/server/jobs/queues';
import { decryptSecret, sha256Hex } from '@/server/lib/crypto';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { takeFlash } from '@/server/lib/flash';
import { completeInstagramConnection } from '@/server/modules/instagram/actions/complete-connection';
import { disconnectInstagramAccount } from '@/server/modules/instagram/actions/disconnect-account';
import { startInstagramConnection } from '@/server/modules/instagram/actions/start-connection';
import { storePendingAuthorization } from '@/server/modules/instagram/oauth-state';
import { RoleName } from '@/shared/enums';
import { COMMENTS_SCOPE_WARNING, INSIGHTS_SCOPE_WARNING } from '@/shared/rules/integrations';
import { contextFor } from '../../helpers/auth';
import { dumpRedis, resetDb } from '../../helpers/db';
import {
  createClient,
  createSocialAccount,
  createUser,
  type UserRow,
} from '../../helpers/factories';
import { type FetchMock, fixture, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

// tests/Feature/Integrations/InstagramOAuthTest.php (INSTAGRAM-025 a INSTAGRAM-045,
// INSTAGRAM-164 a INSTAGRAM-167, INSTAGRAM-245 a INSTAGRAM-260, INSTAGRAM-371,
// INSTAGRAM-380 a INSTAGRAM-383) contra Postgres e Redis reais, com o fetch interceptado
// pelas fixtures reais.

const GRAPH = 'https://graph.instagram.com/v23.0';
const APP_SECRET = 'segredo-do-app-oauth';
const SHORT_TOKEN = (
  fixture('instagram/oauth_access_token.json') as { data: Array<{ access_token: string }> }
).data[0]?.access_token as string;
const LONG_TOKEN = (fixture('instagram/long_lived_token.json') as { access_token: string })
  .access_token;
/** As permissões que a fixture real devolve: as três que o Laravel pedia (sem a de métricas). */
const FIXTURE_PERMISSIONS = (
  fixture('instagram/oauth_access_token.json') as { data: Array<{ permissions: string }> }
).data[0]?.permissions as string;
/** Todas as permissões que o webapp pede (INSTAGRAM_SCOPES), concedidas. */
const ALL_PERMISSIONS = INSTAGRAM_SCOPES.join(',');

let http: FetchMock;
let log: ReturnType<typeof captureLogger>;

beforeEach(async () => {
  await resetDb();
  resetFakeRequest();
  vi.stubEnv('IG_APP_ID', 'app-id-oauth');
  vi.stubEnv('IG_APP_SECRET', APP_SECRET);
  vi.stubEnv('IG_REDIRECT_URI', 'http://localhost:3000/api/oauth/instagram/callback');
  resetEnvCache();
  http = mockFetch();
  log = captureLogger();
});

afterEach(async () => {
  await http.restore();
});

interface Scenario {
  permissions?: string;
  me?: Record<string, unknown>;
  codeBody?: (body: string) => void;
}

/** As três respostas do callback feliz: troca do code, token longo, /me. */
function mockHappyExchange(scenario: Scenario = {}): void {
  const oauth = fixture('instagram/oauth_access_token.json') as {
    data: Array<Record<string, unknown>>;
  };
  // Sem cenário, a pessoa aceitou tudo o que o webapp pede; a fixture real tem só as três
  // permissões que o Laravel pedia (o teste dela é explícito: FIXTURE_PERMISSIONS).
  const first = { ...oauth.data[0], permissions: scenario.permissions ?? ALL_PERMISSIONS };
  http
    .on('POST', 'https://api.instagram.com/oauth/access_token', {
      body: (body) => {
        scenario.codeBody?.(body);
        return true;
      },
    })
    .replyJson({ data: [first] });
  http
    .on('GET', `${GRAPH}/access_token`, {
      query: {
        grant_type: 'ig_exchange_token',
        client_secret: APP_SECRET,
        access_token: SHORT_TOKEN,
      },
    })
    .replyFixture('instagram/long_lived_token.json');
  const me = { ...(fixture('instagram/me.json') as Record<string, unknown>), ...scenario.me };
  http
    .on('GET', `${GRAPH}/me`, {
      query: {
        fields: 'id,user_id,username,name,account_type,profile_picture_url',
        access_token: LONG_TOKEN,
      },
    })
    .replyJson(me);
}

async function session(user: UserRow) {
  const { token, session: row } = await createSession(user.id, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
  return row;
}

async function gestorOf(clientId: number): Promise<UserRow> {
  return createUser({ role: RoleName.Gestor, clients: [{ id: clientId }] });
}

/** Começa a conexão e devolve o `state` da URL de autorização. */
async function start(user: UserRow, clientUlid: string, sessionId: number, accountUlid?: string) {
  const result = await startInstagramConnection(
    await contextFor(user),
    { clientUlid, accountUlid },
    { sessionId },
  );
  if (result.kind !== 'redirect') throw new Error('esperava o redirecionamento');
  return new URL(result.url).searchParams.get('state') as string;
}

async function complete(
  user: UserRow,
  sessionId: number,
  query: Record<string, string | null>,
  now: () => Date = () => new Date(),
) {
  return completeInstagramConnection(
    await contextFor(user),
    {
      state: query.state ?? null,
      code: query.code ?? null,
      error: query.error ?? null,
      errorDescription: query.error_description ?? null,
    },
    { sessionId },
    { logger: log.logger, now },
  );
}

async function accountsOf(clientId: number) {
  return getDb().select().from(socialAccounts).where(eq(socialAccounts.clientId, clientId));
}

describe('início da conexão', () => {
  it('redireciona para o Instagram com os escopos na ordem e guarda o state amarrado a usuário, sessão e cliente', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const result = await startInstagramConnection(
      await contextFor(gestor),
      { clientUlid: client.ulid },
      { sessionId: row.id },
    );
    expect(result.kind).toBe('redirect');
    const url = new URL((result as { url: string }).url);
    expect(`${url.origin}${url.pathname}`).toBe('https://www.instagram.com/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('app-id-oauth');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3000/api/oauth/instagram/callback',
    );
    expect(url.searchParams.get('response_type')).toBe('code');
    // Os quatro escopos, nesta ordem; o de métricas é divergência do Laravel (ARQUITETURA §24).
    expect(url.searchParams.get('scope')).toBe(
      'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_insights',
    );
    const state = url.searchParams.get('state') as string;
    expect(state).toMatch(/^[A-Za-z0-9]{40}$/);
    // Só o hash do state fica no Redis (a chave), com o pedido.
    const keys = [`${getEnv().REDIS_PREFIX}:oauth:instagram:${sha256Hex(state)}`];
    const all = await getRedis().keys(`${getEnv().REDIS_PREFIX}:oauth:instagram:*`);
    expect(all).toContain(keys[0]);
    expect(all.join(' ')).not.toContain(state);
    const stored = JSON.parse((await getRedis().get(keys[0] as string)) as string);
    expect(stored).toMatchObject({
      userId: gestor.id,
      sessionId: row.id,
      clientId: client.id,
      socialAccountId: null,
    });
    const ttl = await getRedis().ttl(keys[0] as string);
    expect(ttl).toBeGreaterThan(890);
    expect(ttl).toBeLessThanOrEqual(900);
  });

  it('sem as credenciais no .env volta ao cliente com o erro citando IG_APP_ID', async () => {
    vi.stubEnv('IG_APP_ID', '');
    resetEnvCache();
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const result = await startInstagramConnection(
      await contextFor(gestor),
      { clientUlid: client.ulid },
      { sessionId: 1 },
    );
    expect(result).toEqual({ kind: 'not-configured', clientUlid: client.ulid });
  });

  it('criador recebe 403; gestor sem vínculo com o cliente recebe 403; cliente arquivado e inexistente, 404', async () => {
    const client = await createClient();
    const creator = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    await expect(
      startInstagramConnection(
        await contextFor(creator),
        { clientUlid: client.ulid },
        { sessionId: 1 },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const other = await createClient();
    const outsider = await gestorOf(other.id);
    await expect(
      startInstagramConnection(
        await contextFor(outsider),
        { clientUlid: client.ulid },
        { sessionId: 1 },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const viewer = await createUser({ role: RoleName.ClientAdmin, clients: [{ id: client.id }] });
    await expect(
      startInstagramConnection(
        await contextFor(viewer),
        { clientUlid: client.ulid },
        { sessionId: 1 },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const archived = await createClient({ deletedAt: new Date() });
    const owner = await createUser({ role: RoleName.Owner });
    await expect(
      startInstagramConnection(
        await contextFor(owner),
        { clientUlid: archived.ulid },
        { sessionId: 1 },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      startInstagramConnection(
        await contextFor(owner),
        { clientUlid: '01J0000000000000000000ZZZZ' },
        { sessionId: 1 },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('reconectar com ?conta= exige conta do próprio cliente (outro cliente, malformada → 404; vazio = conta nova)', async () => {
    const client = await createClient();
    const other = await createClient();
    const foreign = await createSocialAccount({ clientId: other.id });
    const own = await createSocialAccount({ clientId: client.id, state: 'expired' });
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await expect(
      startInstagramConnection(
        ctx,
        { clientUlid: client.ulid, accountUlid: foreign.ulid },
        { sessionId: 1 },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      startInstagramConnection(
        ctx,
        { clientUlid: client.ulid, accountUlid: 'abc\u0000' },
        { sessionId: 1 },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    const reconnect = await startInstagramConnection(
      ctx,
      { clientUlid: client.ulid, accountUlid: own.ulid },
      { sessionId: 1 },
    );
    expect(reconnect.kind).toBe('redirect');
    const fresh = await startInstagramConnection(
      ctx,
      { clientUlid: client.ulid, accountUlid: '' },
      { sessionId: 1 },
    );
    expect(fresh.kind).toBe('redirect');
  });
});

describe('callback', () => {
  it('feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade', async () => {
    const client = await createClient({ name: 'Padaria Aurora', timezone: 'America/Sao_Paulo' });
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = await start(gestor, client.ulid, row.id);
    let codeBody = '';
    mockHappyExchange({ codeBody: (body) => (codeBody = body) });
    const now = new Date('2026-12-10T15:00:00Z');
    const result = await complete(gestor, row.id, { state, code: 'codigo-real' }, () => now);
    http.assertDone();
    expect(Object.fromEntries(new URLSearchParams(codeBody))).toMatchObject({
      grant_type: 'authorization_code',
      code: 'codigo-real',
      client_secret: APP_SECRET,
    });
    expect(http.calls().map((call) => new URL(call.origin + call.path).pathname)).toEqual([
      '/oauth/access_token',
      '/v23.0/access_token',
      '/v23.0/me',
    ]);
    const [account] = await accountsOf(client.id);
    expect(account).toMatchObject({
      platform: 'instagram',
      externalId: '17841405793187218',
      username: 'recjota.demo',
      displayName: 'Recjota Demo',
      accountType: 'business',
      connectionStatus: 'connected',
      lastError: null,
      consentGivenBy: gestor.id,
      scopes: [
        'instagram_business_basic',
        'instagram_business_content_publish',
        'instagram_business_manage_comments',
        'instagram_business_manage_insights',
      ],
    });
    expect(account?.avatarUrl).toContain('scontent.cdninstagram.com');
    // A API with Instagram Login não tem refresh token; last_synced_at é só das métricas.
    expect(account?.refreshToken).toBeNull();
    expect(account?.lastSyncedAt).toBeNull();
    expect(decryptSecret(account?.accessToken as string)).toBe(LONG_TOKEN);
    const raw = JSON.stringify(
      (await getDb().execute(sql`select * from social_accounts where id = ${account?.id}`)).rows,
    );
    expect(raw).not.toContain(LONG_TOKEN);
    expect(raw).not.toContain(SHORT_TOKEN);
    expect(account?.tokenExpiresAt?.getTime()).toBe(now.getTime() + 5_183_944_000);
    expect(account?.tokenRefreshedAt?.getTime()).toBe(now.getTime());
    expect(account?.consentGivenAt?.getTime()).toBe(now.getTime());

    expect(result).toEqual({
      kind: 'back',
      clientUlid: client.ulid,
      tone: 'success',
      accountUlid: account?.ulid,
      message:
        'Conta @recjota.demo conectada ao cliente Padaria Aurora. O acesso é renovado automaticamente; validade atual até 08/02/2027.',
    });

    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.subjectId, account?.id as number));
    const consent = audit.find((entry) => entry.event === 'consent');
    expect(consent).toMatchObject({
      logName: 'SocialAccount',
      description: 'Conexão autorizada pelo usuário',
      causerId: gestor.id,
      subjectType: 'social_account',
    });
    expect(consent?.properties).toMatchObject({
      plataforma: 'instagram',
      conta: '@recjota.demo',
      token_mascarado: 'IGAA…D001',
    });
    expect(audit.find((entry) => entry.event === 'created')?.properties).toMatchObject({
      attributes: { username: 'recjota.demo', connection_status: 'connected' },
    });
    const everything = JSON.stringify(audit) + log.text();
    expect(everything).not.toContain(LONG_TOKEN);
    expect(everything).not.toContain(SHORT_TOKEN);
    expect(everything).not.toContain(APP_SECRET);
    expect(log.withMessage('Instagram: conta conectada')).toHaveLength(1);
    // O pedido saiu do Redis, e nenhum token (nem o code) ficou lá.
    expect(
      await getRedis().exists(`${getEnv().REDIS_PREFIX}:oauth:instagram:${sha256Hex(state)}`),
    ).toBe(0);
    const redis = await dumpRedis();
    expect(redis).not.toContain(LONG_TOKEN);
    expect(redis).not.toContain(SHORT_TOKEN);
    expect(redis).not.toContain('codigo-real');
    expect(redis).not.toContain(APP_SECRET);
  });

  it('state inválido, ausente ou de pedido inexistente: 403 sem chamar a API', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    await start(gestor, client.ulid, row.id);
    for (const state of [null, 'curto', 'A'.repeat(40), `${'x'.repeat(40)}\u0000`]) {
      expect(await complete(gestor, row.id, { state, code: 'c' })).toEqual({
        kind: 'invalid-state',
      });
    }
    expect(http.calls()).toHaveLength(0);
    expect(await accountsOf(client.id)).toHaveLength(0);
  });

  it('state expirado (mais de 15 min) dá 403 sem chamar a API', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = 'B'.repeat(40);
    await storePendingAuthorization(
      state,
      { userId: gestor.id, sessionId: row.id, clientId: client.id, socialAccountId: null },
      new Date(Date.now() - 16 * 60_000),
    );
    expect(await complete(gestor, row.id, { state, code: 'c' })).toEqual({ kind: 'invalid-state' });
    expect(http.calls()).toHaveLength(0);
  });

  it('o state só vale uma vez (o pedido sai mesmo na tentativa que falha)', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = await start(gestor, client.ulid, row.id);
    mockHappyExchange();
    expect((await complete(gestor, row.id, { state, code: 'c1' })).kind).toBe('back');
    expect(await complete(gestor, row.id, { state, code: 'c1' })).toEqual({
      kind: 'invalid-state',
    });
    expect(http.calls()).toHaveLength(3);
    // Um cancelamento também consome o pedido.
    const second = await start(gestor, client.ulid, row.id);
    expect((await complete(gestor, row.id, { state: second, error: 'access_denied' })).kind).toBe(
      'back',
    );
    expect(await complete(gestor, row.id, { state: second, code: 'c2' })).toEqual({
      kind: 'invalid-state',
    });
  });

  it('callback repetido ao mesmo tempo com o mesmo state: só um conclui (GETDEL atômico)', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = await start(gestor, client.ulid, row.id);
    mockHappyExchange();
    const results = await Promise.all([
      complete(gestor, row.id, { state, code: 'c' }),
      complete(gestor, row.id, { state, code: 'c' }),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual(['back', 'invalid-state']);
    expect(http.calls()).toHaveLength(3);
    expect(await accountsOf(client.id)).toHaveLength(1);
  });

  it('dois callbacks da mesma conta do Instagram ao mesmo tempo em clientes diferentes: uma conta, um "já conectada" sem revelar o cliente', async () => {
    const first = await createClient({ name: 'Cliente Corrida A' });
    const second = await createClient({ name: 'Cliente Corrida B' });
    const gestorA = await gestorOf(first.id);
    const gestorB = await gestorOf(second.id);
    const rowA = await session(gestorA);
    const stateA = await start(gestorA, first.ulid, rowA.id);
    const rowB = await session(gestorB);
    const stateB = await start(gestorB, second.ulid, rowB.id);
    // As duas autorizações devolvem o mesmo perfil (a mesma conta do Instagram).
    mockHappyExchange();
    mockHappyExchange();
    const results = await Promise.all([
      complete(gestorA, rowA.id, { state: stateA, code: 'ca' }),
      complete(gestorB, rowB.id, { state: stateB, code: 'cb' }),
    ]);
    const tones = results.map((result) => ('tone' in result ? result.tone : result.kind));
    expect(tones.sort()).toEqual(['error', 'success']);
    const refused = results.find((result) => 'tone' in result && result.tone === 'error');
    expect(refused).toMatchObject({
      message:
        'A conta @recjota.demo já está conectada a outro cliente da agência. Peça a um administrador para desconectá-la lá antes de conectar aqui.',
    });
    expect(JSON.stringify(refused)).not.toMatch(/Cliente Corrida/);
    const rows = await getDb()
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.externalId, '17841405793187218'));
    expect(rows).toHaveLength(1);
    expect(log.withMessage('Instagram: conta já vinculada a outro cliente')).toHaveLength(1);
  });

  it('state de outra sessão do mesmo usuário ou de outro usuário dá 403', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const colleague = await gestorOf(client.id);
    const row = await session(gestor);
    const otherSession = (await createSession(gestor.id, {})).session;
    const state = await start(gestor, client.ulid, row.id);
    expect(await complete(gestor, otherSession.id, { state, code: 'c' })).toEqual({
      kind: 'invalid-state',
    });
    const another = await start(gestor, client.ulid, row.id);
    const colleagueSession = (await createSession(colleague.id, {})).session;
    expect(await complete(colleague, colleagueSession.id, { state: another, code: 'c' })).toEqual({
      kind: 'invalid-state',
    });
    expect(http.calls()).toHaveLength(0);
  });

  it('pedido de cliente que a pessoa deixou de alcançar dá 403; cliente arquivado no meio, 404', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = await start(gestor, client.ulid, row.id);
    await getDb().delete(clientUser).where(eq(clientUser.userId, gestor.id));
    await expect(complete(gestor, row.id, { state, code: 'c' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const owner = await createUser({ role: RoleName.Owner });
    const ownerSession = (await createSession(owner.id, {})).session;
    const archivedState = await start(owner, client.ulid, ownerSession.id);
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, client.id));
    await expect(
      complete(owner, ownerSession.id, { state: archivedState, code: 'c' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(http.calls()).toHaveLength(0);
  });

  it('cancelado no Instagram: mensagem com o error_description (sem controles) e nada é chamado', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = await start(gestor, client.ulid, row.id);
    const result = await complete(gestor, row.id, {
      state,
      error: 'access_denied',
      error_description: 'The user denied\u0000 your request.',
    });
    expect(result).toMatchObject({
      tone: 'error',
      message:
        'A autorização não foi concluída no Instagram (The user denied your request.). Clique em "Conectar Instagram" e aceite todas as permissões.',
    });
    const noDescription = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id),
      error: 'access_denied',
    });
    expect(noDescription).toMatchObject({ message: expect.stringContaining('(access_denied)') });
    // O state é conferido antes do cancelamento (INSTAGRAM-371): pedido de outra sessão → 403.
    const otherSession = (await createSession(gestor.id, {})).session;
    expect(
      await complete(gestor, otherSession.id, {
        state: await start(gestor, client.ulid, row.id),
        error: 'access_denied',
      }),
    ).toEqual({ kind: 'invalid-state' });
    expect(http.calls()).toHaveLength(0);
  });

  it('sem code: pede para conectar de novo', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const result = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id),
      code: '',
    });
    expect(result).toMatchObject({
      tone: 'error',
      message: 'O Instagram não devolveu o código de autorização. Tente conectar novamente.',
    });
  });

  it('código recusado (190 na troca) vira mensagem acionável, nunca 500, e nenhuma conta', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = await start(gestor, client.ulid, row.id);
    http
      .on('POST', 'https://api.instagram.com/oauth/access_token')
      .replyFixture('instagram/error_190.json', { status: 400 });
    const result = await complete(gestor, row.id, { state, code: 'expirado' });
    expect(result).toMatchObject({ tone: 'error', message: expect.stringContaining('Reconectar') });
    expect(await accountsOf(client.id)).toHaveLength(0);
  });

  it('falha de rede também vira mensagem na tela', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = await start(gestor, client.ulid, row.id);
    http
      .on('POST', 'https://api.instagram.com/oauth/access_token')
      .replyWithError(new Error('ECONNRESET'));
    const result = await complete(gestor, row.id, { state, code: 'c' });
    expect(result).toMatchObject({
      tone: 'error',
      message:
        'Não foi possível falar com o Instagram agora. Verifique a conexão e tente de novo em alguns minutos.',
    });
  });

  it('reconectar a mesma conta atualiza o registro em vez de duplicar', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const expired = await createSocialAccount({
      clientId: client.id,
      externalId: '17841405793187218',
      username: 'nome_antigo',
      state: 'expired',
      lastError: 'O Instagram não reconhece mais o acesso desta conta.',
    });
    const state = await start(gestor, client.ulid, row.id, expired.ulid);
    mockHappyExchange();
    const result = await complete(gestor, row.id, { state, code: 'c' });
    expect(result).toMatchObject({ tone: 'success', accountUlid: expired.ulid });
    const accounts = await accountsOf(client.id);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      id: expired.id,
      username: 'recjota.demo',
      connectionStatus: 'connected',
      lastError: null,
    });
    expect(decryptSecret(accounts[0]?.accessToken as string)).toBe(LONG_TOKEN);
    expect(accounts[0]?.tokenExpiresAt?.getTime()).toBeGreaterThan(Date.now());
  });

  it('"Reconectar" não amarra a conta: autorizar com outro perfil cria outra conta e a expirada continua expirada (INSTAGRAM-234); avatar longo do CDN é gravado', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const expired = await createSocialAccount({
      clientId: client.id,
      externalId: '17841400000000111',
      state: 'expired',
    });
    const avatar = `https://scontent.cdninstagram.com/v/t51.2885-19/foto.jpg?${'stp=dst-jpg&'.repeat(40)}oh=00_x`;
    mockHappyExchange({ me: { profile_picture_url: avatar } });
    const result = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id, expired.ulid),
      code: 'c',
    });
    expect(result).toMatchObject({ tone: 'success' });
    expect((result as { accountUlid?: string }).accountUlid).not.toBe(expired.ulid);
    const accounts = await accountsOf(client.id);
    expect(accounts).toHaveLength(2);
    expect(accounts.find((account) => account.id === expired.id)?.connectionStatus).toBe('expired');
    const created = accounts.find((account) => account.id !== expired.id);
    expect(created?.externalId).toBe('17841405793187218');
    expect(avatar.length).toBeGreaterThan(255);
    expect(created?.avatarUrl).toBe(avatar);
  });

  it('conta já ligada a outro cliente não é movida e a mensagem não revela o outro cliente', async () => {
    const mine = await createClient({ name: 'Cliente Meu' });
    const theirs = await createClient({ name: 'Cliente Sigiloso' });
    await createSocialAccount({
      clientId: theirs.id,
      externalId: '17841405793187218',
      username: 'antiga.loja',
    });
    const gestor = await gestorOf(mine.id);
    const row = await session(gestor);
    const state = await start(gestor, mine.ulid, row.id);
    mockHappyExchange();
    const result = await complete(gestor, row.id, { state, code: 'c' });
    expect(result).toMatchObject({
      tone: 'error',
      message:
        'A conta @antiga.loja já está conectada a outro cliente da agência. Peça a um administrador para desconectá-la lá antes de conectar aqui.',
    });
    expect(JSON.stringify(result)).not.toContain('Sigiloso');
    expect(await accountsOf(mine.id)).toHaveLength(0);
    expect(await accountsOf(theirs.id)).toHaveLength(1);
    expect(log.withMessage('Instagram: conta já vinculada a outro cliente')).toHaveLength(1);
  });

  it('escopos negados: sem publicar conteúdo nada é gravado; sem comentários conecta com o aviso', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    mockHappyExchange({ permissions: 'instagram_business_basic' });
    const denied = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id),
      code: 'c',
    });
    expect(denied).toMatchObject({
      tone: 'error',
      message: expect.stringContaining('(faltou: publicar conteúdo)'),
    });
    expect(await accountsOf(client.id)).toHaveLength(0);
    http.assertDone();

    mockHappyExchange({
      permissions: 'instagram_business_basic,instagram_business_content_publish',
    });
    const partial = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id),
      code: 'c',
    });
    // Sem comentários e sem métricas: conecta com os dois avisos, nesta ordem.
    expect(partial).toMatchObject({ tone: 'success' });
    const message = (partial as { message: string }).message;
    expect(message).toContain(COMMENTS_SCOPE_WARNING);
    expect(message).toContain(INSIGHTS_SCOPE_WARNING);
    expect(message.indexOf(COMMENTS_SCOPE_WARNING)).toBeLessThan(
      message.indexOf(INSIGHTS_SCOPE_WARNING),
    );
    expect((await accountsOf(client.id))[0]?.scopes).toEqual([
      'instagram_business_basic',
      'instagram_business_content_publish',
    ]);
  });

  it('sem a permissão de métricas (a fixture real, com as três do Laravel): conecta, avisa na volta e no log, e a conta fica conectada', async () => {
    const client = await createClient({ name: 'Padaria Aurora' });
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    expect(FIXTURE_PERMISSIONS).not.toContain('instagram_business_manage_insights');
    mockHappyExchange({ permissions: FIXTURE_PERMISSIONS });
    const result = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id),
      code: 'c',
    });
    http.assertDone();
    expect(result).toMatchObject({ tone: 'success' });
    const message = (result as { message: string }).message;
    expect(message).toContain('Conta @recjota.demo conectada ao cliente Padaria Aurora.');
    expect(message).toContain(
      'Sem a permissão de métricas, os relatórios desta conta ficam indisponíveis (a publicação não é afetada); reconecte e aceite todas as permissões para ativá-los.',
    );
    expect(message).not.toContain(COMMENTS_SCOPE_WARNING);
    const [account] = await accountsOf(client.id);
    expect(account).toMatchObject({ connectionStatus: 'connected', lastError: null });
    expect(account?.scopes).toEqual(FIXTURE_PERMISSIONS.split(','));
    const warned = log.withMessage(
      'Instagram: conta conectada sem a permissão de métricas; os relatórios dela ficam indisponíveis até reconectar aceitando todas as permissões',
    );
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatchObject({ client_id: client.id, conta: '@recjota.demo' });
    expect(log.text()).not.toContain(LONG_TOKEN);
    expect(log.text()).not.toContain(SHORT_TOKEN);
  });

  it('perfil do /me com NUL e controles de direção é gravado limpo (o callback não responde 500)', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    mockHappyExchange({
      me: {
        username: 'lo\u0000ja\u200f',
        name: 'Loja\u0000\u202eEvil',
        account_type: 'BUSI\u0000NESS',
        profile_picture_url: 'https://scontent.cdninstagram.com/a\u0000b.jpg',
      },
    });
    const result = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id),
      code: 'c',
    });
    expect(result).toMatchObject({
      tone: 'success',
      message: expect.stringContaining('Conta @loja conectada'),
    });
    const [account] = await accountsOf(client.id);
    expect(account).toMatchObject({
      username: 'loja',
      displayName: 'LojaEvil',
      accountType: 'business',
      avatarUrl: 'https://scontent.cdninstagram.com/ab.jpg',
      connectionStatus: 'connected',
    });
  });

  it('permissões com espaço depois da vírgula: conecta sem recusar e grava os escopos aparados', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    mockHappyExchange({
      permissions:
        'instagram_business_basic, instagram_business_content_publish, instagram_business_manage_comments',
    });
    const result = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id),
      code: 'c',
    });
    expect(result).toMatchObject({ tone: 'success' });
    expect(JSON.stringify(result)).not.toContain('Sem a permissão de comentários');
    expect((await accountsOf(client.id))[0]?.scopes).toEqual([
      'instagram_business_basic',
      'instagram_business_content_publish',
      'instagram_business_manage_comments',
    ]);
  });

  it('permissões com NUL e controles de direção: conecta e grava os escopos limpos (não responde 500)', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    mockHappyExchange({
      permissions:
        'instagram_business_basic,instagram_business_content_\u0000publish,instagram_business_manage_comments\u202e,x\u0000y\u200f',
    });
    const result = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id),
      code: 'c',
    });
    expect(result).toMatchObject({ tone: 'success' });
    expect(JSON.stringify(result)).not.toContain('Sem a permissão de comentários');
    const scopes = [
      'instagram_business_basic',
      'instagram_business_content_publish',
      'instagram_business_manage_comments',
      'xy',
    ];
    const [account] = await accountsOf(client.id);
    expect(account?.scopes).toEqual(scopes);
    const [consent] = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectId, account?.id ?? 0), eq(activityLog.event, 'consent')));
    expect(consent?.properties).toMatchObject({ escopos: scopes });
  });

  it('duas autorizações abertas em abas diferentes concluem cada uma a sua (INSTAGRAM-380)', async () => {
    const first = await createClient();
    const second = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const row = await session(owner);
    const stateA = await start(owner, first.ulid, row.id);
    const stateB = await start(owner, second.ulid, row.id);
    mockHappyExchange();
    expect(await complete(owner, row.id, { state: stateA, code: 'a' })).toMatchObject({
      tone: 'success',
    });
    mockHappyExchange({ me: { user_id: '17841400000000999', username: 'segunda' } });
    expect(await complete(owner, row.id, { state: stateB, code: 'b' })).toMatchObject({
      tone: 'success',
    });
  });
});

describe('desconectar (INSTAGRAM-383)', () => {
  it('gestor do cliente desconecta: tokens apagados, conta excluída e auditada; outro cliente e criador recebem 403', async () => {
    const client = await createClient({ name: 'Loja X' });
    const account = await createSocialAccount({ clientId: client.id, username: 'loja.x' });
    const creator = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    await expect(
      disconnectInstagramAccount(await contextFor(creator), { accountUlid: account.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const outsider = await gestorOf((await createClient()).id);
    await expect(
      disconnectInstagramAccount(await contextFor(outsider), { accountUlid: account.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const gestor = await gestorOf(client.id);
    const result = await disconnectInstagramAccount(await contextFor(gestor), {
      accountUlid: account.ulid,
    });
    expect(result.message).toBe(
      'Conta @loja.x desconectada de Loja X. Os posts agendados para ela que vencerem antes de alguém conectá-la de novo falham; depois de reconectar, use "Publicar de novo" em cada um.',
    );
    const [row] = await getDb()
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, account.id));
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.accessToken).toBeNull();
    expect(row?.refreshToken).toBeNull();
    const [audit] = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectId, account.id), eq(activityLog.event, 'deleted')));
    expect(audit?.causerId).toBe(gestor.id);
    // Duplo clique: a segunda vez é 404.
    await expect(
      disconnectInstagramAccount(await contextFor(gestor), { accountUlid: account.ulid }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('duplo clique ou duas abas em "Desconectar" ao mesmo tempo: uma desconexão, um 404 neutro e uma auditoria', async () => {
    const client = await createClient({ name: 'Loja Corrida' });
    const account = await createSocialAccount({ clientId: client.id, username: 'loja.corrida' });
    const gestor = await gestorOf(client.id);
    const ctx = await contextFor(gestor);
    const results = await Promise.allSettled([
      disconnectInstagramAccount(ctx, { accountUlid: account.ulid }),
      disconnectInstagramAccount(ctx, { accountUlid: account.ulid }),
    ]);
    const done = results.filter((result) => result.status === 'fulfilled');
    const failed = results.filter((result) => result.status === 'rejected');
    expect(done).toHaveLength(1);
    expect(failed).toHaveLength(1);
    const reason = (failed[0] as PromiseRejectedResult).reason as Error;
    expect(reason).toBeInstanceOf(NotFoundError);
    expect(reason.message).toContain('Esta conta do Instagram não existe mais');
    expect(reason.message).not.toContain('Loja Corrida');
    const audits = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectId, account.id), eq(activityLog.event, 'deleted')));
    expect(audits).toHaveLength(1);
  });

  it('a conta desconectada do mesmo cliente volta ao conectar de novo (mesmo registro, posts ligados)', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const account = await createSocialAccount({
      clientId: client.id,
      externalId: '17841405793187218',
    });
    await disconnectInstagramAccount(await contextFor(gestor), { accountUlid: account.ulid });
    const row = await session(gestor);
    mockHappyExchange();
    const result = await complete(gestor, row.id, {
      state: await start(gestor, client.ulid, row.id),
      code: 'c',
    });
    expect(result).toMatchObject({ tone: 'success', accountUlid: account.ulid });
    const accounts = await accountsOf(client.id);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      id: account.id,
      deletedAt: null,
      connectionStatus: 'connected',
    });
    expect(decryptSecret(accounts[0]?.accessToken as string)).toBe(LONG_TOKEN);
    // Auditoria na ordem do Laravel (`restore()` e depois `save()`, CLIENTES-068): `restored`
    // com todas as colunas auditáveis de antes da reconexão, `updated` com o que mudou e o
    // `consent`; nunca o token.
    const trail = await getDb()
      .select()
      .from(activityLog)
      .where(
        and(
          eq(activityLog.subjectType, MorphType.SocialAccount),
          eq(activityLog.subjectId, account.id),
        ),
      )
      .orderBy(activityLog.id);
    expect(trail.map((row) => row.event)).toEqual(['deleted', 'restored', 'updated', 'consent']);
    const restored = trail[1]?.properties as { attributes: Record<string, unknown> };
    expect(Object.keys(restored.attributes).sort()).toEqual([
      'account_type',
      'connection_status',
      'display_name',
      'scopes',
      'token_expires_at',
      'username',
    ]);
    expect(restored.attributes.username).toBe(account.username);
    expect(trail[1]?.causerId).toBe(gestor.id);
    expect(JSON.stringify(trail)).not.toContain(LONG_TOKEN);
  });

  it('a conta desconectada pode ser conectada a outro cliente (o registro passa para ele)', async () => {
    const old = await createClient();
    const fresh = await createClient();
    const account = await createSocialAccount({
      clientId: old.id,
      externalId: '17841405793187218',
    });
    const owner = await createUser({ role: RoleName.Owner });
    await disconnectInstagramAccount(await contextFor(owner), { accountUlid: account.ulid });
    const row = await session(owner);
    mockHappyExchange();
    const result = await complete(owner, row.id, {
      state: await start(owner, fresh.ulid, row.id),
      code: 'c',
    });
    expect(result).toMatchObject({ tone: 'success', accountUlid: account.ulid });
    const [moved] = await getDb()
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, account.id));
    expect(moved).toMatchObject({
      clientId: fresh.id,
      deletedAt: null,
      connectionStatus: 'connected',
    });
    // Também aqui a conta desconectada volta com `restored` antes do `updated` (CLIENTES-068).
    const events = await getDb()
      .select({ event: activityLog.event })
      .from(activityLog)
      .where(
        and(
          eq(activityLog.subjectType, MorphType.SocialAccount),
          eq(activityLog.subjectId, account.id),
        ),
      )
      .orderBy(activityLog.id);
    expect(events.map((row) => row.event)).toEqual(['deleted', 'restored', 'updated', 'consent']);
  });
});

describe('rota do callback', () => {
  function request(query: string) {
    return new Request(`http://localhost:3000/api/oauth/instagram/callback?${query}`);
  }

  it('sem sessão vai para o login (sem levar o code); usuário do cliente vai para o portal', async () => {
    const anonymous = await callbackRoute(request('state=x&code=segredo-do-code'));
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get('location')).toBe('/entrar');
    const client = await createClient();
    await session(await createUser({ role: RoleName.ClientAdmin, clients: [{ id: client.id }] }));
    const portal = await callbackRoute(request('state=x&code=c'));
    expect(portal.headers.get('location')).toBe('/portal');
  });

  it('state inválido: 403 com a orientação, sem o code nem o state no corpo', async () => {
    const client = await createClient();
    await session(await gestorOf(client.id));
    const state = 'C'.repeat(40);
    const response = await callbackRoute(request(`state=${state}&code=codigo-que-nao-pode-sair`));
    expect(response.status).toBe(403);
    expect(response.headers.get('content-type')).toContain('text/html');
    const body = await response.text();
    expect(body).toContain(
      'A autorização do Instagram não corresponde a um pedido iniciado aqui ou expirou.',
    );
    expect(body).not.toContain('codigo-que-nao-pode-sair');
    expect(body).not.toContain(state);
  });

  it('quem deixou de alcançar o cliente recebe o 403 da equipe com o texto novo (papel e módulos), sem o code no corpo (ESPEC-FASE-5, P-D19)', async () => {
    const client = await createClient();
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = await start(gestor, client.ulid, row.id);
    await getDb().delete(clientUser).where(eq(clientUser.userId, gestor.id));
    const response = await callbackRoute(request(`state=${state}&code=codigo-que-nao-pode-sair`));
    expect(response.status).toBe(403);
    const body = await response.text();
    expect(body).toContain(ERROR_CONTENT[403].title);
    expect(body).toContain(ERROR_CONTENT[403].whatToDo);
    expect(body).not.toContain('peça a um gestor da agência para revisar o seu papel.');
    expect(body).not.toContain('codigo-que-nao-pode-sair');
    expect(http.calls()).toHaveLength(0);
  });

  it('sucesso: 303 para a página do cliente com o aviso de leitura única', async () => {
    const client = await createClient({ name: 'Cliente Rota' });
    const gestor = await gestorOf(client.id);
    const row = await session(gestor);
    const state = await start(gestor, client.ulid, row.id);
    mockHappyExchange();
    const response = await callbackRoute(request(`state=${state}&code=codigo`));
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get('location') as string, 'http://localhost:3000');
    expect(location.pathname).toBe(`/painel/clientes/${client.ulid}`);
    const id = location.searchParams.get('retorno');
    expect(await takeFlash(gestor.id + 999, id)).toBeNull();
    expect(await takeFlash(gestor.id, id)).toMatchObject({
      tone: 'success',
      message: expect.stringContaining('Conta @recjota.demo conectada ao cliente Cliente Rota.'),
    });
    expect(await takeFlash(gestor.id, id)).toBeNull();
  });
});
