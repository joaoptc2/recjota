import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('proxy.ts: domínio do site (SITE_HOSTS, ARQUITETURA §33, passo S0)', () => {
  const APP_URL = 'https://app.exemplo.com.br';
  const SITE = 'exemplo.com.br';

  beforeEach(async () => {
    await resetDb();
    resetFirstAccessGate();
    vi.stubEnv('APP_URL', APP_URL);
    vi.stubEnv('SITE_HOSTS', ' exemplo.com.br, WWW.exemplo.com.br app.exemplo.com.br');
    resetEnvCache();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  function siteRequest(
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): NextRequest {
    return new NextRequest(new URL(path, 'http://localhost:3000'), {
      method: init.method ?? 'GET',
      headers: { host: SITE, ...init.headers },
      ...(init.body === undefined ? {} : { body: init.body }),
    });
  }

  function expectSecurityHeaders(response: Response, label: string) {
    expect(response.headers.get('content-security-policy'), label).toMatch(
      /^default-src 'self';.*script-src 'self' 'nonce-[^']+' 'strict-dynamic'/,
    );
    expect(response.headers.get('x-frame-options'), label).toBe('SAMEORIGIN');
    expect(response.headers.get('x-content-type-options'), label).toBe('nosniff');
  }

  it('com a tabela de usuários vazia, a raiz do site é reescrita para /site (sem 302 para /primeiro-acesso)', async () => {
    expect(await shouldRedirectToFirstAccess()).toBe(true);
    resetFirstAccessGate();
    for (const host of [SITE, 'www.exemplo.com.br', 'WWW.EXEMPLO.COM.BR:443']) {
      const response = await proxy(siteRequest('/', { headers: { host } }));
      expect(response.status, host).toBe(200);
      expect(response.headers.get('location'), host).toBeNull();
      expect(response.headers.get('x-middleware-rewrite'), host).toBe('http://localhost:3000/site');
      expect(response.headers.get('set-cookie'), host).toBeNull();
      expectSecurityHeaders(response, host);
    }
  });

  it('GET /entrar no domínio do site: 308 para o mesmo caminho e query no APP_URL, no-store, com CSP e sem Set-Cookie (mesmo com o banco vazio)', async () => {
    const response = await proxy(siteRequest('/entrar?voltar=%2Fpainel'));
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(`${APP_URL}/entrar?voltar=%2Fpainel`);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    expectSecurityHeaders(response, '/entrar');
    expect(response.headers.get('strict-transport-security')).toBeNull();

    // Atrás do Caddy em HTTPS: HSTS também no 308.
    const https = await proxy(
      siteRequest('/painel/clientes', { headers: { 'x-forwarded-proto': 'https' } }),
    );
    expect(https.status).toBe(308);
    expect(https.headers.get('location')).toBe(`${APP_URL}/painel/clientes`);
    expect(https.headers.get('strict-transport-security')).toBe(
      'max-age=31536000; includeSubDomains',
    );
  });

  it('todo caminho fora da raiz e dos arquivos vai para o APP_URL: painel, portal, links por token, API e mídia', async () => {
    await createUser({ role: RoleName.Owner });
    for (const path of [
      '/painel',
      '/portal/aprovacoes?status=pendente',
      '/aprovar/abc123',
      '/aprovar/lote/abc123',
      '/galeria/abc123',
      '/convite/abc123',
      '/primeiro-acesso?chave=abc',
      '/api/health',
      '/m/abc.jpg',
      '/site/outra',
    ]) {
      const response = await proxy(siteRequest(path));
      expect(response.status, path).toBe(308);
      expect(response.headers.get('location'), path).toBe(`${APP_URL}${path}`);
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
  });

  it('POST /entrar (envio do formulário ou Server Action) recebe 308: o navegador repete o envio no APP_URL', async () => {
    await createUser({ role: RoleName.Owner });
    const response = await proxy(
      siteRequest('/entrar', {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=UTF-8', 'next-action': '7f00aa' },
        body: '["x"]',
      }),
    );
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(`${APP_URL}/entrar`);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('/site no domínio do site: 308 para a raiz no mesmo domínio (não no APP_URL)', async () => {
    const response = await proxy(siteRequest('/site'));
    expect(response.status).toBe(308);
    const location = new URL(response.headers.get('location') ?? '');
    // A origem é a do próprio servidor (o Next devolve o Location relativo, "/").
    expect(location.origin).toBe('http://localhost:3000');
    expect(location.pathname).toBe('/');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expectSecurityHeaders(response, '/site');
  });

  it('o service worker, o manifesto, os ícones e o robots.txt respondem no domínio do site', async () => {
    for (const path of [
      '/sw.js',
      '/manifest.webmanifest',
      '/icons/icon-192.png',
      '/robots.txt',
      '/sitemap.xml',
      '/favicon.ico',
    ]) {
      const response = await proxy(siteRequest(path));
      expect(response.status, path).toBe(200);
      expect(response.headers.get('location'), path).toBeNull();
      expect(response.headers.get('x-middleware-next'), path).toBe('1');
      expect(response.headers.get('x-middleware-rewrite'), path).toBeNull();
      expectSecurityHeaders(response, path);
    }
  });

  it('com o cookie de sessão no domínio do site: nada renovado e nenhum Set-Cookie (raiz, 308 e arquivos)', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    const { token, session } = await createSession(user.id, {}, { now: old });
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
    for (const path of ['/', '/painel', '/entrar', '/site', '/sw.js']) {
      const response = await proxy(siteRequest(path, { headers: { cookie } }));
      expect(response.cookies.get(SESSION_COOKIE), path).toBeUndefined();
      expect(response.headers.get('set-cookie'), path).toBeNull();
    }
    const [row] = await getDb().select().from(sessions).where(eq(sessions.id, session.id));
    expect(row?.expiresAt.getTime()).toBe(session.expiresAt.getTime());

    // No domínio do painel a mesma sessão é renovada (o fluxo de sempre).
    const panel = await proxy(
      siteRequest('/painel', { headers: { cookie, host: 'app.exemplo.com.br' } }),
    );
    expect(panel.cookies.get(SESSION_COOKIE)?.value).toBe(token);
  });

  it('o host do APP_URL segue o fluxo normal mesmo se estiver em SITE_HOSTS (sem laço de 308)', async () => {
    const host = 'APP.exemplo.com.br:443';
    // Banco vazio: o primeiro acesso de sempre.
    const empty = await proxy(siteRequest('/', { headers: { host } }));
    expect(empty.status).toBe(302);
    expect(empty.headers.get('location')).toBe('http://localhost:3000/primeiro-acesso');

    await createUser({ role: RoleName.Owner });
    resetFirstAccessGate();
    for (const path of ['/', '/entrar', '/site']) {
      const response = await proxy(siteRequest(path, { headers: { host } }));
      expect(response.status, path).toBe(200);
      expect(response.headers.get('location'), path).toBeNull();
      expect(response.headers.get('x-middleware-rewrite'), path).toBeNull();
      expect(response.headers.get('x-middleware-next'), path).toBe('1');
    }
  });

  it('com SITE_HOSTS vazio nenhum domínio é site: a raiz segue o fluxo do painel', async () => {
    vi.stubEnv('SITE_HOSTS', '');
    resetEnvCache();
    await createUser({ role: RoleName.Owner });
    const response = await proxy(siteRequest('/entrar'));
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-next')).toBe('1');
    const root = await proxy(siteRequest('/'));
    expect(root.headers.get('x-middleware-rewrite')).toBeNull();
  });
});

describe('proxy.ts: páginas de token (PUBLIC_TOKEN_PREFIXES, ESPEC-FASES-2-4 A.4, passo G5)', () => {
  const GALLERY_PATHS = [
    '/galeria/AbCdEfGhIjKlMnOpQrStUvWxYz012345',
    '/galeria/s/01J00000000000000000000000/midia/01J00000000000000000000001/prova',
    '/galeria/s/01J00000000000000000000000/baixar/01J00000000000000000000001',
  ];

  beforeEach(async () => {
    await resetDb();
    resetFirstAccessGate();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  function expectTokenHeaders(response: Response, label: string) {
    expect(response.headers.get('referrer-policy'), label).toBe('no-referrer');
    expect(response.headers.get('x-robots-tag'), label).toBe('noindex, nofollow, noarchive');
    expect(response.headers.get('x-frame-options'), label).toBe('DENY');
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp, label).toContain("frame-ancestors 'none'");
    expect(csp, label).not.toContain("frame-ancestors 'self'");
    // Os outros fixos continuam.
    expect(response.headers.get('x-content-type-options'), label).toBe('nosniff');
  }

  it('a página e a mídia da galeria saem com no-referrer, X-Robots-Tag, DENY e frame-ancestors none; o resto do site não muda', async () => {
    await createUser({ role: RoleName.Owner });
    for (const path of GALLERY_PATHS) {
      const response = await proxy(request(path));
      expect(response.status, path).toBe(200);
      expectTokenHeaders(response, path);
    }
    for (const path of ['/painel/galerias', '/portal/galerias', '/aprovar/abc', '/galerias']) {
      const response = await proxy(request(path));
      expect(response.headers.get('referrer-policy'), path).toBe('strict-origin-when-cross-origin');
      expect(response.headers.get('x-frame-options'), path).toBe('SAMEORIGIN');
      expect(response.headers.get('x-robots-tag'), path).toBeNull();
      expect(response.headers.get('content-security-policy'), path).toContain(
        "frame-ancestors 'self'",
      );
    }
  });

  it('o link de cobrança e o arquivo dele (/pagar/, passo F4-6) também; o portal e /pagar sem token não', async () => {
    await createUser({ role: RoleName.Owner });
    for (const path of [
      '/pagar/AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      '/pagar/AbCdEfGhIjKlMnOpQrStUvWxYz012345/arquivo/01J00000000000000000000001',
    ]) {
      const response = await proxy(request(path));
      expect(response.status, path).toBe(200);
      expectTokenHeaders(response, path);
    }
    for (const path of [
      '/portal/pagamentos',
      '/portal/pagamentos/01J00000000000000000000001',
      '/pagar',
    ]) {
      const response = await proxy(request(path));
      expect(response.headers.get('referrer-policy'), path).toBe('strict-origin-when-cross-origin');
      expect(response.headers.get('x-robots-tag'), path).toBeNull();
    }
  });

  it('também no redirecionamento para o primeiro acesso (banco vazio): o token não vaza pelo Referer', async () => {
    const response = await proxy(request(GALLERY_PATHS[0] ?? '/galeria/x'));
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get('location') ?? '').pathname).toBe('/primeiro-acesso');
    expectTokenHeaders(response, 'primeiro acesso');
  });

  it('também no 308 do domínio do site para o APP_URL', async () => {
    vi.stubEnv('APP_URL', 'https://app.exemplo.com.br');
    vi.stubEnv('SITE_HOSTS', 'exemplo.com.br');
    resetEnvCache();
    const path = GALLERY_PATHS[0] ?? '/galeria/x';
    const response = await proxy(
      new NextRequest(new URL(path, 'http://localhost:3000'), {
        headers: { host: 'exemplo.com.br' },
      }),
    );
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(`https://app.exemplo.com.br${path}`);
    expectTokenHeaders(response, '308');
  });

  it('com o cookie de sessão da agência: a página de token não renova a sessão nem regrava o cookie', async () => {
    const user = await createUser({ role: RoleName.Gestor });
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    const { token, session } = await createSession(user.id, {}, { now: old });
    for (const path of GALLERY_PATHS) {
      const response = await proxy(
        request(path, { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` }),
      );
      expect(response.cookies.get(SESSION_COOKIE), path).toBeUndefined();
      expect(response.headers.get('set-cookie'), path).toBeNull();
    }
    const [row] = await getDb().select().from(sessions).where(eq(sessions.id, session.id));
    expect(row?.expiresAt.getTime()).toBe(session.expiresAt.getTime());
    // Controle: a mesma sessão numa página do painel é renovada.
    const control = await proxy(
      request('/painel', { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` }),
    );
    expect(control.cookies.get(SESSION_COOKIE)?.value).toBe(token);
  });

  it('as páginas do comercial (orçamento, contrato, verificação; passo C2) saem com os mesmos cabeçalhos e sem renovar a sessão', async () => {
    const user = await createUser({ role: RoleName.Owner });
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    const { token } = await createSession(user.id, {}, { now: old });
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
    for (const path of [
      '/orcamento/AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      '/orcamento/AbCdEfGhIjKlMnOpQrStUvWxYz012345/pdf',
      '/contrato/AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      '/verificar/ABCD-EFGH-JKMN-PQRS',
    ]) {
      const response = await proxy(request(path, { cookie }));
      expect(response.status, path).toBe(200);
      expectTokenHeaders(response, path);
      expect(response.headers.get('set-cookie'), path).toBeNull();
    }
    for (const path of ['/verificar', '/painel/comercial', '/portal/contratos']) {
      const response = await proxy(request(path));
      expect(response.headers.get('x-frame-options'), path).toBe('SAMEORIGIN');
      expect(response.headers.get('x-robots-tag'), path).toBeNull();
    }
  });

  it('percent-encoding inválido no caminho (C16, C15-04): 307 para um token inexistente, com os cabeçalhos do token, no-store e sem renovar a sessão; caminho válido segue sem redirecionar', async () => {
    const user = await createUser({ role: RoleName.Owner });
    const old = new Date(Date.now() - SESSION_TOUCH_INTERVAL_MS - 60_000);
    const { token } = await createSession(user.id, {}, { now: old });
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
    for (const [path, rewritten] of [
      ['/orcamento/%E0%A4%A', '/orcamento/_invalido'],
      ['/orcamento/%E0%A4%A/pdf', '/orcamento/_invalido/pdf'],
      ['/contrato/%E0%A4%A/pdf', '/contrato/_invalido/pdf'],
      ['/verificar/abc%E0%A4%A', '/verificar/_invalido'],
      ['/verificar/%C0%AF', '/verificar/_invalido'],
      ['/galeria/%E0%A4%A', '/galeria/_invalido'],
      [
        '/pagar/%C0%AF/arquivo/01J00000000000000000000001',
        '/pagar/_invalido/arquivo/01J00000000000000000000001',
      ],
    ] as const) {
      const response = await proxy(request(path, { cookie }));
      expect(response.status, path).toBe(307);
      expect(response.headers.get('location'), path).toBe(`http://localhost:3000${rewritten}`);
      expect(response.headers.get('x-middleware-rewrite'), path).toBeNull();
      expect(response.headers.get('cache-control'), path).toBe('no-store');
      expectTokenHeaders(response, path);
      expect(response.headers.get('set-cookie'), path).toBeNull();
    }
    // Fora dos prefixos de token também (o link de aprovação, o painel): 404 da rota, não 500.
    const approval = await proxy(request('/aprovar/%E0%A4%A?x=1'));
    expect(approval.status).toBe(307);
    expect(approval.headers.get('location')).toBe('http://localhost:3000/aprovar/_invalido?x=1');
    expect(approval.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    // Percent-encoding válido (inclusive `%25`) segue sem redirecionar.
    for (const path of ['/orcamento/%25', '/verificar/ABCD-EFGH-JKMN-PQRS', '/galeria/a%20b']) {
      const response = await proxy(request(path));
      expect(response.status, path).toBe(200);
      expect(response.headers.get('location'), path).toBeNull();
      expect(response.headers.get('x-middleware-next'), path).toBe('1');
    }
  });
});
