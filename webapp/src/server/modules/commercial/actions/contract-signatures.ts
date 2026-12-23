import 'server-only';
import { z } from 'zod';
import { reserveOtpVerifyLimit } from '@/server/auth/email-otp';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { contractPolicy } from '@/server/authz/policies/contract';
import { assertCan } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import {
  ConflictError,
  type DomainError,
  ForbiddenError,
  GoneError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { requestEvidence } from '@/server/lib/evidence';
import { parseInput } from '@/server/lib/validation';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import {
  CommercialActorKind,
  CommercialEventType,
  CommercialOtpPurpose,
  SignerParty,
} from '@/shared/enums';
import {
  CONTRACT_FLOW_MESSAGES,
  SIGNATURE_CONSENT_VERSION,
  signatureConsentTexts,
} from '@/shared/rules/commercial/contract-flow';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { maskEmail } from '@/shared/rules/evidence';
import { agencySignatureConfirmSchema } from '@/shared/schemas/commercial';
import { contractRecordOf, currentContractVersion, versionSigners } from '../contract-data';
import { signerWhatsAppUrl } from '../contract-notify';
import { appendCommercialEvent, type CommercialEventActor, contractDocumentKey } from '../events';
import { documentNumberOf } from '../numbering';
import {
  checkCommercialOtp,
  createCommercialOtpChallenge,
  otpVerificationError,
  sendCommercialOtpMail,
} from '../otp';
import {
  type CommercialOtpChallengeRow,
  type ContractRow,
  findContractByUlid,
  lockOtpChallengeByUlid,
} from '../records';
import { readSignaturePayload, type SignaturePayload, signatureOtpError } from '../signature-otp';
import {
  type AppliedSignature,
  agencyDateAndTime,
  applySignature,
  lockSignatureContext,
  queueSignatureNotices,
  type SignatureContext,
  signatureBlocker,
} from '../signatures';

/**
 * Assinatura pela RecJota (ESPEC-FASES-2-4, G.2.4 e G.5.5; passo C7b): só o representante das
 * Configurações → Comercial (`contracts.sign_for_agency`, o usuário gravado no signatário
 * `contratada` e o e-mail dele), com o código no e-mail dele (limite `agencyOtp`, 5 por hora por
 * usuário). A RecJota assina primeiro (C-D7); a assinatura dela emite o link do contratante e o
 * e-mail `contract-signature-request` (sensível), e devolve o WhatsApp pronto.
 */

const agencyCodeSchema = z.object({
  contractUlid: agencySignatureConfirmSchema.shape.contractUlid,
});

function agencyActor(ctx: RequestContext): CommercialEventActor {
  return {
    kind: CommercialActorKind.User,
    userId: ctx.user?.id ?? null,
    label: `${ctx.user?.name ?? 'Equipe'} (RecJota)`,
  };
}

function tooManyCodes(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return COMMERCIAL_MESSAGES.otp.tooMany(minutes === 1 ? '1 minuto' : `${minutes} minutos`);
}

async function loadForAgencySignature(
  ctx: RequestContext,
  contractUlid: string,
): Promise<ContractRow> {
  const contract = await findContractByUlid(contractUlid);
  assertCan(ctx, contractPolicy, 'view', contractRecordOf(contract));
  assertCan(ctx, contractPolicy, 'signAsAgency', contractRecordOf(contract));
  return contract;
}

/** Trava a cadeia do signatário da RecJota na versão viva e confere quem pede (403). */
async function lockAgencyContext(
  tx: Transaction,
  ctx: RequestContext,
  contract: Pick<ContractRow, 'id' | 'currentVersion'>,
): Promise<SignatureContext> {
  const version = await currentContractVersion(tx, contract);
  if (version === null) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.versionNotFound);
  }
  const signers = await versionSigners(tx, version.id);
  const agency = signers.find((row) => row.party === SignerParty.Contratada);
  if (agency === undefined) {
    throw new ConflictError(COMMERCIAL_MESSAGES.contract.noSigner);
  }
  const context = await lockSignatureContext(tx, agency.id);
  assertCan(ctx, contractPolicy, 'signAsAgency', contractRecordOf(context.contract));
  const user = requireContextUser(ctx);
  if (
    context.signer.userId !== user.id ||
    context.signer.email.trim().toLowerCase() !== (user.email ?? '').trim().toLowerCase()
  ) {
    throw new ForbiddenError(COMMERCIAL_MESSAGES.contract.onlySigner);
  }
  return context;
}

