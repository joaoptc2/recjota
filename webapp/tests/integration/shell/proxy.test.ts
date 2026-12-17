import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '@/proxy';
import { createSession, SESSION_COOKIE, SESSION_TOUCH_INTERVAL_MS } from '@/server/auth/session';
import { closeDb, getDb } from '@/server/db/client';
import { sessions, users } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import {
  resetFirstAccessGate,
  shouldRedirectToFirstAccess,
} from '@/server/modules/users/first-access-gate';
import { RoleName } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

const DAY = 24 * 60 * 60 * 1000;

function request(path: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:3000'), { headers });
}

describe('proxy.ts: primeiro acesso, CSP e cabeçalhos', () => {
  beforeEach(async () => {
    await resetDb();
    resetFirstAccessGate();
  });

  it('com a tabela de usuários vazia, toda página vai para /primeiro-acesso, com os cabeçalhos de segurança no redirecionamento (AUTH-105, CLIENTES-285)', async () => {
    for (const path of ['/', '/entrar', '/painel/clientes?x=1', '/convite/abc', '/aprovar/xyz']) {
      const response = await proxy(request(path));
      expect(response.status, path).toBe(302);
      expect(response.headers.get('location'), path).toBe('http://localhost:3000/primeiro-acesso');
      // O redirecionamento também leva os cabeçalhos de segurança (no Laravel, o do
      // instalador saía sem eles; CLIENTES-285).
      expect(response.headers.get('content-security-policy'), path).toMatch(
        /^default-src 'self';.*script-src 'self' 'nonce-[^']+' 'strict-dynamic'/,
      );
      expect(response.headers.get('x-frame-options'), path).toBe('SAMEORIGIN');
      expect(response.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(response.headers.get('referrer-policy'), path).toBe('strict-origin-when-cross-origin');
      expect(response.headers.get('strict-transport-security'), path).toBeNull();
    }
    const https = await proxy(request('/painel', { 'x-forwarded-proto': 'https' }));
    expect(https.status).toBe(302);
    expect(https.headers.get('strict-transport-security')).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(https.headers.get('content-security-policy')).toContain('upgrade-insecure-requests');
  });

  it('o próprio fluxo, a API e os arquivos estáticos passam mesmo sem usuários', async () => {
    for (const path of [
      '/primeiro-acesso',
      '/primeiro-acesso?chave=abc',
      '/api/health',
      '/api/health/live',
      '/manifest.webmanifest',
      '/sw.js',
    ]) {
      const response = await proxy(request(path));
      expect(response.status, path).toBe(200);
      expect(response.headers.get('location'), path).toBeNull();
    }
  });

  it('existindo usuário, não redireciona e guarda o resultado (sem consultar de novo)', async () => {
    await createUser({ role: RoleName.Owner });
    expect(await shouldRedirectToFirstAccess()).toBe(false);
    // Mesmo que a tabela esvazie, o processo já sabe que o proprietário existe.
    await resetDb();
    expect(await shouldRedirectToFirstAccess()).toBe(false);
    resetFirstAccessGate();
    expect(await shouldRedirectToFirstAccess()).toBe(true);
  });

  it('banco fora do ar: não redireciona (fluxo fechado, AUTH-104) e tenta de novo depois', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://postgres@127.0.0.1:1/nao_existe');
    resetEnvCache();
    await closeDb();
    try {
      expect(await shouldRedirectToFirstAccess()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
      await closeDb();
    }
    expect(await shouldRedirectToFirstAccess()).toBe(true);
  });

  it('aplica CSP com nonce novo, repassa o nonce e o caminho para a renderização', async () => {
    await createUser({ role: RoleName.Owner });
    const first = await proxy(request('/painel/clientes?pagina=2'));
    const second = await proxy(request('/painel/clientes'));
    const csp = first.headers.get('content-security-policy') ?? '';
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeDefined();
    expect(csp).toContain("'strict-dynamic'");
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(second.headers.get('content-security-policy')).not.toContain(`'nonce-${nonce}'`);
    // NextResponse.next({ request: { headers } }) repassa os cabeçalhos com este prefixo.
    expect(first.headers.get('x-middleware-request-x-nonce')).toBe(nonce);
    expect(first.headers.get('x-middleware-request-x-request-path')).toBe(
      '/painel/clientes?pagina=2',
    );
    expect(first.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(first.headers.get('x-content-type-options')).toBe('nosniff');
    expect(first.headers.get('strict-transport-security')).toBeNull();
  });

  it('atrás do Caddy em HTTPS: HSTS e upgrade-insecure-requests', async () => {
    await createUser({ role: RoleName.Owner });
    const response = await proxy(request('/entrar', { 'x-forwarded-proto': 'https' }));
    expect(response.headers.get('strict-transport-security')).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(response.headers.get('content-security-policy')).toContain('upgrade-insecure-requests');
  });
});

describe('proxy.ts: renovação da sessão junto com o cookie (seção 4.1, PUSH-SESSAO-COOKIE)', () => {
  beforeEach(async () => {
    await resetDb();
    resetFirstAccessGate();
  });

  async function sessionRow(id: number) {
    const [row] = await getDb().select().from(sessions).where(eq(sessions.id, id));
    return row;
  }

  it('GET de uma página com a renovação vencida: renova o banco e regrava o cookie com a mesma validade', async () => {
    const user = await createUser({ role: RoleName.ClientViewer });
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    const { token, session } = await createSession(user.id, {}, { now: old });

    const response = await proxy(
      request('/portal', { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` }),
    );
    expect(response.status).toBe(200);
    const row = await sessionRow(session.id);
    expect(row?.expiresAt.getTime()).toBeGreaterThan(session.expiresAt.getTime());
    const cookie = response.cookies.get(SESSION_COOKIE);
    expect(cookie?.value).toBe(token);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' });
    expect(new Date(cookie?.expires ?? 0).getTime()).toBe(row?.expiresAt.getTime());

    // Dentro dos 15 minutos seguintes: nem banco nem cookie (no máximo uma escrita a cada 15 min).
    const again = await proxy(
      request('/portal/aprovacoes', { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` }),
    );
    expect(again.cookies.get(SESSION_COOKIE)).toBeUndefined();
    expect((await sessionRow(session.id))?.expiresAt.getTime()).toBe(row?.expiresAt.getTime());
  });

  it('arquivo de public/ (manifest, sw.js, ícone) e API: sem Set-Cookie e sem renovar (resposta com cache público)', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    const { token, session } = await createSession(user.id, {}, { now: old });
    for (const path of ['/manifest.webmanifest', '/sw.js', '/icons/icon-192.png', '/api/health']) {
      const response = await proxy(
        request(path, { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` }),
      );
      expect(response.cookies.get(SESSION_COOKIE), path).toBeUndefined();
      expect(response.headers.get('set-cookie'), path).toBeNull();
    }
    expect((await sessionRow(session.id))?.expiresAt.getTime()).toBe(session.expiresAt.getTime());
  });

  it('POST (Server Action) fica com o getSessionState, que regrava o cookie ele mesmo: o proxy não toca', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    const { token, session } = await createSession(user.id, {}, { now: old });
    const response = await proxy(
      new NextRequest(new URL('/painel', 'http://localhost:3000'), {
        method: 'POST',
        headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` },
      }),
    );
    expect(response.cookies.get(SESSION_COOKIE)).toBeUndefined();
    expect((await sessionRow(session.id))?.expiresAt.getTime()).toBe(session.expiresAt.getTime());
  });

  it('sessão vencida, de conta desativada ou de usuário excluído: nada renovado e nada apagado (o aviso fica para a página)', async () => {
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    const inactive = await createUser({ role: RoleName.Gestor });
    const deleted = await createUser({ role: RoleName.Gestor });
    const expiredUser = await createUser({ role: RoleName.Gestor });
    const a = await createSession(inactive.id, {}, { now: old });
    const b = await createSession(deleted.id, {}, { now: old });
    const c = await createSession(expiredUser.id, {}, { now: new Date(Date.now() - 40 * DAY) });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, inactive.id));
    await getDb().update(users).set({ deletedAt: new Date() }).where(eq(users.id, deleted.id));
    for (const { token, session } of [a, b, c]) {
      const response = await proxy(
        request('/painel', { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` }),
      );
      expect(response.cookies.get(SESSION_COOKIE)).toBeUndefined();
      expect((await sessionRow(session.id))?.expiresAt.getTime()).toBe(session.expiresAt.getTime());
    }
    // Sem cookie, ou com lixo: nada.
    expect((await proxy(request('/painel'))).cookies.get(SESSION_COOKIE)).toBeUndefined();
    expect(
      (await proxy(request('/painel', { cookie: `${SESSION_COOKIE}=lixo` }))).cookies.get(
        SESSION_COOKIE,
      ),
    ).toBeUndefined();
  });
});
