import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { resetEnvCache } from '@/server/lib/env';
import { signedUrl, signPayload, verifySignedPayload } from '@/server/lib/signed-url';

const now = new Date('2026-06-01T12:00:00Z');
const payload = { ulid: '01JZ0000000000000000000000' };

describe('signPayload / verifySignedPayload', () => {
  it('assina e verifica o payload dentro do prazo', () => {
    const token = signPayload(payload, { purpose: 'media', expiresInSeconds: 3600, now });
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const result = verifySignedPayload(token, {
      purpose: 'media',
      now: new Date(now.getTime() + 3599_000),
    });
    expect(result).toEqual({
      ok: true,
      payload,
      expiresAt: new Date('2026-06-01T13:00:00Z'),
    });
  });

  it('expira no instante do vencimento', () => {
    const token = signPayload(payload, { purpose: 'media', expiresInSeconds: 60, now });
    expect(
      verifySignedPayload(token, { purpose: 'media', now: new Date(now.getTime() + 60_000) }),
    ).toEqual({ ok: false, reason: 'expired' });
  });

  it('aceita vencimento absoluto', () => {
    const expiresAt = new Date('2026-06-01T18:00:00Z');
    const token = signPayload(payload, { purpose: 'media', expiresAt });
    const result = verifySignedPayload(token, { purpose: 'media', now });
    expect(result.ok && result.expiresAt.toISOString()).toBe(expiresAt.toISOString());
  });

  it('recusa token adulterado', () => {
    const token = signPayload(payload, { purpose: 'media', expiresInSeconds: 60, now });
    const [, signature] = token.split('.');
    const forgedBody = Buffer.from(
      JSON.stringify({ p: 'media', e: 9_999_999_999, d: { ulid: 'OUTRO' } }),
    ).toString('base64url');
    expect(verifySignedPayload(`${forgedBody}.${signature}`, { purpose: 'media', now })).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });
  });

  it('não vale para outro propósito', () => {
    const token = signPayload(payload, { purpose: 'media', expiresInSeconds: 60, now });
    expect(verifySignedPayload(token, { purpose: 'download', now })).toEqual({
      ok: false,
      reason: 'wrong_purpose',
    });
  });

  it('recusa token malformado', () => {
    for (const token of ['', 'abc', 'a.b.c', 'a b.c', '.x']) {
      expect(verifySignedPayload(token, { purpose: 'media', now })).toEqual({
        ok: false,
        reason: expect.stringMatching(/malformed|invalid_signature/),
      });
    }
  });

  it('valida o formato do payload com zod', () => {
    const token = signPayload({ ulid: 123 }, { purpose: 'media', expiresInSeconds: 60, now });
    const schema = z.object({ ulid: z.string() });
    expect(verifySignedPayload(token, { purpose: 'media', now, schema })).toEqual({
      ok: false,
      reason: 'invalid_payload',
    });
  });

  it('assinatura de outra APP_KEY não vale', () => {
    const token = signPayload(payload, { purpose: 'media', expiresInSeconds: 60, now });
    vi.stubEnv('APP_KEY', Buffer.alloc(32, 9).toString('base64'));
    resetEnvCache();
    expect(verifySignedPayload(token, { purpose: 'media', now })).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });
  });

  it('exige propósito e prazo positivo', () => {
    expect(() => signPayload(payload, { purpose: ' ', expiresInSeconds: 60 })).toThrow();
    expect(() => signPayload(payload, { purpose: 'media', expiresInSeconds: 0 })).toThrow(
      RangeError,
    );
  });
});

describe('signedUrl', () => {
  it('monta a URL absoluta a partir de APP_URL', () => {
    vi.stubEnv('APP_URL', 'https://app.agencia.com.br/');
    resetEnvCache();
    const url = signedUrl('/m/', payload, { purpose: 'media', expiresInSeconds: 60 });
    expect(url).toMatch(/^https:\/\/app\.agencia\.com\.br\/m\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const token = url.split('/').at(-1) ?? '';
    expect(verifySignedPayload(token, { purpose: 'media' }).ok).toBe(true);
  });
});
