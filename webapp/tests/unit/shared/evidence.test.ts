import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CanonicalJsonError,
  CHAIN_GENESIS,
  type ChainEvent,
  canonicalJson,
  canonicalSha256,
  chainHash,
  maskDocument,
  maskEmail,
  sha256Hex,
  verifyChain,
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

describe('cadeia de hash (Fase 3)', () => {
  /** Monta a cadeia como `appendCommercialEvent` faz: seq, prevHash e hash do payload canônico. */
  function buildChain(payloads: unknown[]): ChainEvent[] {
    const chain: ChainEvent[] = [];
    for (const [index, payload] of payloads.entries()) {
      const prevHash = index === 0 ? null : (chain[index - 1] as ChainEvent).hash;
      chain.push({
        seq: index + 1,
        prevHash,
        hash: chainHash(prevHash ?? CHAIN_GENESIS, canonicalJson(payload)),
        payload,
      });
    }
    return chain;
  }

  const payloads = [
    { type: 'quote.created', actor: 'Marina', at: '2026-12-24T13:00:00.000Z' },
    { type: 'quote.sent', data: { version: 1, email: 'a•••@clinica.com.br' } },
    { type: 'otp.verified', data: { challenge: '01JXYZ' } },
    { type: 'quote.accepted', data: { version: 1, sha: 'ab'.repeat(32) } },
  ];

  it('chainHash = sha256(anterior + "\\n" + payload); o primeiro usa GENESIS', () => {
    expect(chainHash(CHAIN_GENESIS, '{"a":1}')).toBe(node('GENESIS\n{"a":1}'));
    expect(chainHash('ff'.repeat(32), '{}')).toBe(node(`${'ff'.repeat(32)}\n{}`));
  });

  it('cadeia íntegra confere, com o último hash', () => {
    const chain = buildChain(payloads);
    expect(verifyChain(chain)).toEqual({
      ok: true,
      length: 4,
      lastHash: chain[3]?.hash,
    });
    expect(verifyChain([])).toEqual({ ok: true, length: 0, lastHash: null });
  });

  it('a ordem das chaves do payload não muda o hash (JSON canônico)', () => {
    const chain = buildChain([{ b: 2, a: 1 }]);
    expect(verifyChain([{ ...(chain[0] as ChainEvent), payload: { a: 1, b: 2 } }]).ok).toBe(true);
  });

  it('mudar 1 byte de um evento quebra a cadeia', () => {
    const chain = buildChain(payloads);
    const tampered = chain.map((event) =>
      event.seq === 2
        ? {
            ...event,
            payload: { type: 'quote.sent', data: { version: 2, email: 'a•••@clinica.com.br' } },
          }
        : event,
    );
    expect(verifyChain(tampered)).toEqual({ ok: false, reason: 'hash', index: 1, seq: 2 });
  });

  it('trocar o hash de um elo quebra o seguinte (anterior não confere)', () => {
    const chain = buildChain(payloads);
    const forged = chain.map((event) =>
      event.seq === 2 ? { ...event, hash: '0'.repeat(64) } : event,
    );
    const result = verifyChain(forged);
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: 'hash', seq: 2 });
  });

  it('cabeça gravada (C16): o último elo tem de ser ela; apagar o fim, sobrar elo ou cabeça vazia com cadeia aparecem', () => {
    const chain = buildChain(payloads);
    const last = chain[3] as ChainEvent;
    const head = { seq: last.seq, hash: last.hash };
    expect(verifyChain(chain, { head })).toEqual({ ok: true, length: 4, lastHash: last.hash });
    // O fim apagado: a cadeia que sobra é íntegra, mas não chega à cabeça.
    expect(verifyChain(chain.slice(0, 3), { head })).toEqual({
      ok: false,
      reason: 'anchor',
      index: -1,
      seq: null,
    });
    // Um elo a mais que a cabeça (cabeça não avançou) também não passa.
    expect(
      verifyChain(chain, { head: { seq: 3, hash: (chain[2] as ChainEvent).hash } }),
    ).toMatchObject({
      ok: false,
      reason: 'anchor',
    });
    // Cabeça vazia: só a cadeia vazia confere.
    expect(verifyChain([], { head: { seq: null, hash: null } }).ok).toBe(true);
    expect(verifyChain(chain, { head: { seq: null, hash: null } }).ok).toBe(false);
    expect(verifyChain([], { head })).toMatchObject({ ok: false, reason: 'anchor' });
    // Sem cabeça informada, o comportamento antigo (só a cadeia) continua.
    expect(verifyChain(chain.slice(0, 3)).ok).toBe(true);
  });

  it('reordenar ou apagar um evento do meio quebra a cadeia', () => {
    const chain = buildChain(payloads);
    const reordered = [chain[0], chain[2], chain[1], chain[3]] as ChainEvent[];
    expect(verifyChain(reordered)).toMatchObject({ ok: false, reason: 'sequence', index: 1 });
    const missing = [chain[0], chain[2], chain[3]] as ChainEvent[];
    expect(verifyChain(missing)).toMatchObject({ ok: false, reason: 'sequence', seq: 3 });
    // Renumerar depois de apagar não engana: o anterior não confere.
    const renumbered = missing.map((event, index) => ({ ...event, seq: index + 1 }));
    expect(verifyChain(renumbered)).toMatchObject({ ok: false, reason: 'previous', seq: 2 });
  });

  it('o primeiro evento precisa ter seq 1 e anterior nulo', () => {
    const chain = buildChain(payloads);
    expect(verifyChain(chain.slice(1))).toMatchObject({ ok: false, reason: 'sequence', seq: 2 });
    expect(verifyChain([{ ...(chain[0] as ChainEvent), prevHash: 'ab'.repeat(32) }])).toMatchObject(
      { ok: false, reason: 'previous', seq: 1 },
    );
  });

  it('apagar o último evento só aparece com a âncora (o event_hash do aceite)', () => {
    const chain = buildChain(payloads);
    const anchor = { hash: (chain[3] as ChainEvent).hash, seq: 4 };
    expect(verifyChain(chain, { anchors: [anchor] }).ok).toBe(true);
    const truncated = chain.slice(0, 3);
    expect(verifyChain(truncated).ok).toBe(true);
    expect(verifyChain(truncated, { anchors: [anchor] })).toEqual({
      ok: false,
      reason: 'anchor',
      index: -1,
      seq: null,
    });
  });

  it('payload sem forma canônica conta como hash que não confere', () => {
    const chain = buildChain([{ a: 1 }]);
    expect(
      verifyChain([{ ...(chain[0] as ChainEvent), payload: { a: Number.NaN } }]),
    ).toMatchObject({ ok: false, reason: 'hash' });
  });
});

describe('máscaras (Fase 3)', () => {
  it('maskEmail: primeira letra e domínio', () => {
    expect(maskEmail('ana@clinica.com.br')).toBe('a•••@clinica.com.br');
    expect(maskEmail(' Rafael@RecJota.com.br ')).toBe('r•••@recjota.com.br');
    expect(maskEmail('é@exemplo.com')).toBe('é•••@exemplo.com');
    expect(maskEmail('sem-arroba')).toBe('•••');
    expect(maskEmail('@dominio.com')).toBe('•••');
    expect(maskEmail('nome@')).toBe('•••');
    expect(maskEmail(null)).toBe('•••');
  });

  it('maskDocument: CPF, CNPJ numérico e alfanumérico', () => {
    expect(maskDocument('123.456.789-09')).toBe('***.456.789-**');
    expect(maskDocument('12345678909')).toBe('***.456.789-**');
    expect(maskDocument('12.345.678/0001-95')).toBe('**.***.678/0001-**');
    expect(maskDocument('12ABC34501DE35')).toBe('**.***.345/01DE-**');
    expect(maskDocument('123')).toBe('***');
    expect(maskDocument(null)).toBe('***');
  });
});
