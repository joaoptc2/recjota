import { describe, expect, it } from 'vitest';
import { loginThrottleKey, rateLimitIp } from '@/server/auth/rate-limit';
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

describe('IP nas chaves de limite (rateLimitIp)', () => {
  it('IPv4 fica como está; IPv6 vira o prefixo /64', () => {
    expect(rateLimitIp('203.0.113.9')).toBe('203.0.113.9');
    expect(rateLimitIp('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    // Endereços diferentes do mesmo /64 caem na mesma chave.
    expect(rateLimitIp('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(rateLimitIp('2001:0db8:0001:0002:ffff::9')).toBe('2001:db8:1:2::/64');
    expect(rateLimitIp('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(rateLimitIp('[2001:db8:1:2::5]')).toBe('2001:db8:1:2::/64');
    expect(rateLimitIp('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(rateLimitIp('::1')).toBe('0:0:0:0::/64');
  });

  it('IPv4 mapeado em IPv6 vira o IPv4; lixo e "local" ficam como estão', () => {
    expect(rateLimitIp('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(rateLimitIp('::ffff:c633:6407')).toBe('198.51.100.7');
    expect(rateLimitIp('local')).toBe('local');
    expect(rateLimitIp('1:2:3')).toBe('1:2:3');
  });

  it('a chave do login usa o /64', () => {
    expect(loginThrottleKey('a@x.test', '2001:db8:1:2::1')).toBe(
      loginThrottleKey('a@x.test', '2001:db8:1:2:ffff:ffff:ffff:ffff'),
    );
  });
});
