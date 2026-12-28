import { describe, expect, it } from 'vitest';
import {
  createOtpCode,
  formatOtpWait,
  isOtpCodeShape,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_INTERVAL_MS,
  OTP_TTL_MS,
  type OtpChallengeState,
  otpExpiresAt,
  otpHmac,
  otpResendWaitSeconds,
  verifyOtp,
} from '@/server/auth/email-otp';

/**
 * Núcleo do código por e-mail (ESPEC-FASES-2-4, A.5; passo C2): código de 6 dígitos, só o HMAC
 * amarrado ao ULID do desafio vai ao banco, 5 tentativas, 10 minutos, reenvio a cada 60 s.
 */

const ULID = '01JFAKEULID0000000000000AB';
const NOW = new Date('2026-12-24T13:40:00Z');

function challenge(overrides: Partial<OtpChallengeState> = {}): OtpChallengeState {
  return {
    ulid: ULID,
    codeHmac: otpHmac(ULID, '482913'),
    expiresAt: otpExpiresAt(NOW),
    attempts: 0,
    maxAttempts: OTP_MAX_ATTEMPTS,
    lockedAt: null,
    invalidatedAt: null,
    verifiedAt: null,
    consumedAt: null,
    ...overrides,
  };
}

describe('código e HMAC', () => {
  it('o código tem sempre 6 dígitos (com zeros à esquerda) e varia', () => {
    const codes = Array.from({ length: 200 }, () => createOtpCode());
    expect(codes.every((code) => /^\d{6}$/.test(code))).toBe(true);
    expect(new Set(codes).size).toBeGreaterThan(150);
  });

  it('formato: só 6 dígitos', () => {
    expect(isOtpCodeShape('012345')).toBe(true);
    for (const value of ['12345', '1234567', '12a456', ' 123456', 123456, null]) {
      expect(isOtpCodeShape(value)).toBe(false);
    }
  });

  it('o HMAC é determinístico, amarrado ao desafio e ao código, e não contém o código', () => {
    const hmac = otpHmac(ULID, '482913');
    expect(otpHmac(ULID, '482913')).toBe(hmac);
    expect(otpHmac(ULID, '482914')).not.toBe(hmac);
    expect(otpHmac('01JFAKEULID0000000000000AC', '482913')).not.toBe(hmac);
    expect(hmac).not.toContain('482913');
  });

  it('validade de 10 minutos e espera de reenvio de 60 s', () => {
    expect(OTP_TTL_MS).toBe(600_000);
    expect(otpExpiresAt(NOW).toISOString()).toBe('2026-12-24T13:50:00.000Z');
    expect(otpResendWaitSeconds(null, NOW)).toBe(0);
    expect(otpResendWaitSeconds(new Date(NOW.getTime() - 15_000), NOW)).toBe(45);
    expect(otpResendWaitSeconds(new Date(NOW.getTime() - 59_500), NOW)).toBe(1);
    expect(otpResendWaitSeconds(new Date(NOW.getTime() - OTP_RESEND_INTERVAL_MS), NOW)).toBe(0);
    expect(formatOtpWait(45)).toBe('0:45');
    expect(formatOtpWait(60)).toBe('1:00');
    expect(formatOtpWait(0.2)).toBe('0:01');
    expect(formatOtpWait(-3)).toBe('0:00');
  });
});

describe('verifyOtp', () => {
  it('código certo dentro do prazo: ok', () => {
    expect(verifyOtp(challenge(), '482913', NOW)).toEqual({ kind: 'ok' });
  });

  it('errado conta a tentativa e diz quantas restam; a 5ª trava', () => {
    expect(verifyOtp(challenge(), '000000', NOW)).toEqual({
      kind: 'wrong',
      attempts: 1,
      remaining: 4,
      locked: false,
    });
    expect(verifyOtp(challenge({ attempts: 3 }), '000000', NOW)).toEqual({
      kind: 'wrong',
      attempts: 4,
      remaining: 1,
      locked: false,
    });
    expect(verifyOtp(challenge({ attempts: 4 }), '000000', NOW)).toEqual({
      kind: 'wrong',
      attempts: 5,
      remaining: 0,
      locked: true,
    });
  });

  it('fora do formato conta como errado (e não vaza nada)', () => {
    expect(verifyOtp(challenge(), '48291', NOW)).toMatchObject({ kind: 'wrong', attempts: 1 });
  });

  it('travado recusa até o código certo', () => {
    expect(verifyOtp(challenge({ lockedAt: NOW, attempts: 5 }), '482913', NOW)).toEqual({
      kind: 'locked',
    });
    expect(verifyOtp(challenge({ attempts: 5 }), '482913', NOW)).toEqual({ kind: 'locked' });
  });

  it('vencido (no instante exato) e substituído viram "expired"', () => {
    const atExpiry = challenge().expiresAt;
    expect(verifyOtp(challenge(), '482913', atExpiry)).toEqual({
      kind: 'expired',
      superseded: false,
    });
    expect(verifyOtp(challenge(), '482913', new Date(atExpiry.getTime() - 1))).toEqual({
      kind: 'ok',
    });
    expect(verifyOtp(challenge({ invalidatedAt: NOW, codeHmac: null }), '482913', NOW)).toEqual({
      kind: 'expired',
      superseded: true,
    });
  });

  it('já usado: consumed antes de tudo (uso único)', () => {
    expect(verifyOtp(challenge({ consumedAt: NOW, codeHmac: null }), '482913', NOW)).toEqual({
      kind: 'consumed',
    });
    expect(verifyOtp(challenge({ verifiedAt: NOW, lockedAt: NOW }), '482913', NOW)).toEqual({
      kind: 'consumed',
    });
  });

  it('o HMAC de outro desafio não confere (código trocado entre desafios)', () => {
    const other = challenge({ codeHmac: otpHmac('01JFAKEULID0000000000000AC', '482913') });
    expect(verifyOtp(other, '482913', NOW)).toMatchObject({ kind: 'wrong' });
  });
});
