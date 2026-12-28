import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OTP_MAX_ATTEMPTS,
  reserveOtpSendLimits,
  reserveOtpVerifyLimit,
} from '@/server/auth/email-otp';
import { getDb, withTransaction } from '@/server/db/client';
import { commercialOtpChallenges } from '@/server/db/schema';
import { closeQueues } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import { RateLimitedError, ServiceUnavailableError, ValidationError } from '@/server/lib/errors';
import { setMailDispatcher } from '@/server/mail/send';
import {
  checkCommercialOtp,
  consumeCommercialOtp,
  createCommercialOtpChallenge,
  otpVerificationError,
  sendCommercialOtpMail,
} from '@/server/modules/commercial/otp';
import { lockOtpChallengeByUlid } from '@/server/modules/commercial/records';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { createCommercialLink, createSentQuote } from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Código por e-mail do comercial (ESPEC-FASES-2-4, A.5 e G.5; passo C2) contra o Postgres e o Redis
 * de verdade: a tentativa errada é **gravada e confirmada** antes do erro, a 5ª trava, o código
 * vence em 10 minutos, o reenvio espera 60 s e o desafio novo substitui o anterior.
 */

const T0 = new Date('2026-12-24T13:40:00Z');

async function linkTarget() {
  const sent = await createSentQuote();
  const { link } = await createCommercialLink({ quote: sent.quote, version: sent.version });
  return { sent, link };
}

async function newChallenge(linkId: number, quoteVersionId: number, now = T0) {
  return withTransaction((tx) =>
    createCommercialOtpChallenge(tx, {
      purpose: 'quote_acceptance',
      linkId,
      quoteVersionId,
      email: '  Ana@Clinica.TEST ',
      payload: { name: 'Ana Souza', contentSha256: 'abc' },
      ip: '203.0.113.7',
      userAgent: 'Mozilla/5.0 (teste)',
      now,
    }),
  );
}

async function challengeRow(id: number) {
  const [row] = await getDb()
    .select()
    .from(commercialOtpChallenges)
    .where(eq(commercialOtpChallenges.id, id));
  if (row === undefined) throw new Error('desafio sumiu');
  return row;
}

/** O que o caso de uso faz: trava, confere, confirma; só depois responde o erro. */
async function confirmCode(ulid: string, code: string, now: Date) {
  const result = await withTransaction(async (tx) => {
    const challenge = await lockOtpChallengeByUlid(tx, ulid);
    return checkCommercialOtp(tx, challenge, code, now);
  });
  return { result, error: otpVerificationError(result) };
}

function wrongFor(code: string): string {
  return code === '000000' ? '000001' : '000000';
}

