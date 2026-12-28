import { describe, expect, it } from 'vitest';
import { contentDisposition, parseRangeHeader } from '@/server/lib/file-response';

describe('Range (requisição parcial)', () => {
  it('intervalo simples, aberto e sufixo', () => {
    expect(parseRangeHeader('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRangeHeader('bytes=900-', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRangeHeader('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRangeHeader('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRangeHeader('bytes=990-5000', 1000)).toEqual({ start: 990, end: 999 });
  });

  it('sem cabeçalho, formato desconhecido ou vários intervalos: arquivo inteiro', () => {
    expect(parseRangeHeader(null, 1000)).toBeNull();
    expect(parseRangeHeader('items=0-1', 1000)).toBeNull();
    expect(parseRangeHeader('bytes=0-1,5-6', 1000)).toBeNull();
    expect(parseRangeHeader('bytes=-', 1000)).toBeNull();
  });

  it('fora do arquivo: 416', () => {
    expect(parseRangeHeader('bytes=1000-', 1000)).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=50-10', 1000)).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=-0', 1000)).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=0-0', 0)).toBe('unsatisfiable');
  });

  it('Content-Disposition com nome em ASCII e em UTF-8', () => {
    expect(contentDisposition('attachment', 'Promoção "verão".jpg')).toBe(
      'attachment; filename="Promocao verao.jpg"; filename*=UTF-8\'\'Promo%C3%A7%C3%A3o%20%22ver%C3%A3o%22.jpg',
    );
    expect(contentDisposition('inline', '日本.png')).toBe(
      'inline; filename=".png"; filename*=UTF-8\'\'%E6%97%A5%E6%9C%AC.png',
    );
  });
});
