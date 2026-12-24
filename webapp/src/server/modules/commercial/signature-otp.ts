import 'server-only';
import { z } from 'zod';
import type { OtpVerification } from '@/server/auth/email-otp';
import type { Transaction } from '@/server/db/client';
import { GoneError } from '@/server/lib/errors';
import type { RequestEvidence } from '@/server/lib/evidence';
import { CommercialEventType } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { appendCommercialEvent, type CommercialEventActor, contractDocumentKey } from './events';
import type { CommercialOtpChallengeRow, ContractRow } from './records';

/**
 * O que o desafio do código da assinatura guarda (ESPEC-FASES-2-4, A.5 e G.5.5; passo C7b): o
 * `content_sha256` mostrado na hora do pedido, a versão e os textos exatos das caixas, e o CPF
 * conferido. Quando o código confere, a assinatura grava esses textos no signatário.
 */
export const signaturePayloadSchema = z.object({
  contentSha256: z.string().regex(/^[0-9a-f]{64}$/),
  consentVersion: z.string().min(1),
  consentTexts: z.record(z.string(), z.string()),
  document: z.string().min(1),
});
export type SignaturePayload = z.output<typeof signaturePayloadSchema>;

/** O payload do desafio; ilegível → "código venceu" (pede outro). */
export function readSignaturePayload(
  challenge: Pick<CommercialOtpChallengeRow, 'payload'>,
): SignaturePayload {
  const parsed = signaturePayloadSchema.safeParse(challenge.payload);
  if (!parsed.success) {
    throw new GoneError(COMMERCIAL_MESSAGES.otp.expired);
  }
  return parsed.data;
}

/** Código errado: grava `otp.failed` (e `otp.locked` na 5ª) na trilha do contrato. */
export async function signatureOtpError(
  tx: Transaction,
  input: {
    result: OtpVerification;
    challenge: Pick<CommercialOtpChallengeRow, 'ulid'>;
    contract: Pick<ContractRow, 'id' | 'ulid'>;
    actor: CommercialEventActor;
    evidence: RequestEvidence;
  },
): Promise<void> {
  const { result } = input;
  if (result.kind !== 'wrong') {
    return;
  }
  const base = {
    documentKey: contractDocumentKey(input.contract.ulid),
    actor: input.actor,
    ip: input.evidence.ip,
    userAgent: input.evidence.userAgent,
    refs: { contractId: input.contract.id },
  };
  await appendCommercialEvent(tx, {
    ...base,
    type: CommercialEventType.OtpFailed,
    data: { challenge: input.challenge.ulid, attempts: result.attempts },
  });
  if (result.locked) {
    await appendCommercialEvent(tx, {
      ...base,
      type: CommercialEventType.OtpLocked,
      data: { challenge: input.challenge.ulid },
    });
  }
}

/** "Muitas tentativas em pouco tempo. Espere 3 minutos e tente de novo." */
export function tooManySignatureCodes(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return COMMERCIAL_MESSAGES.otp.tooMany(minutes === 1 ? '1 minuto' : `${minutes} minutos`);
}
