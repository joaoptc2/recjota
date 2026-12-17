import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  decryptLaravelString,
  LaravelDecryptError,
  LaravelKeyError,
  looksPhpSerialized,
  parseLaravelKey,
  parseLaravelKeys,
} from '@/server/modules/import/laravel-crypto';

/**
 * Decifragem do cast `encrypted` do Laravel (ARQUITETURA §31) contra payloads gerados pelo
 * `Illuminate\Encryption\Encrypter` de verdade (`tests/fixtures/laravel/crypto.json`, gerado por
 * `scripts/parity/laravel-fixtures.sh` com uma APP_KEY só de teste).
 */

const fixture = JSON.parse(
  readFileSync(new URL('../../fixtures/laravel/crypto.json', import.meta.url), 'utf8'),
) as {
  cipher: string;
  app_key: string;
  previous_key: string;
  payloads: Array<{ key: 'current' | 'previous'; plaintext: string; payload: string }>;
  serialized: { plaintext: string; payload: string };
};

function rewrite(payload: string, change: (decoded: Record<string, string>) => void): string {
  const decoded = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as Record<
    string,
    string
  >;
  change(decoded);
  return Buffer.from(JSON.stringify(decoded)).toString('base64');
}

describe('decifragem do Encrypter do Laravel', () => {
  it('a fixture é de AES-256-CBC (o cipher de config/app.php)', () => {
    expect(fixture.cipher).toBe('AES-256-CBC');
  });

  it('decifra os valores gerados pelo PHP com a chave atual (acentos, emoji, aspas, vazio, JSON do encrypted:array)', () => {
    const keys = parseLaravelKeys(fixture.app_key);
    for (const item of fixture.payloads.filter((entry) => entry.key === 'current')) {
      expect(decryptLaravelString(item.payload, keys)).toBe(item.plaintext);
    }
  });

  it('valor cifrado com a chave anterior: só decifra com LARAVEL_PREVIOUS_KEYS (como o getAllKeys do Laravel)', () => {
    const old = fixture.payloads.find((entry) => entry.key === 'previous');
    expect(old).toBeDefined();
    if (old === undefined) return;
    expect(() => decryptLaravelString(old.payload, parseLaravelKeys(fixture.app_key))).toThrow(
      LaravelDecryptError,
    );
    expect(
      decryptLaravelString(old.payload, parseLaravelKeys(fixture.app_key, fixture.previous_key)),
    ).toBe(old.plaintext);
  });

  it('chave errada ou MAC adulterado: recusa com o motivo "mac", sem decifrar', () => {
    const [first] = fixture.payloads;
    if (first === undefined) throw new Error('fixture vazia');
    const wrongKey = parseLaravelKeys(`base64:${Buffer.alloc(32, 7).toString('base64')}`);
    try {
      decryptLaravelString(first.payload, wrongKey);
      throw new Error('deveria recusar');
    } catch (error) {
      expect(error).toBeInstanceOf(LaravelDecryptError);
      expect((error as LaravelDecryptError).reason).toBe('mac');
    }
    const tamperedMac = rewrite(first.payload, (decoded) => {
      decoded.mac = `${decoded.mac.slice(0, -1)}${decoded.mac.endsWith('0') ? '1' : '0'}`;
    });
    expect(() => decryptLaravelString(tamperedMac, parseLaravelKeys(fixture.app_key))).toThrow(
      /MAC/,
    );
    // Valor trocado com o MAC antigo: o MAC cobre iv + value, então também recusa.
    const tamperedValue = rewrite(first.payload, (decoded) => {
      decoded.value = Buffer.from('outro valor qualquer!').toString('base64');
    });
    expect(() => decryptLaravelString(tamperedValue, parseLaravelKeys(fixture.app_key))).toThrow(
      LaravelDecryptError,
    );
  });

  it('MAC fora do formato do hash_hmac do PHP (maiúsculas, sobra depois dos 64 dígitos, curto): não confere, como no hash_equals do Laravel', () => {
    const keys = parseLaravelKeys(fixture.app_key);
    const [first] = fixture.payloads;
    if (first === undefined) throw new Error('fixture vazia');
    for (const change of [
      (mac: string) => mac.toUpperCase(),
      (mac: string) => `${mac}zz`,
      (mac: string) => `${mac}00`,
      (mac: string) => mac.slice(0, 62),
      (mac: string) => ` ${mac}`,
    ]) {
      const payload = rewrite(first.payload, (decoded) => {
        decoded.mac = change(decoded.mac);
      });
      try {
        decryptLaravelString(payload, keys);
        throw new Error('deveria recusar');
      } catch (error) {
        expect(error).toBeInstanceOf(LaravelDecryptError);
        expect((error as LaravelDecryptError).reason).toBe('mac');
      }
    }
    // O MAC original (minúsculo, 64 dígitos) continua decifrando.
    expect(decryptLaravelString(first.payload, keys)).toBe(first.plaintext);
  });

  it('payload fora do formato (não base64 JSON, sem campos, iv curto, tag em cipher sem AEAD): motivo "payload"', () => {
    const keys = parseLaravelKeys(fixture.app_key);
    const [first] = fixture.payloads;
    if (first === undefined) throw new Error('fixture vazia');
    const cases = [
      'isto não é base64 de JSON',
      Buffer.from(JSON.stringify({ iv: 'x' })).toString('base64'),
      rewrite(first.payload, (decoded) => {
        decoded.iv = Buffer.alloc(8).toString('base64');
      }),
      rewrite(first.payload, (decoded) => {
        decoded.tag = 'abc';
      }),
    ];
    for (const payload of cases) {
      try {
        decryptLaravelString(payload, keys);
        throw new Error('deveria recusar');
      } catch (error) {
        expect(error).toBeInstanceOf(LaravelDecryptError);
        expect((error as LaravelDecryptError).reason).toBe('payload');
      }
    }
  });

  it('o encrypt() padrão do Laravel serializa (o cast encrypted usa encryptString): decifra o texto serializado do PHP', () => {
    const value = decryptLaravelString(
      fixture.serialized.payload,
      parseLaravelKeys(fixture.app_key),
    );
    expect(value).toBe(
      `s:${Buffer.byteLength(fixture.serialized.plaintext)}:"${fixture.serialized.plaintext}";`,
    );
  });

  it('texto decifrado que é serialização do PHP (Crypt::encrypt) é reconhecido; tokens de verdade não', () => {
    const value = decryptLaravelString(
      fixture.serialized.payload,
      parseLaravelKeys(fixture.app_key),
    );
    expect(looksPhpSerialized(value)).toBe(true);
    for (const serialized of [
      'i:1;',
      'b:0;',
      'd:1.5;',
      'N;',
      'a:1:{i:0;s:1:"x";}',
      'O:8:"stdClass":0:{}',
    ]) {
      expect(looksPhpSerialized(serialized), serialized).toBe(true);
    }
    for (const plain of fixture.payloads.map((entry) => entry.plaintext)) {
      expect(looksPhpSerialized(plain), plain).toBe(false);
    }
    for (const token of [
      'IGQWRPc2xh',
      'EAAGm0PX4ZCps',
      'ya29.a0AfH6',
      '1//0gLq',
      'EwBwA8l6BAAU',
      'segredo:valor',
    ]) {
      expect(looksPhpSerialized(token), token).toBe(false);
    }
  });

  it('chave do .env: base64: com 32 bytes ou 32 caracteres; inválida recusa sem mostrar o valor', () => {
    expect(parseLaravelKey(fixture.app_key)).toHaveLength(32);
    expect(parseLaravelKey('a'.repeat(32))).toHaveLength(32);
    const secret = 'base64:Y3VydGE=';
    try {
      parseLaravelKey(secret);
      throw new Error('deveria recusar');
    } catch (error) {
      expect(error).toBeInstanceOf(LaravelKeyError);
      expect((error as Error).message).toContain('LARAVEL_APP_KEY');
      expect((error as Error).message).not.toContain('Y3VydGE');
    }
    expect(() => parseLaravelKeys(fixture.app_key, `${fixture.previous_key}, curta`)).toThrow(
      /posição 2/,
    );
  });

  it('nenhuma mensagem de erro leva a chave, o payload ou o texto em claro', () => {
    const [first] = fixture.payloads;
    if (first === undefined) throw new Error('fixture vazia');
    const wrongKey = parseLaravelKeys(fixture.previous_key);
    try {
      decryptLaravelString(first.payload, wrongKey);
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain(first.payload.slice(0, 20));
      expect(message).not.toContain(first.plaintext);
      expect(message).not.toContain(fixture.previous_key.slice(7, 20));
    }
  });
});