export interface SignatureCodeSent {
  challengeUlid: string;
  maskedEmail: string;
  message: string;
  /** Segundos até "Enviar outro código" valer. */
  resendInSeconds: number;
}

/** "Assinar pela RecJota" → envia o código ao e-mail do representante. */
export async function requestAgencySignatureCode(
  ctx: RequestContext,
  input: unknown,
): Promise<SignatureCodeSent> {
  const user = requireContextUser(ctx);
  const data = parseInput(agencyCodeSchema, input);
  const found = await loadForAgencySignature(ctx, data.contractUlid);
  const limit = await consumeRateLimit(RATE_LIMITS.agencyOtp, `user:${user.id}`);
  if (limit.limited) {
    throw new RateLimitedError(limit.retryAfterSeconds, tooManyCodes(limit.retryAfterSeconds));
  }
  const evidence = await requestEvidence();
  const sent = await withTransaction(async (tx) => {
    const context = await lockAgencyContext(tx, ctx, found);
    const blocker = signatureBlocker(context);
    if (blocker !== null) {
      throw blocker;
    }
    const number = documentNumberOf('contract', context.contract) as string;
    const contentSha256 = context.version.contentSha256 as string;
    const payload: SignaturePayload = {
      contentSha256,
      consentVersion: SIGNATURE_CONSENT_VERSION,
      consentTexts: signatureConsentTexts({
        number,
        version: context.version.version,
        contentSha256,
      }),
      document: context.signer.document,
    };
    const created = await createCommercialOtpChallenge(tx, {
      purpose: CommercialOtpPurpose.AgencySignature,
      contractSignerId: context.signer.id,
      requestedByUserId: user.id,
      email: context.signer.email,
      payload: { ...payload },
      ip: evidence.ip,
      userAgent: evidence.userAgent,
      now: context.now,
    });
    await appendCommercialEvent(tx, {
      documentKey: contractDocumentKey(context.contract.ulid),
      type: CommercialEventType.OtpSent,
      actor: agencyActor(ctx),
      ip: evidence.ip,
      userAgent: evidence.userAgent,
      data: {
        challenge: created.challenge.ulid,
        signer: context.signer.ulid,
        channel: 'agency',
        email: maskEmail(context.signer.email),
      },
      refs: { contractId: context.contract.id },
    });
    return {
      created,
      number,
      clientUlid: context.party.client?.ulid ?? null,
      signerName: context.signer.name,
    };
  });
  await sendCommercialOtpMail({
    challenge: sent.created.challenge,
    code: sent.created.code,
    recipientName: sent.signerName,
    action: CONTRACT_FLOW_MESSAGES.agencyCodeAction(sent.number),
    subjectUlid: found.ulid,
    clientUlid: sent.clientUlid,
  });
  const maskedEmail = maskEmail(sent.created.challenge.email);
  return {
    challengeUlid: sent.created.challenge.ulid,
    maskedEmail,
    message: COMMERCIAL_MESSAGES.otp.agencyCodeSent(maskedEmail),
    resendInSeconds: 60,
  };
}

export interface AgencySignatureDone {
  contractUlid: string;
  number: string;
  completed: boolean;
  message: string;
  /** O link do contratante (só aqui e no e-mail dele) e o WhatsApp pronto. */
  url: string | null;
  whatsAppUrl: string | null;
}

type AgencyOutcome =
  | { kind: 'otp_error'; error: DomainError }
  | { kind: 'done'; applied: AppliedSignature }
  | { kind: 'replay'; contract: ContractRow; number: string };

