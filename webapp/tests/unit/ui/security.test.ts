import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CONTENT, errorDetail } from '@/components/errors/error-content';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { throwAsHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import {
  buildContentSecurityPolicy,
  generateNonce,
  isHttpsRequest,
  STATIC_SECURITY_HEADERS,
} from '@/server/lib/security-headers';

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

describe('CSP com nonce (docs/ARQUITETURA.md, seção 10)', () => {
  it('script-src com nonce e strict-dynamic, sem unsafe-inline nem unsafe-eval em produção', () => {
    const csp = directives(buildContentSecurityPolicy({ nonce: 'abc123==', https: false }));
    expect(csp.get('script-src')).toEqual([
      "'self'",
      "'nonce-abc123=='",
      "'strict-dynamic'",
      'https://apis.google.com',
      'https://accounts.google.com',
    ]);
    expect(csp.get('script-src')).not.toContain("'unsafe-inline'");
    expect(csp.get('script-src')).not.toContain("'unsafe-eval'");
  });

  it('mantém as demais diretivas do Laravel (AUTH-098) e libera SW e manifesto do próprio site', () => {
    const csp = directives(buildContentSecurityPolicy({ nonce: 'n', https: false }));
    expect(csp.get('default-src')).toEqual(["'self'"]);
    expect(csp.get('object-src')).toEqual(["'none'"]);
    expect(csp.get('frame-ancestors')).toEqual(["'self'"]);
    expect(csp.get('img-src')).toEqual(["'self'", 'data:', 'blob:', 'https:']);
    expect(csp.get('frame-src')).toContain('https://docs.google.com');
    expect(csp.get('form-action')).toEqual([
      "'self'",
      'https://accounts.google.com',
      'https://login.microsoftonline.com',
      'https://www.instagram.com',
      'https://api.instagram.com',
    ]);
    expect(csp.get('worker-src')).toEqual(["'self'"]);
    expect(csp.get('manifest-src')).toEqual(["'self'"]);
  });

  it('Google Picker e provedores OAuth: exatamente os hosts do Laravel em script, connect, frame e form-action (CLIENTES-180)', () => {
    const csp = directives(buildContentSecurityPolicy({ nonce: 'n', https: false }));
    // Os mesmos de app/Http/Middleware/SecurityHeaders.php: nem um host a mais, nem a menos.
    expect(csp.get('script-src')?.filter((value) => value.startsWith('https://'))).toEqual([
      'https://apis.google.com',
      'https://accounts.google.com',
    ]);
    expect(csp.get('connect-src')).toEqual([
      "'self'",
      'https://apis.google.com',
      'https://www.googleapis.com',
      'https://accounts.google.com',
      'https://docs.google.com',
    ]);
    expect(csp.get('frame-src')).toEqual([
      "'self'",
      'https://docs.google.com',
      'https://accounts.google.com',
      'https://content.googleapis.com',
      'https://apis.google.com',
    ]);
    expect(csp.get('form-action')).toEqual([
      "'self'",
      'https://accounts.google.com',
      'https://login.microsoftonline.com',
      'https://www.instagram.com',
      'https://api.instagram.com',
    ]);
  });

  it('upgrade-insecure-requests só em HTTPS; unsafe-eval só em desenvolvimento', () => {
    expect(buildContentSecurityPolicy({ nonce: 'n', https: false })).not.toContain(
      'upgrade-insecure-requests',
    );
    expect(buildContentSecurityPolicy({ nonce: 'n', https: true })).toMatch(
      /; upgrade-insecure-requests$/,
    );
    expect(
      directives(buildContentSecurityPolicy({ nonce: 'n', https: false, development: true })).get(
        'script-src',
      ),
    ).toContain("'unsafe-eval'");
  });

  it('nonce novo e imprevisível a cada requisição', () => {
    const nonces = new Set(Array.from({ length: 50 }, () => generateNonce()));
    expect(nonces.size).toBe(50);
    for (const nonce of nonces) {
      expect(Buffer.from(nonce, 'base64')).toHaveLength(16);
    }
  });

  it('HTTPS pelo X-Forwarded-Proto do Caddy, senão pelo protocolo da URL', () => {
    expect(isHttpsRequest('http:', 'https')).toBe(true);
    expect(isHttpsRequest('http:', 'https, http')).toBe(true);
    expect(isHttpsRequest('https:', 'http')).toBe(false);
    expect(isHttpsRequest('https:', null)).toBe(true);
    expect(isHttpsRequest('http:', null)).toBe(false);
  });

  it('cabeçalhos fixos iguais aos do SecurityHeaders do Laravel (AUTH-097)', () => {
    expect(STATIC_SECURITY_HEADERS).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Permitted-Cross-Domain-Policies': 'none',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    });
  });
});

describe('erros de domínio viram páginas de erro', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function digestOf(fn: () => unknown): string | undefined {
    try {
      fn();
    } catch (error) {
      return (error as { digest?: string }).digest ?? (error as Error).message;
    }
    return undefined;
  }

  it('ForbiddenError → forbidden() (403) e NotFoundError → notFound() (404)', async () => {
    // O next.config.ts liga experimental.authInterrupts, que define esta variável no build.
    vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
    expect(digestOf(() => throwAsHttpInterrupt(new ForbiddenError('negado')))).toBe(
      'NEXT_HTTP_ERROR_FALLBACK;403',
    );
    expect(digestOf(() => throwAsHttpInterrupt(new NotFoundError('sumiu')))).toBe(
      'NEXT_HTTP_ERROR_FALLBACK;404',
    );
    await expect(withPageErrors(async () => 'ok')).resolves.toBe('ok');
    await expect(
      withPageErrors(async () => {
        throw new ForbiddenError('negado');
      }),
    ).rejects.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;403' });
  });

  it('outros erros sobem sem mudança (página 500)', async () => {
    const boom = new Error('falhou');
    await expect(
      withPageErrors(async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });

  it('textos das páginas de erro do Laravel e o "Detalhe" sem mensagens genéricas', () => {
    expect(ERROR_CONTENT[403].title).toBe('Você não tem acesso a isto');
    expect(ERROR_CONTENT[404].whatToDo).toContain('Confira o link que você recebeu.');
    expect(ERROR_CONTENT[429].title).toBe('Muitas tentativas em pouco tempo');
    expect(errorDetail('This action is unauthorized.')).toBeNull();
    expect(errorDetail('Forbidden')).toBeNull();
    expect(errorDetail('  ')).toBeNull();
    expect(errorDetail(undefined)).toBeNull();
    expect(errorDetail('Este backup não existe mais no servidor.')).toBe(
      'Este backup não existe mais no servidor.',
    );
  });
});