describe('código por e-mail do comercial (desafio na tabela commercial_otp_challenges)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('grava só o HMAC (nunca o código), e-mail em minúsculas e validade de 10 minutos', async () => {
    const { sent, link } = await linkTarget();
    const { challenge, code } = await newChallenge(link.id, sent.version.id);

    expect(code).toMatch(/^\d{6}$/);
    const row = await challengeRow(challenge.id);
    expect(row.email).toBe('ana@clinica.test');
    expect(row.codeHmac).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row.expiresAt.toISOString()).toBe('2026-12-24T13:50:00.000Z');
    expect(row.attempts).toBe(0);
  });

  it('código errado: a tentativa fica gravada mesmo com o erro (transação confirmada antes do 422)', async () => {
    const { sent, link } = await linkTarget();
    const { challenge, code } = await newChallenge(link.id, sent.version.id);

    const { result, error } = await confirmCode(challenge.ulid, wrongFor(code), T0);

    expect(result).toEqual({ kind: 'wrong', attempts: 1, remaining: 4, locked: false });
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.code).toEqual([COMMERCIAL_MESSAGES.otp.wrong(4)]);
    expect((await challengeRow(challenge.id)).attempts).toBe(1);
  });

  it('a 5ª tentativa errada trava, apaga o HMAC e o código certo não vale mais', async () => {
    const { sent, link } = await linkTarget();
    const { challenge, code } = await newChallenge(link.id, sent.version.id);

    for (let attempt = 1; attempt < OTP_MAX_ATTEMPTS; attempt += 1) {
      const { result } = await confirmCode(challenge.ulid, wrongFor(code), T0);
      expect(result).toMatchObject({ kind: 'wrong', attempts: attempt, locked: false });
    }
    const fifth = await confirmCode(challenge.ulid, wrongFor(code), T0);
    expect(fifth.result).toEqual({ kind: 'wrong', attempts: 5, remaining: 0, locked: true });
    expect((fifth.error as ValidationError).fieldErrors.code).toEqual([
      COMMERCIAL_MESSAGES.otp.locked,
    ]);

    const row = await challengeRow(challenge.id);
    expect(row.attempts).toBe(5);
    expect(row.lockedAt).not.toBeNull();
    expect(row.codeHmac).toBeNull();

    const afterLock = await confirmCode(challenge.ulid, code, T0);
    expect(afterLock.result).toEqual({ kind: 'locked' });
    expect((afterLock.error as ValidationError).fieldErrors.code).toEqual([
      COMMERCIAL_MESSAGES.otp.locked,
    ]);
  });

  it('validade: vencido no instante exato dos 10 minutos (e sem contar tentativa)', async () => {
    const { sent, link } = await linkTarget();
    const { challenge, code } = await newChallenge(link.id, sent.version.id);

    const late = await confirmCode(challenge.ulid, code, new Date(T0.getTime() + 600_000));
    expect(late.result).toEqual({ kind: 'expired', superseded: false });
    expect((late.error as ValidationError).fieldErrors.code).toEqual([
      COMMERCIAL_MESSAGES.otp.expired,
    ]);
    expect((await challengeRow(challenge.id)).attempts).toBe(0);
  });

  it('certo no prazo: ok sem consumir; consumir marca uso único e apaga o HMAC', async () => {
    const { sent, link } = await linkTarget();
    const { challenge, code } = await newChallenge(link.id, sent.version.id);

    const ok = await confirmCode(challenge.ulid, code, new Date(T0.getTime() + 599_000));
    expect(ok.result).toEqual({ kind: 'ok' });
    expect(ok.error).toBeNull();

    await withTransaction((tx) => consumeCommercialOtp(tx, challenge.id, T0));
    const row = await challengeRow(challenge.id);
    expect(row.consumedAt).not.toBeNull();
    expect(row.verifiedAt).not.toBeNull();
    expect(row.codeHmac).toBeNull();
    expect((await confirmCode(challenge.ulid, code, T0)).result).toEqual({ kind: 'consumed' });
  });

  it('reenvio: antes de 60 s responde 429 com a espera; depois, o novo substitui o anterior', async () => {
    const { sent, link } = await linkTarget();
    const first = await newChallenge(link.id, sent.version.id, T0);

    const tooSoon = await newChallenge(
      link.id,
      sent.version.id,
      new Date(T0.getTime() + 15_000),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(tooSoon).toBeInstanceOf(RateLimitedError);
    expect((tooSoon as RateLimitedError).status).toBe(429);
    expect((tooSoon as RateLimitedError).message).toBe(
      COMMERCIAL_MESSAGES.otp.resendTooSoon('0:45'),
    );

    const second = await newChallenge(link.id, sent.version.id, new Date(T0.getTime() + 61_000));
    const old = await challengeRow(first.challenge.id);
    expect(old.invalidatedAt).not.toBeNull();
    expect(old.codeHmac).toBeNull();
    expect((await confirmCode(first.challenge.ulid, first.code, T0)).result).toEqual({
      kind: 'expired',
      superseded: true,
    });
    expect(
      (await confirmCode(second.challenge.ulid, second.code, new Date(T0.getTime() + 62_000)))
        .result,
    ).toEqual({ kind: 'ok' });
  });

  it('outro alvo não espera o reenvio do primeiro', async () => {
    const a = await linkTarget();
    const b = await linkTarget();
    await newChallenge(a.link.id, a.sent.version.id, T0);
    await expect(newChallenge(b.link.id, b.sent.version.id, T0)).resolves.toBeDefined();
  });
});

