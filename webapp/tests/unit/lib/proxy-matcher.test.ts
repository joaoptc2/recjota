import { describe, expect, it } from 'vitest';
import { config } from '@/proxy';

/**
 * O proxy guarda em memória o corpo de toda requisição que passa por ele (até
 * `proxyClientMaxBodySize`) e corta o resto em silêncio. O envio de mídia (até
 * 100 MB, em stream para o disco) precisa ficar fora do matcher; as páginas,
 * a entrega de mídia e a ponte /m continuam passando (CSP e cabeçalhos).
 */
describe('matcher do src/proxy.ts', () => {
  const source = config.matcher[0]?.source ?? '';
  const matches = (pathname: string) => new RegExp(`^${source}$`).test(pathname);

  it('o envio de mídia não passa pelo proxy', () => {
    expect(matches('/api/midia/enviar')).toBe(false);
  });

  it('páginas, entrega autenticada, ponte pública e a logo continuam passando', () => {
    for (const pathname of [
      '/painel/biblioteca',
      '/api/midia/01J0000000000000000000000A/miniatura',
      '/m/abc.def.jpg',
      '/api/clientes/01J0000000000000000000000A/logo',
      '/',
    ]) {
      expect(matches(pathname), pathname).toBe(true);
    }
    expect(matches('/_next/static/chunk.js')).toBe(false);
  });
});
