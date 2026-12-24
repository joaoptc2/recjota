import { describe, expect, it } from 'vitest';
import { MALFORMED_SEGMENT, pathWithoutMalformedEncoding } from '@/shared/rules/malformed-path';

/** Percent-encoding inválido no caminho (C16, achado C15-04): só o trecho que não decodifica muda. */
describe('pathWithoutMalformedEncoding', () => {
  it('troca só o trecho que não decodifica, em qualquer posição', () => {
    expect(pathWithoutMalformedEncoding('/orcamento/%E0%A4%A')).toBe(
      `/orcamento/${MALFORMED_SEGMENT}`,
    );
    expect(pathWithoutMalformedEncoding('/contrato/%E0%A4%A/pdf')).toBe(
      `/contrato/${MALFORMED_SEGMENT}/pdf`,
    );
    expect(pathWithoutMalformedEncoding('/verificar/%C0%AF')).toBe(
      `/verificar/${MALFORMED_SEGMENT}`,
    );
    expect(pathWithoutMalformedEncoding('/verificar/abc%')).toBe(`/verificar/${MALFORMED_SEGMENT}`);
    expect(pathWithoutMalformedEncoding('/galeria/s/%ZZ/midia/%E0/prova')).toBe(
      `/galeria/s/${MALFORMED_SEGMENT}/midia/${MALFORMED_SEGMENT}/prova`,
    );
  });

  it('caminho sem %, com encoding válido ou com %25 fica como está (null)', () => {
    for (const path of [
      '/',
      '/orcamento/AbCdEf',
      '/orcamento/%25',
      '/verificar/AAAA%25BBBB',
      '/galeria/a%20b',
      '/painel/clientes/%C3%A7',
    ]) {
      expect(pathWithoutMalformedEncoding(path), path).toBeNull();
    }
  });

  it('o substituto nunca é um caminho fixo do App Router (pasta privada) e não decodifica diferente', () => {
    expect(MALFORMED_SEGMENT.startsWith('_')).toBe(true);
    expect(decodeURIComponent(MALFORMED_SEGMENT)).toBe(MALFORMED_SEGMENT);
  });
});
