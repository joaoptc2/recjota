import { describe, expect, it } from 'vitest';
import {
  buildContentSecurityPolicy,
  isPublicTokenPath,
  PUBLIC_TOKEN_PREFIXES,
  publicTokenHeaders,
  STATIC_SECURITY_HEADERS,
} from '@/server/lib/security-headers';

/** ESPEC-FASES-2-4, A.4 e F.8.5: cabeçalhos das páginas de token e `frame-ancestors`. */
describe('cabeçalhos das páginas de token (publicTokenHeaders, frameAncestors)', () => {
  it('as páginas de token não vazam o endereço, não entram em buscador e não abrem em iframe', () => {
    expect(publicTokenHeaders()).toEqual({
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'X-Frame-Options': 'DENY',
    });
    // Imutável: quem aplica não pode mudar para todos.
    expect(Object.isFrozen(publicTokenHeaders())).toBe(true);
  });

  it("a CSP padrão segue com frame-ancestors 'self'; a das páginas de token troca por 'none'", () => {
    const base = buildContentSecurityPolicy({ nonce: 'abc', https: true });
    expect(base).toContain("frame-ancestors 'self'");
    expect(base).not.toContain("frame-ancestors 'none'");
    const token = buildContentSecurityPolicy({
      nonce: 'abc',
      https: true,
      frameAncestors: "'none'",
    });
    expect(token).toContain("frame-ancestors 'none'");
    expect(token).not.toContain("frame-ancestors 'self'");
    // O resto da política não muda.
    expect(token.replace("frame-ancestors 'none'", "frame-ancestors 'self'")).toBe(base);
  });

  it('galeria e comercial são os prefixos de token; o resto do site (e o link mágico, que tem os seus) não', () => {
    expect([...PUBLIC_TOKEN_PREFIXES]).toEqual([
      '/galeria/',
      '/orcamento/',
      '/contrato/',
      '/verificar/',
      '/pagar/',
    ]);
    expect(isPublicTokenPath('/pagar/abc')).toBe(true);
    for (const path of ['/orcamento/abc', '/contrato/abc/pdf', '/verificar/ABCD-EFGH']) {
      expect(isPublicTokenPath(path), path).toBe(true);
    }
    for (const path of ['/galeria/abc', '/galeria/s/01J0000000000000000000SEG0/midia/x/prova']) {
      expect(isPublicTokenPath(path), path).toBe(true);
    }
    for (const path of [
      '/',
      '/galerias',
      '/painel/galerias/01J',
      '/portal/galerias',
      '/galeria',
      '/api/galerias/itens/01J/prova',
    ]) {
      expect(isPublicTokenPath(path), path).toBe(false);
    }
    // Os estáticos continuam valendo para todo o resto.
    expect(STATIC_SECURITY_HEADERS['X-Content-Type-Options']).toBe('nosniff');
  });
});