function challengeMatches(
  challenge: CommercialOtpChallengeRow,
  context: SignatureContext,
  userId: number,
): boolean {
  return (
    challenge.purpose === CommercialOtpPurpose.AgencySignature &&
    challenge.contractSignerId === context.signer.id &&
    challenge.requestedByUserId === userId &&
    challenge.linkId === null
  );
}

/** "Confirmar assinatura" da RecJota (o código que chegou no e-mail do representante). */
export async function confirmAgencySignature(
  ctx: RequestContext,
  input: unknown,
): Promise<AgencySignatureDone> {
  const user = requireContextUser(ctx);
  const data = parseInput(agencySignatureConfirmSchema, input);
  const found = await loadForAgencySignature(ctx, data.contractUlid);
  const evidence = await requestEvidence();
  const reservation = await reserveOtpVerifyLimit(evidence.ip, tooManyCodes);
  let verifying = false;
  try {
    const outcome = await withTransaction(async (tx): Promise<AgencyOutcome> => {
      const context = await lockAgencyContext(tx, ctx, found);
      const challenge = await lockOtpChallengeByUlid(tx, data.challengeUlid);
      if (!challengeMatches(challenge, context, user.id)) {
        throw ValidationError.field('code', COMMERCIAL_MESSAGES.otp.expired);
      }
      if (challenge.consumedAt !== null && context.signer.otpChallengeId === challenge.id) {
        return {
          kind: 'replay',
          contract: context.contract,
          number: documentNumberOf('contract', context.contract) as string,
        };
      }
      const blocker = signatureBlocker(context);
      if (blocker !== null) {
        throw blocker;
      }
      verifying = true;
      const result = await checkCommercialOtp(tx, challenge, data.code, context.now);
      const error = otpVerificationError(result);
      if (error !== null) {
        await signatureOtpError(tx, {
          result,
          challenge,
          contract: context.contract,
          actor: agencyActor(ctx),
          evidence,
        });
        return { kind: 'otp_error', error };
      }
      const payload = readSignaturePayload(challenge);
      if (payload.contentSha256 !== context.version.contentSha256) {
        throw new GoneError(COMMERCIAL_MESSAGES.publicContract.corrected);
      }
      const applied = await applySignature(tx, {
        context,
        challenge,
        channel: 'agency',
        evidence,
        actor: agencyActor(ctx),
        consentTexts: payload.consentTexts,
        causer: ctx,
      });
      return { kind: 'done', applied };
    });
    if (outcome.kind === 'otp_error') {
      throw outcome.error;
    }
    if (outcome.kind === 'replay') {
      return {
        contractUlid: outcome.contract.ulid,
        number: outcome.number,
        completed: false,
        message: CONTRACT_FLOW_MESSAGES.alreadySigned,
        url: null,
        whatsAppUrl: null,
      };
    }
    const { applied } = outcome;
    await queueSignatureNotices(applied);
    const next = applied.next;
    const branding = await getAgencyBranding();
    return {
      contractUlid: applied.contract.ulid,
      number: applied.number,
      completed: applied.completed,
      message: applied.completed
        ? COMMERCIAL_MESSAGES.contract.completed(
            agencyDateAndTime(applied.signer.signedAt ?? new Date()).date,
            agencyDateAndTime(applied.signer.signedAt ?? new Date()).time,
          )
        : next === null
          ? CONTRACT_FLOW_MESSAGES.alreadySigned
          : COMMERCIAL_MESSAGES.contract.signedByAgency(
              applied.number,
              `${next.signer.name} (${maskEmail(next.signer.email)})`,
            ),
      url: next?.url ?? null,
      whatsAppUrl:
        next === null
          ? null
          : signerWhatsAppUrl({
              agencyName: branding.name,
              number: applied.number,
              signer: next.signer,
              phone: null,
              url: next.url,
            }),
    };
  } catch (error) {
    if (!verifying) {
      await reservation.release().catch(() => undefined);
    }
    throw error;
  }
}