describe('e-mail do código', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('o código vai no corpo, nunca no assunto', async () => {
    const { sent, link } = await linkTarget();
    const { challenge, code } = await newChallenge(link.id, sent.version.id);

    await sendCommercialOtpMail({
      challenge,
      code,
      recipientName: 'Ana Souza',
      action: 'aceitar o orçamento 2026/113',
      subjectUlid: sent.quote.ulid,
    });

    const [mail] = mailsTo('ana@clinica.test');
    expect(mail?.template).toBe('email-otp');
    expect(mail?.subject).not.toContain(code);
    expect(mail?.text).toContain(code);
    expect(mail?.html).toContain(code);
  });

  it('fila fora: o desafio é invalidado e a resposta é 503 com o texto de "nada foi registrado"', async () => {
    const { sent, link } = await linkTarget();
    const { challenge, code } = await newChallenge(link.id, sent.version.id);
    setMailDispatcher(async () => {
      throw new ServiceUnavailableError();
    });

    const error = await sendCommercialOtpMail({
      challenge,
      code,
      recipientName: null,
      action: 'aceitar o orçamento 2026/113',
      subjectUlid: sent.quote.ulid,
    }).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).status).toBe(503);
    expect((error as ServiceUnavailableError).message).toBe(COMMERCIAL_MESSAGES.otp.sendFailed);
    const row = await challengeRow(challenge.id);
    expect(row.invalidatedAt).not.toBeNull();
    expect(row.codeHmac).toBeNull();
    // A falha do envio não bloqueia pedir de novo na hora (o desafio invalidado não conta).
    await expect(
      newChallenge(link.id, sent.version.id, new Date(T0.getTime() + 5_000)),
    ).resolves.toBeDefined();
  });
});

describe('limites do código (Redis de verdade)', () => {
  beforeEach(async () => {
    await resetRedis();
  });

  it('por alvo: 3 envios em 15 min; a 4ª recusa devolve as vagas de e-mail e IP', async () => {
    const keys = { target: 'link:1', email: 'ana@clinica.test', ip: '203.0.113.7' };
    for (let index = 0; index < 3; index += 1) {
      await reserveOtpSendLimits(keys);
    }
    const blocked = await reserveOtpSendLimits(keys).then(
      () => null,
      (error: unknown) => error,
    );
    expect(blocked).toBeInstanceOf(RateLimitedError);
    expect((blocked as RateLimitedError).status).toBe(429);

    // O mesmo e-mail e IP para outro alvo ainda cabem (as vagas da recusada foram devolvidas).
    await expect(reserveOtpSendLimits({ ...keys, target: 'link:2' })).resolves.toBeDefined();
  });

  it('release devolve as vagas quando a entrada era inválida (erro de digitação não gasta)', async () => {
    const keys = { target: 'link:9', email: 'b@clinica.test', ip: '198.51.100.4' };
    for (let index = 0; index < 5; index += 1) {
      const reservation = await reserveOtpSendLimits(keys);
      await reservation.release();
    }
    await expect(reserveOtpSendLimits(keys)).resolves.toBeDefined();
  });

  it('conferência: 20 por IP a cada 15 min, com a mensagem de quem chama', async () => {
    for (let index = 0; index < 20; index += 1) {
      await reserveOtpVerifyLimit('203.0.113.50');
    }
    await expect(
      reserveOtpVerifyLimit('203.0.113.50', () => 'Muitas tentativas em pouco tempo.'),
    ).rejects.toThrow('Muitas tentativas em pouco tempo.');
  });
});

describe('limites do código com o Redis fora do ar', () => {
  beforeEach(async () => {
    await closeQueues();
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1');
    resetEnvCache();
  });

  afterEach(async () => {
    await closeQueues();
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it('envio e conferência falham fechados com 503', async () => {
    const send = await reserveOtpSendLimits({
      target: 'link:1',
      email: 'ana@clinica.test',
      ip: '203.0.113.7',
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(send).toBeInstanceOf(ServiceUnavailableError);
    expect((send as ServiceUnavailableError).status).toBe(503);

    const verify = await reserveOtpVerifyLimit('203.0.113.7').then(
      () => null,
      (error: unknown) => error,
    );
    expect(verify).toBeInstanceOf(ServiceUnavailableError);
  });
});
