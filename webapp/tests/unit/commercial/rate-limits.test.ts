import { describe, expect, it } from 'vitest';
import { RATE_LIMITS } from '@/server/auth/rate-limit';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Limites do código por e-mail e do comercial (ESPEC-FASES-2-4, A.5 e G.8, item 3; passo C2). Os
 * valores são parte do contrato com as telas (os textos dizem "espere …") e com os testes de
 * integração; o nome vira a chave no Redis, então não pode repetir.
 */
describe('RATE_LIMITS do código e do comercial', () => {
  it('código por e-mail: 3 por alvo em 15 min, 6 por e-mail e 10 por IP por hora, 20 conferências por IP em 15 min', () => {
    expect(RATE_LIMITS.otpSendLink).toEqual({
      name: 'otp-send-link',
      max: 3,
      windowMs: 15 * MINUTE,
    });
    expect(RATE_LIMITS.otpSendEmail).toEqual({ name: 'otp-send-email', max: 6, windowMs: HOUR });
    expect(RATE_LIMITS.otpSendIp).toEqual({ name: 'otp-send-ip', max: 10, windowMs: HOUR });
    expect(RATE_LIMITS.otpVerifyIp).toEqual({
      name: 'otp-verify-ip',
      max: 20,
      windowMs: 15 * MINUTE,
    });
  });

  it('comercial: links, ações públicas, envio, código da agência, anexos e verificação', () => {
    expect(RATE_LIMITS.commercialLinkIp).toMatchObject({ max: 60, windowMs: HOUR });
    expect(RATE_LIMITS.commercialLinkPerLink).toMatchObject({ max: 120, windowMs: HOUR });
    expect(RATE_LIMITS.documentConfirmLink).toMatchObject({ max: 5, windowMs: HOUR });
    expect(RATE_LIMITS.commercialPublicAction).toMatchObject({ max: 5, windowMs: 24 * HOUR });
    expect(RATE_LIMITS.quoteSend).toMatchObject({ max: 30, windowMs: 10 * MINUTE });
    expect(RATE_LIMITS.agencyOtp).toMatchObject({ max: 5, windowMs: HOUR });
    expect(RATE_LIMITS.commercialUpload).toMatchObject({ max: 20, windowMs: HOUR });
    expect(RATE_LIMITS.verifyDocumentIp).toMatchObject({ max: 30, windowMs: HOUR });
    // Contrato (C7a): "Lembrar signatário", 3 por dia por signatário.
    expect(RATE_LIMITS.contractRemindSigner).toEqual({
      name: 'contract-remind-signer',
      max: 3,
      windowMs: 24 * HOUR,
    });
  });

  it('nenhum nome de limite se repete (a chave do Redis é o nome)', () => {
    const names = Object.values(RATE_LIMITS).map((limit) => limit.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
