import 'server-only';
import { and, desc, eq, isNull, type SQL } from 'drizzle-orm';
import {
  createOtpCode,
  formatOtpWait,
  OTP_TTL_MS,
  type OtpVerification,
  otpExpiresAt,
  otpHmac,
  otpResendWaitSeconds,
  verifyOtp,
} from '@/server/auth/email-otp';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import { commercialOtpChallenges } from '@/server/db/schema';
import {
  type DomainError,
  RateLimitedError,
  ServiceUnavailableError,
  ValidationError,
} from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { logger } from '@/server/lib/logger';
import { newUlid } from '@/server/lib/ulid';
import { sendMail } from '@/server/mail/send';
import type { CommercialOtpPurpose } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import type { CommercialOtpChallengeRow } from './records';

/**
 * Desafios do código por e-mail do comercial (ESPEC-FASES-2-4, A.5 e G.5.1; passo C2), na tabela
 * `commercial_otp_challenges`, sobre o núcleo `src/server/auth/email-otp.ts`.
 *
 * O alvo de um desafio é o link público (aceite e assinatura pelo link), o signatário (assinatura
 * pela agência) ou, no portal, a versão/signatário com o usuário que pediu. Um código novo invalida
 * os abertos do mesmo alvo; um pedido antes de 60 s do último (não invalidado) recusa com 429.
 *
 * Ordem de uso (G.5.4):
 * 1. na transação do pedido, já com as travas do documento e do link: `createCommercialOtpChallenge`
 *    (devolve o código em claro, só na memória);
 * 2. depois do commit: `sendCommercialOtpMail`; se a fila recusar, uma transação curta invalida o
 *    desafio e a ação responde 503 ("Nada foi registrado") — nada de Redis com transação aberta;
 * 3. na confirmação, com o desafio travado (`lockOtpChallengeByUlid`, o último da ordem global):
 *    `checkCommercialOtp` grava a tentativa errada e **devolve** o resultado (a transação confirma a
 *    contagem; a ação responde 422 depois, com `otpVerificationError`); no acerto, quem confirma o
 *    aceite ou a assinatura chama `consumeCommercialOtp` na mesma transação.
 */

export interface CommercialOtpTarget {
  purpose: CommercialOtpPurpose;
  /** Link público (aceite e assinatura pelo link). */
  linkId?: number | null;
  quoteVersionId?: number | null;
  contractSignerId?: number | null;
  /** Usuário do portal ou da agência que pediu (sem link). */
  requestedByUserId?: number | null;
}

export interface CreateCommercialOtpInput extends CommercialOtpTarget {
  /** Para quem vai o código (gravado em minúsculas). */
  email: string;
  /**
   * Nome, documento, tipo, cargo, empresa representada, textos das caixas e o `content_sha256`
   * mostrado na hora do pedido (o que o aceite grava quando o código confere).
   */
  payload: Record<string, unknown>;
  ip: string | null;
  userAgent: string | null;
  /** Relógio (padrão: o do banco). */
  now?: Date;
}

export interface CreatedCommercialOtp {
  challenge: CommercialOtpChallengeRow;
  /** O código em claro: só existe aqui, até o e-mail sair. */
  code: string;
}

/** As condições que identificam o alvo (sempre pelo menos uma coluna além do propósito). */
function targetConditions(target: CommercialOtpTarget): SQL[] {
  const conditions: SQL[] = [eq(commercialOtpChallenges.purpose, target.purpose)];
  if (target.linkId != null) {
    conditions.push(eq(commercialOtpChallenges.linkId, target.linkId));
    return conditions;
  }
  if (target.quoteVersionId != null) {
    conditions.push(eq(commercialOtpChallenges.quoteVersionId, target.quoteVersionId));
  }
  if (target.contractSignerId != null) {
    conditions.push(eq(commercialOtpChallenges.contractSignerId, target.contractSignerId));
  }
  if (target.requestedByUserId != null) {
    conditions.push(eq(commercialOtpChallenges.requestedByUserId, target.requestedByUserId));
  }
  if (conditions.length === 1) {
    throw new Error('O desafio do código precisa de um alvo (link, versão ou signatário).');
  }
  return conditions;
}

/** Texto do 429 do reenvio cedo ("Espere 0:45 …"). */
export function resendTooSoonError(waitSeconds: number): RateLimitedError {
  return new RateLimitedError(
    waitSeconds,
    COMMERCIAL_MESSAGES.otp.resendTooSoon(formatOtpWait(waitSeconds)),
  );
}

/**
 * Cria o desafio do alvo: recusa o reenvio antes de 60 s do último desafio válido (429), invalida os
 * abertos do mesmo alvo e grava o novo com o HMAC do código. Quem chama já segura as travas do
 * documento e do link (a ordem global): dois pedidos simultâneos do mesmo alvo não passam juntos.
 */
