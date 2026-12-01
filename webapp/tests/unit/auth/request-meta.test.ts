import { describe, expect, it } from 'vitest';
import { loginThrottleKey } from '@/server/auth/rate-limit';
import { clientIpFromHeaders, requestMetaFromHeaders } from '@/server/auth/request-meta';

describe('IP da requisição (atrás do Caddy)', () => {
  it('usa o último X-Forwarded-For (o que o proxy acrescentou), não o que o navegador mandou', () => {
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }))).toBe(
      '203.0.113.9',
    );
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': '2001:db8::1' }))).toBe(
      '2001:db8::1',
    );
  });

  it('sem cabeçalho de proxy usa X-Real-IP ou "local"; lixo é ignorado', () => {
    expect(clientIpFromHeaders(new Headers({ 'x-real-ip': '198.51.100.3' }))).toBe('198.51.100.3');
    expect(clientIpFromHeaders(new Headers())).toBe('local');
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': '<script>' }))).toBe('local');
  });

  it('navegador truncado e chave do limite de login sem maiúsculas nem acentos', () => {
    const meta = requestMetaFromHeaders(new Headers({ 'user-agent': 'x'.repeat(900) }));
    expect(meta.userAgent).toHaveLength(500);
    expect(loginThrottleKey(' Ána@X.test ', '1.2.3.4')).toBe('ana@x.test|1.2.3.4');
  });
});
