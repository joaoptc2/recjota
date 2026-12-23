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

  it('o envio de anexos (Fase 3, C3) também não passa pelo proxy, com ou sem query', () => {
    expect(source).toBe('/((?!_next/static|_next/image|api/midia/enviar|api/anexos/enviar).*)');
    expect(matches('/api/anexos/enviar')).toBe(false);
    // A query não entra no pathname que o Next compara; o caminho continua fora.
    expect(matches('/api/anexos/enviar?alvo=quote_acceptance&id=01J0000000000000000000000A')).toBe(
      false,
    );
  });

  it('a entrega do anexo e as páginas comerciais com token continuam passando', () => {
    for (const pathname of [
      '/api/comercial/aceites/01J0000000000000000000000A/anexo',
      '/orcamento/abc.def',
      '/contrato/abc.def',
      '/verificar/3F2A-91C0-7B1E-0000',
      '/api/anexos',
    ]) {
      expect(matches(pathname), pathname).toBe(true);
    }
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