export async function createCommercialOtpChallenge(
  tx: Transaction,
  input: CreateCommercialOtpInput,
): Promise<CreatedCommercialOtp> {
  const now = input.now ?? (await dbClock(tx));
  const conditions = targetConditions(input);
  const [last] = await tx
    .select({ createdAt: commercialOtpChallenges.createdAt })
    .from(commercialOtpChallenges)
    .where(and(...conditions, isNull(commercialOtpChallenges.invalidatedAt)))
    .orderBy(desc(commercialOtpChallenges.createdAt))
    .limit(1);
  const wait = otpResendWaitSeconds(last?.createdAt ?? null, now);
  if (wait > 0) {
    throw resendTooSoonError(wait);
  }
  await tx
    .update(commercialOtpChallenges)
    .set({ invalidatedAt: now, codeHmac: null })
    .where(
      and(
        ...conditions,
        isNull(commercialOtpChallenges.consumedAt),
        isNull(commercialOtpChallenges.invalidatedAt),
        isNull(commercialOtpChallenges.lockedAt),
      ),
    );
  const ulid = newUlid();
  const code = createOtpCode();
  const [challenge] = await tx
    .insert(commercialOtpChallenges)
    .values({
      ulid,
      purpose: input.purpose,
      linkId: input.linkId ?? null,
      quoteVersionId: input.quoteVersionId ?? null,
      contractSignerId: input.contractSignerId ?? null,
      requestedByUserId: input.requestedByUserId ?? null,
      payload: input.payload,
      email: input.email.trim().toLowerCase(),
      codeHmac: otpHmac(ulid, code),
      expiresAt: otpExpiresAt(now),
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      createdAt: now,
    })
    .returning();
  if (challenge === undefined) {
    throw new Error('O desafio do código não foi gravado.');
  }
  return { challenge, code };
}

/**
 * Confere o código digitado contra o desafio **já travado**. Errado: grava `attempts + 1` (e
 * `locked_at` na 5ª) e devolve o resultado — quem chama confirma a transação e só então responde 422
 * (`otpVerificationError`). Certo: não consome; quem confirma o aceite ou a assinatura chama
 * `consumeCommercialOtp` na mesma transação, depois das conferências do documento.
 */
export async function checkCommercialOtp(
  tx: Transaction,
  challenge: CommercialOtpChallengeRow,
  code: string,
  now?: Date,
): Promise<OtpVerification> {
  const at = now ?? (await dbClock(tx));
  const result = verifyOtp(challenge, code, at);
  if (result.kind === 'wrong') {
    await tx
      .update(commercialOtpChallenges)
      .set({
        attempts: result.attempts,
        ...(result.locked ? { lockedAt: at, codeHmac: null } : {}),
      })
      .where(eq(commercialOtpChallenges.id, challenge.id));
  }
  return result;
}

/** Marca o desafio como usado (uso único): verificado, consumido e sem o HMAC. */
export async function consumeCommercialOtp(
  tx: Transaction,
  challengeId: number,
  now?: Date,
): Promise<void> {
  const at = now ?? (await dbClock(tx));
  await tx
    .update(commercialOtpChallenges)
    .set({ verifiedAt: at, consumedAt: at, codeHmac: null })
    .where(eq(commercialOtpChallenges.id, challengeId));
}

/** Invalida um desafio aberto (o e-mail não saiu): o código deixa de valer. */
export async function invalidateCommercialOtp(
  challengeId: number,
  options: { db?: DbOrTx; now?: Date } = {},
): Promise<void> {
  await (options.db ?? getDb())
    .update(commercialOtpChallenges)
    .set({ invalidatedAt: options.now ?? new Date(), codeHmac: null })
    .where(
      and(
        eq(commercialOtpChallenges.id, challengeId),
        isNull(commercialOtpChallenges.consumedAt),
        isNull(commercialOtpChallenges.invalidatedAt),
      ),
    );
}

/**
 * O erro que a ação responde para um código que não conferiu (sempre 422, campo `code`), ou `null`
 * quando conferiu. "Já usado" responde como vencido: para quem digita, os dois pedem outro código.
 */
export function otpVerificationError(result: OtpVerification): DomainError | null {
  switch (result.kind) {
    case 'ok':
      return null;
    case 'wrong':
      return ValidationError.field(
        'code',
        result.locked
          ? COMMERCIAL_MESSAGES.otp.locked
          : COMMERCIAL_MESSAGES.otp.wrong(result.remaining),
      );
    case 'locked':
      return ValidationError.field('code', COMMERCIAL_MESSAGES.otp.locked);
    case 'expired':
    case 'consumed':
      return ValidationError.field('code', COMMERCIAL_MESSAGES.otp.expired);
  }
}

export interface CommercialOtpMail {
  challenge: Pick<CommercialOtpChallengeRow, 'id' | 'email'>;
  code: string;
  recipientName: string | null;
  /** O que o código confirma: "aceitar o orçamento 2026/113". */
  action: string;
  /** ULID do orçamento ou do contrato (marcador da limpeza LGPD da fila). */
  subjectUlid: string | null;
  /** ULID do cliente, quando o documento já é de um cliente. */
  clientUlid?: string | null;
}

/**
 * Manda o código **depois do commit** do desafio. Se a fila recusar (Redis fora), uma transação
 * curta invalida o desafio e a função lança 503 "Não conseguimos enviar o código agora. Nada foi
 * registrado…". O código nunca vai para o log.
 */
export async function sendCommercialOtpMail(mail: CommercialOtpMail): Promise<void> {
  try {
    await sendMail(
      'email-otp',
      mail.challenge.email,
      {
        recipientName: mail.recipientName,
        otpCode: mail.code,
        action: mail.action,
        expiresInMinutes: OTP_TTL_MS / 60_000,
        subjectUlid: mail.subjectUlid,
      },
      { clientUlid: mail.clientUlid ?? null },
    );
  } catch (error) {
    logger.warn(
      { err: error, challengeId: mail.challenge.id },
      'Comercial: o e-mail do código não entrou na fila; desafio invalidado',
    );
    await withTransaction((tx) => invalidateCommercialOtp(mail.challenge.id, { db: tx })).catch(
      (invalidateError: unknown) => {
        logger.error(
          { err: invalidateError, challengeId: mail.challenge.id },
          'Comercial: não foi possível invalidar o desafio do código depois da falha no envio',
        );
      },
    );
    throw new ServiceUnavailableError(COMMERCIAL_MESSAGES.otp.sendFailed, { cause: error });
  }
}
