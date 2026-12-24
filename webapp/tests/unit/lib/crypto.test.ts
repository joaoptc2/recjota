import { describe, expect, it, vi } from 'vitest';
import {
  DecryptionError,
  decryptSecret,
  deriveKey,
  encryptSecret,
  hmacSign,
  hmacVerify,
  randomToken,
  safeEqual,
  sha256Hex,
} from '@/server/lib/crypto';
import { resetEnvCache } from '@/server/lib/env';

const OTHER_APP_KEY = Buffer.alloc(32, 7).toString('base64');

describe('encryptSecret / decryptSecret', () => {
  it('cifra e decifra o mesmo texto', () => {
    const secret = 'IGQVJ-token-de-exemplo-ção';
    const encrypted = encryptSecret(secret);
    expect(encrypted).not.toContain(secret);
    expect(encrypted.startsWith('v1.')).toBe(true);
    expect(decryptSecret(encrypted)).toBe(secret);
  });

  it('usa IV aleatório: o mesmo texto gera cifras diferentes', () => {
    expect(encryptSecret('abc')).not.toBe(encryptSecret('abc'));
  });

  it('detecta adulteração da cifra', () => {
    const [version, iv, data, tag] = encryptSecret('segredo').split('.');
    const flipped = Buffer.from(data ?? '', 'base64url');
    flipped[0] = (flipped[0] ?? 0) ^ 0xff;
    const tampered = [version, iv, flipped.toString('base64url'), tag].join('.');
    expect(() => decryptSecret(tampered)).toThrow(DecryptionError);
  });

  it('não decifra com outra APP_KEY', () => {
    const encrypted = encryptSecret('segredo');
    vi.stubEnv('APP_KEY', OTHER_APP_KEY);
    resetEnvCache();
    expect(() => decryptSecret(encrypted)).toThrow(DecryptionError);
  });

  it('recusa formato desconhecido', () => {
    expect(() => decryptSecret('texto-puro')).toThrow(DecryptionError);
    expect(() => decryptSecret('v2.a.b.c')).toThrow(DecryptionError);
    expect(() => decryptSecret('v1.YQ.YQ.YQ')).toThrow(DecryptionError);
  });

  it('cifra texto vazio', () => {
    expect(decryptSecret(encryptSecret(''))).toBe('');
  });
});

describe('deriveKey', () => {
  it('deriva chaves diferentes por propósito e por APP_KEY', () => {
    expect(deriveKey('encrypt').equals(deriveKey('hmac'))).toBe(false);
    expect(deriveKey('encrypt')).toHaveLength(32);
    expect(deriveKey('encrypt', OTHER_APP_KEY).equals(deriveKey('encrypt'))).toBe(false);
  });
});

describe('sha256Hex', () => {
  it('confere com o vetor conhecido', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('randomToken', () => {
  it('gera token url-safe com o tamanho esperado', () => {
    const token = randomToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken(48)).toHaveLength(64);
    expect(randomToken()).not.toBe(token);
  });

  it('recusa menos de 16 bytes', () => {
    expect(() => randomToken(8)).toThrow(RangeError);
  });
});

describe('hmacSign / hmacVerify', () => {
  const message = 'The quick brown fox jumps over the lazy dog';

  it('confere com o vetor conhecido (HMAC-SHA256)', () => {
    expect(hmacSign(message, 'key')).toBe(
      'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
    );
  });

  it('verifica a assinatura correta e recusa as demais', () => {
    const signature = hmacSign(message, 'key');
    expect(hmacVerify(message, signature, 'key')).toBe(true);
    expect(hmacVerify(`${message}.`, signature, 'key')).toBe(false);
    expect(hmacVerify(message, signature, 'outra')).toBe(false);
    expect(hmacVerify(message, signature.slice(0, 10), 'key')).toBe(false);
    expect(hmacVerify(message, 'não-hex', 'key')).toBe(false);
  });

  it('usa a chave derivada da APP_KEY por padrão, em base64url se pedido', () => {
    const signature = hmacSign('payload', undefined, 'base64url');
    expect(signature).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(hmacVerify('payload', signature, undefined, 'base64url')).toBe(true);
    expect(hmacVerify('payload', signature, 'key', 'base64url')).toBe(false);
  });
});

describe('safeEqual', () => {
  it('compara strings em tempo constante', () => {
    expect(safeEqual('token-123', 'token-123')).toBe(true);
    expect(safeEqual('token-123', 'token-124')).toBe(false);
    expect(safeEqual('a', 'ab')).toBe(false);
  });
});
