import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getCurrentUser,
  redirectIfAuthenticated,
  requireAgency,
  requireClientUser,
  requireUser,
} from '@/server/auth/current-user';
import {
  clearSessionCookie,
  createSession,
  readSessionToken,
  SESSION_COOKIE,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_TOUCH_INTERVAL_MS,
  sessionCookieName,
  sessionCookieOptions,
  setSessionCookie,
} from '@/server/auth/session';
import { getRequestContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { sessions, users } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { login } from '@/server/modules/users/actions/login';
import { RoleName } from '@/shared/enums';
import { TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser, FACTORY_PASSWORD } from '../../helpers/factories';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

async function signIn(userId: number, now?: Date) {
  const { token } = await createSession(userId, {}, { now });
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
  return token;
}

describe('usuário atual e guardas de área', () => {
  beforeEach(async () => {
    await resetDb();
    resetFakeRequest();
  });

  it('visitante: getCurrentUser é null e requireUser manda para o login guardando o destino', async () => {
    expect(await getCurrentUser()).toBeNull();
    await expectRedirect(requireUser(), '/entrar');
    await expectRedirect(
      requireUser({ returnTo: '/painel/posts' }),
      '/entrar?voltar=%2Fpainel%2Fposts',
    );
    await expectRedirect(requireAgency(), '/entrar');
    await expectRedirect(requireClientUser(), '/entrar');
    await expectRedirect(getRequestContext(), '/entrar');
  });

  it('cookie com token inválido é apagado', async () => {
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: 'lixo', options: {} });
    expect(await getCurrentUser()).toBeNull();
    expect(fakeRequest.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('agência passa no painel e é mandada do portal para o painel', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    await signIn(gestor.id);
    expect((await requireUser()).id).toBe(gestor.id);
    expect((await requireAgency()).id).toBe(gestor.id);
    await expectRedirect(requireClientUser(), '/painel');
    await expectRedirect(redirectIfAuthenticated(), '/painel');
  });

  it('cliente passa no portal e é mandado do painel para o portal', async () => {
    const client = await createClient();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await signIn(viewer.id);
    expect((await requireClientUser()).id).toBe(viewer.id);
    await expectRedirect(requireAgency(), '/portal');
    await expectRedirect(redirectIfAuthenticated(), '/portal');
    const ctx = await getRequestContext();
    expect(ctx.accessibleClientIds).toEqual([client.id]);
    expect(ctx.activeClientId).toBe(client.id);
  });

  it('URL pretendida de outra área: o login segue o caminho e a guarda da área manda para a área certa (AUTH-209)', async () => {
    await resetRedis();
    const client = await createClient();
    await createUser({
      role: RoleName.ClientAdmin,
      email: 'aprovador@cliente.test',
      clients: [client],
    });
    const fromClient = await login(
      { email: 'aprovador@cliente.test', password: FACTORY_PASSWORD, returnTo: '/painel/clientes' },
      TEST_META,
    );
    // O login não olha a área: devolve o caminho pedido, como o `intended` do Laravel.
    expect(fromClient.redirectTo).toBe('/painel/clientes');
    fakeRequest.cookies.set(SESSION_COOKIE, {
      name: SESSION_COOKIE,
      value: fromClient.token,
      options: {},
    });
    // E a guarda do painel (layout de /painel) manda o usuário do cliente para o portal.
    await expectRedirect(requireAgency(), '/portal');

    resetFakeRequest();
    await createUser({ role: RoleName.Gestor, email: 'gestor@agencia.test' });
    const fromAgency = await login(
      { email: 'gestor@agencia.test', password: FACTORY_PASSWORD, returnTo: '/portal/aprovacoes' },
      TEST_META,
    );
    expect(fromAgency.redirectTo).toBe('/portal/aprovacoes');
    fakeRequest.cookies.set(SESSION_COOKIE, {
      name: SESSION_COOKIE,
      value: fromAgency.token,
      options: {},
    });
    await expectRedirect(requireClientUser(), '/painel');
  });

  it('conta desativada com sessão aberta vai para o login com o aviso e perde o cookie', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    await signIn(gestor.id);
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, gestor.id));
    await expectRedirect(requireUser(), '/entrar?conta=desativada');
    expect(fakeRequest.cookies.has(SESSION_COOKIE)).toBe(false);
    expect(await getDb().select().from(sessions)).toHaveLength(0);
  });

  it('renova o cookie junto com a sessão, com a mesma validade no cookie e no banco', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    const token = await signIn(gestor.id, old);
    expect(await getCurrentUser()).not.toBeNull();
    const cookie = fakeRequest.cookies.get(SESSION_COOKIE);
    expect(cookie?.value).toBe(token);
    expect(cookie?.options).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: false,
    });
    const [row] = await getDb().select().from(sessions).where(eq(sessions.userId, gestor.id));
    expect(row?.expiresAt.getTime()).toBeGreaterThan(old.getTime() + SESSION_IDLE_TIMEOUT_MS);
    expect((cookie?.options.expires as Date | undefined)?.getTime()).toBe(row?.expiresAt.getTime());
  });

  it('Server Component (cookie só leitura): não quebra e não renova o banco sem o cookie (PUSH-SESSAO-COOKIE)', async () => {
    const other = await createUser({ role: RoleName.Gestor });
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    resetFakeRequest({ cookiesReadOnly: true });
    const { token: otherToken, session } = await createSession(other.id, {}, { now: old });
    fakeRequest.cookies.set(SESSION_COOKIE, {
      name: SESSION_COOKIE,
      value: otherToken,
      options: {},
    });
    expect((await getCurrentUser())?.id).toBe(other.id);
    // O cookie do navegador continua com a validade antiga; o banco também — antes ele
    // ganhava mais 30 dias e a sessão (e os avisos presos a ela) sobrevivia ao cookie.
    const [row] = await getDb().select().from(sessions).where(eq(sessions.id, session.id));
    expect(row?.expiresAt.getTime()).toBe(session.expiresAt.getTime());
    expect(row?.lastSeenAt.getTime()).toBe(old.getTime());
  });

  it('cookie é secure em produção e usa o prefixo __Host-', async () => {
    expect(sessionCookieName()).toBe('rj_session');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('APP_KEY', 'cHJvZC1rZXktcmVjam90YS10ZXN0LTMyLWJ5dGVzLTE=');
    vi.stubEnv('MAIL_DRIVER', 'log');
    resetEnvCache();
    expect(sessionCookieOptions(new Date()).secure).toBe(true);
    expect(sessionCookieName()).toBe('__Host-rj_session');

    // Grava e apaga pelo nome com prefixo (o cookie sem prefixo é ignorado).
    await setSessionCookie('token-de-producao', new Date(Date.now() + 60_000));
    const written = fakeRequest.cookies.get('__Host-rj_session');
    expect(written?.options).toMatchObject({ secure: true, path: '/', httpOnly: true });
    expect(written?.options).not.toHaveProperty('domain');
    expect(await readSessionToken()).toBe('token-de-producao');
    fakeRequest.cookies.set('rj_session', { name: 'rj_session', value: 'outro', options: {} });
    expect(await readSessionToken()).toBe('token-de-producao');
    await clearSessionCookie();
    expect(fakeRequest.cookies.has('__Host-rj_session')).toBe(false);
  });
});
