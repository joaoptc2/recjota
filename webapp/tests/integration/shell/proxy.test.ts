import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '@/proxy';
import { closeDb } from '@/server/db/client';
import { resetEnvCache } from '@/server/lib/env';
import {
  resetFirstAccessGate,
  shouldRedirectToFirstAccess,
} from '@/server/modules/users/first-access-gate';
import { RoleName } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

function request(path: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:3000'), { headers });
}

describe('proxy.ts: primeiro acesso, CSP e cabeçalhos', () => {
  beforeEach(async () => {
    await resetDb();
    resetFirstAccessGate();
  });

  it('com a tabela de usuários vazia, toda página vai para /primeiro-acesso (AUTH-105)', async () => {
    for (const path of ['/', '/entrar', '/painel/clientes?x=1', '/convite/abc', '/aprovar/xyz']) {
      const response = await proxy(request(path));
      expect(response.status, path).toBe(302);
      expect(response.headers.get('location'), path).toBe('http://localhost:3000/primeiro-acesso');
    }
  });

  it('o próprio fluxo, a API e os arquivos estáticos passam mesmo sem usuários', async () => {
    for (const path of [
      '/primeiro-acesso',
      '/primeiro-acesso?chave=abc',
      '/api/health',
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
