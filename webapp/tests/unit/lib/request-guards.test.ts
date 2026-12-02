import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '@/server/lib/errors';
import { assertSameOrigin, isSameOrigin } from '@/server/lib/request-guards';

const APP = 'https://app.agencia.test';

function request(method: string, headers: Record<string, string>): Request {
  return new Request(`${APP}/api/midia/upload`, { method, headers });
}

describe('assertSameOrigin (CSRF dos route handlers)', () => {
  it('aceita POST com Origin igual à de APP_URL', () => {
    expect(() => assertSameOrigin(request('POST', { origin: APP }), APP)).not.toThrow();
  });

  it('recusa Origin de subdomínio irmão, de outro site ou com outro esquema/porta', () => {
    for (const origin of [
      'https://www.agencia.test',
      'https://evil.test',
      'http://app.agencia.test',
      'https://app.agencia.test:8443',
      'null',
    ]) {
      const error = (() => {
        try {
          assertSameOrigin(request('POST', { origin }), APP);
        } catch (e) {
          return e;
        }
        return null;
      })();
      expect(error, origin).toBeInstanceOf(ForbiddenError);
      expect((error as ForbiddenError).status).toBe(403);
    }
  });

  it('sem Origin, usa Sec-Fetch-Site; sem nenhum dos dois, recusa', () => {
    expect(isSameOrigin(request('POST', { 'sec-fetch-site': 'same-origin' }), APP)).toBe(true);
    expect(isSameOrigin(request('POST', { 'sec-fetch-site': 'same-site' }), APP)).toBe(false);
    expect(isSameOrigin(request('POST', { 'sec-fetch-site': 'cross-site' }), APP)).toBe(false);
    expect(isSameOrigin(request('POST', {}), APP)).toBe(false);
    expect(() => assertSameOrigin(request('DELETE', {}), APP)).toThrow(ForbiddenError);
  });

  it('métodos seguros (GET, HEAD) passam sem checagem', () => {
    expect(() =>
      assertSameOrigin(request('GET', { origin: 'https://evil.test' }), APP),
    ).not.toThrow();
    expect(() => assertSameOrigin(request('HEAD', {}), APP)).not.toThrow();
  });

  it('usa APP_URL do ambiente quando não informado (testes: http://localhost:3000)', () => {
    expect(isSameOrigin(request('POST', { origin: 'http://localhost:3000' }))).toBe(true);
    expect(isSameOrigin(request('POST', { origin: 'http://localhost:3001' }))).toBe(false);
  });
});
