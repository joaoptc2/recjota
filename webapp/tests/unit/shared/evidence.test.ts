import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CanonicalJsonError,
  canonicalJson,
  canonicalSha256,
  sha256Hex,
} from '@/shared/rules/evidence';

/** Evidência (ESPEC-FASES-2-4, A.6): JSON canônico e SHA-256 em código puro. */

const node = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('sha256Hex', () => {
  it('vetores conhecidos (FIPS 180-4)', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('igual ao node:crypto em todas as fronteiras do preenchimento e em texto com acento e emoji', () => {
    const samples: string[] = [];
    for (const length of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 10_000]) {
      samples.push('a'.repeat(length));
    }
    samples.push(
      'Sessão de fotos — Dra. Ana · Clínica São João 📷',
      'ç'.repeat(33),
      '\u0000\uffff',
    );
    for (const text of samples) {
      expect(sha256Hex(text), `tamanho ${text.length}`).toBe(node(text));
    }
  });
});

describe('canonicalJson', () => {
  it('chaves em ordem, sem espaços, independente da ordem em que foram montadas', () => {
    const a = { b: 1, a: [1, { d: 2, c: 3 }], e: 'x' };
    const b = { e: 'x', a: [1, { c: 3, d: 2 }], b: 1 };
    expect(canonicalJson(a)).toBe('{"a":[1,{"c":3,"d":2}],"b":1,"e":"x"}');
    expect(canonicalJson(b)).toBe(canonicalJson(a));
    expect(canonicalSha256(a)).toBe(sha256Hex(canonicalJson(a)));
    expect(canonicalSha256(a)).toBe(canonicalSha256(b));
  });

  it('a ordem dos itens de uma lista importa', () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });

  it('texto em NFC, datas em ISO UTC, undefined como no JSON.stringify', () => {
    const composed = 'Jo\u00e3o';
    const decomposed = 'Joa\u0303o';
    expect(canonicalJson({ nome: decomposed })).toBe(canonicalJson({ nome: composed }));
    expect(canonicalJson({ em: new Date('2026-03-10T15:00:00-03:00') })).toBe(
      '{"em":"2026-03-10T18:00:00.000Z"}',
    );
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
    expect(canonicalJson([undefined, 1])).toBe('[null,1]');
    expect(canonicalJson('aspas " e \\ barra')).toBe(JSON.stringify('aspas " e \\ barra'));
    expect(canonicalJson(true)).toBe('true');
    expect(canonicalJson(-0.5)).toBe('-0.5');
  });

  it('o mesmo objeto em dois lugares não é ciclo', () => {
    const shared = { u: '01J' };
    expect(canonicalJson({ a: shared, b: shared })).toBe('{"a":{"u":"01J"},"b":{"u":"01J"}}');
  });

  it('recusa o que não tem forma estável', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    class Foto {
      u = '1';
    }
    for (const value of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      { n: 10n },
      { f: () => 1 },
      new Map([['a', 1]]),
      { s: new Set([1]) },
      new Foto(),
      circular,
      { d: new Date('inválida') },
      undefined,
      { 'Jo\u00e3o': 1, 'Joa\u0303o': 2 },
    ]) {
      expect(() => canonicalJson(value)).toThrow(CanonicalJsonError);
    }
  });
});
