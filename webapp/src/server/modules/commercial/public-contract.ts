import 'server-only';
import { eq } from 'drizzle-orm';
import { reserveOtpSendLimits, reserveOtpVerifyLimit } from '@/server/auth/email-otp';
import { RATE_LIMITS, rateLimitIp, throttle } from '@/server/auth/rate-limit';
import type { RequestContext } from '@/server/authz/context';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import { contractSigners, NotificationType } from '@/server/db/schema';
import {
  ConflictError,
  type DomainError,
  GoneError,
  NotFoundError,
  ValidationError,
} from '@/server/lib/errors';
import { dbClock, type RequestEvidence, requestEvidence } from '@/server/lib/evidence';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { parsePublicToken } from '@/server/modules/public-links/tokens';
import {
  CommercialActorKind,
  CommercialEventType,
  CommercialLinkPurpose,
  CommercialOtpPurpose,
  SignerStatus,
} from '@/shared/enums';
import {
  CONTRACT_FLOW_MESSAGES,
  earlierPendingCount,
  type PublicContractState,
  publicContractState,
  SIGNATURE_CONSENT_VERSION,
  signatureConsentTexts,
} from '@/shared/rules/commercial/contract-flow';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { documentCodeOf } from '@/shared/rules/commercial/quote-flow';
import { maskEmail, sha256Hex } from '@/shared/rules/evidence';
import {
  declineSignatureSchema,
  otpConfirmSchema,
  signatureCodeRequestSchema,
} from '@/shared/schemas/commercial';
import {
  contractNotificationData,
  contractPanelUrl,
  findContractSignerById,
  versionSigners,
} from './contract-data';
import { type ContractPdfFile, finalPdfOrConflict, versionPdfOrConflict } from './contract-pdf';
import { appendCommercialEvent, type CommercialEventActor, contractDocumentKey } from './events';
import { countCommercialLinkOpen, resolveCommercialLink } from './links';
import { addTeamPush, flushQuoteOutbox, notifyQuoteTeam, quoteTeam } from './notify';
import { documentNumberOf } from './numbering';
import {
  checkCommercialOtp,
  createCommercialOtpChallenge,
  otpVerificationError,
  sendCommercialOtpMail,
} from './otp';
import { loadQuoteParty, type QuoteParty } from './quote-data';
import {
  type CommercialLinkRow,
  type CommercialOtpChallengeRow,
  type ContractRow,
  type ContractSignerRow,
  type ContractVersionRow,
  findQuoteById,
  lockCommercialLink,
  lockOtpChallengeByUlid,
} from './records';
import {
  readSignaturePayload,
  type SignaturePayload,
  signatureOtpError,
  tooManySignatureCodes,
} from './signature-otp';
import {
  type AppliedSignature,
  agencyDateAndTime,
  agencySealOf,
  applySignature,
  lockSignatureContext,
  queueSignatureNotices,
  type SignatureContext,
} from './signatures';

/**
 * Link público do contrato (`/contrato/<token>`; ESPEC-FASES-2-4, A.4, A.5, G.2.6 e G.5.5; passo
 * C7b). Quem abre não tem conta: o link é resolvido sem escopo de tenant e **toda** requisição passa
 * pelos limites `commercialLinkIp` (por IP) e `commercialLinkPerLink` (pelo hash do token); o CPF
 * digitado passa por `documentConfirmLink` (5 por link por hora). IP e navegador vêm de
 * `requestEvidence()`; a hora que vale é a do banco. O token em claro nunca vai para log nem evento.
 *
 * O link é do signatário do contratante e só existe depois da assinatura da RecJota (C-D7). Ordem
 * global de travas: quotes → contracts → contract_versions → contract_signers → commercial_links →
 * commercial_otp_challenges. Corridas (duas confirmações, assinatura × correção, × cancelamento)
 * se resolvem nessas travas: quem chega depois relê o estado e recebe 409/410 com o que fazer.
 */

interface ContractLinkContext {
  link: CommercialLinkRow;
  contract: ContractRow;
  version: ContractVersionRow;
  signers: ContractSignerRow[];
  signer: ContractSignerRow;
  party: QuoteParty;
  state: PublicContractState;
  now: Date;
}

const LINK_LABEL_SUFFIX = ' (link)';

function signerActor(name: string | null): CommercialEventActor {
  return {
    kind: CommercialActorKind.Signer,
    label: `${(name ?? '').trim() || 'Cliente'}${LINK_LABEL_SUFFIX}`,
  };
}

async function throttlePublicContract(ip: string, token: unknown): Promise<void> {
  await throttle(RATE_LIMITS.commercialLinkIp, rateLimitIp(ip));
  const tokenHash = parsePublicToken(token);
  if (tokenHash !== null) {
    await throttle(RATE_LIMITS.commercialLinkPerLink, tokenHash);
  }
}

function stateOf(input: {
  link: CommercialLinkRow;
  contract: ContractRow;
  version: ContractVersionRow;
  signers: ContractSignerRow[];
  signer: ContractSignerRow;
  party: QuoteParty;
  now: Date;
}): PublicContractState {
  return publicContractState({
    found: input.signer.contractVersionId === input.version.id,
    clientArchived: input.party.client === null || input.party.client.archived,
    link: input.link,
    contract: input.contract,
    version: input.version,
    signer: input.signer,
    earlierPending: earlierPendingCount(input.signers, input.signer.signOrder),
    now: input.now,
  });
}

/** O link do token com contrato, versão, signatários e o estado da página (sem travas). */
async function loadLinkContext(token: unknown): Promise<ContractLinkContext | null> {
  const resolved = await resolveCommercialLink(token, CommercialLinkPurpose.ContractSignature);
  if (resolved.status === 'not_found' || resolved.link.contractSignerId === null) {
    return null;
  }
  const { link } = resolved;
  const chain = await findContractSignerById(link.contractSignerId as number).catch(() => null);
  if (chain === null) {
    return null;
  }
  const quote = await findQuoteById(chain.contract.quoteId).catch(() => null);
  if (quote === null) {
    return null;
  }
  const party = await loadQuoteParty(getDb(), quote);
  const signers = await versionSigners(getDb(), chain.version.id);
  const now = await dbClock(getDb());
  const base = {
    link,
    contract: chain.contract,
    version: chain.version,
    signers,
    signer: chain.signer,
    party,
    now,
  };
  return { ...base, state: stateOf(base) };
}

async function requireLink(token: unknown): Promise<ContractLinkContext> {
  const context = await loadLinkContext(token);
  if (context === null) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.publicNotFound);
  }
  return context;
}

/** Relê tudo com as travas na ordem global (… → signatários → link). */
async function lockedLinkContext(
  tx: Transaction,
  link: Pick<CommercialLinkRow, 'id' | 'contractSignerId'>,
): Promise<{ context: SignatureContext; link: CommercialLinkRow; state: PublicContractState }> {
  if (link.contractSignerId === null) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.publicNotFound);
  }
  const context = await lockSignatureContext(tx, link.contractSignerId);
  const lockedLink = await lockCommercialLink(tx, link.id);
  const state = stateOf({ ...context, link: lockedLink });
  return { context, link: lockedLink, state };
}

/**
 * O erro de um estado que não aceita ação: 404 inexistente; 410 para o que deixou de valer
 * (corrigido, revogado, cancelado, vencido, cliente arquivado); 409 para o que já foi respondido ou
 * ainda espera a RecJota. Sempre com o texto da tela.
 */
function stateError(state: PublicContractState): DomainError {
  const M = CONTRACT_FLOW_MESSAGES;
  switch (state) {
    case 'not_found':
      return new NotFoundError(M.publicNotFound);
    case 'client_archived':
      return new GoneError(M.clientArchived);
    case 'superseded':
      return new GoneError(COMMERCIAL_MESSAGES.publicContract.corrected);
    case 'revoked':
      return new GoneError(M.publicRevoked);
    case 'canceled':
      return new GoneError(M.publicCanceled);
    case 'link_expired':
      return new GoneError(M.publicExpired);
    case 'signed':
    case 'already_signed':
      return new ConflictError(M.publicAlreadySigned);
    case 'declined':
      return new ConflictError(M.publicDeclined);
    case 'waiting_agency':
      return new ConflictError(COMMERCIAL_MESSAGES.contract.agencyFirst);
    case 'open':
      return new ConflictError(COMMERCIAL_MESSAGES.publicContract.corrected);
  }
}

/** O documento guardado não confere com o hash do envio: 500 com alerta, nada mostrado. */
export class ContractIntegrityError extends Error {
  constructor() {
    super(CONTRACT_FLOW_MESSAGES.integrityBroken);
    this.name = 'ContractIntegrityError';
  }
}

/** O HTML congelado da versão, conferido contra o `content_sha256` do envio. */
export function assertContractIntegrity(
  contract: Pick<ContractRow, 'ulid'>,
  version: Pick<ContractVersionRow, 'ulid' | 'documentHtml' | 'contentSha256'>,
): string {
  const html = version.documentHtml;
  if (
    html === null ||
    version.contentSha256 === null ||
    sha256Hex(html) !== version.contentSha256
  ) {
    logger.error(
      { contract_ulid: contract.ulid, version_ulid: version.ulid, alert: 'commercial_integrity' },
      'Comercial: o documento guardado do contrato não confere com o content_sha256 do envio',
    );
    throw new ContractIntegrityError();
  }
  return html;
}

// ---------------------------------------------------------------------------
// Abrir o link

export interface PublicContractView {
  contractUlid: string;
  number: string;
  version: number;
  title: string;
  documentHtml: string;
  contentSha256: string;
  /** "8C11-…" (o código curto do documento, o mesmo da caixa "Li o contrato"). */
  documentCode: string;
  /** "Assinado pela RecJota em 16/01/2027 às 09:12 (Rafael J., Sócio-administrador)". */
  agencySeal: string | null;
  signer: { name: string; maskedEmail: string };
  /** Os textos exatos das caixas (gravados na assinatura). */
  consentTexts: Record<string, string>;
  whatHappens: string;
  deadlineAt: string | null;
  pdfReady: boolean;
}

export type OpenContractLinkResult =
  | { state: 'open'; view: PublicContractView }
  | {
      state: 'signed' | 'already_signed';
      number: string;
      message: string;
      finalReady: boolean;
    }
  | {
      state: Exclude<PublicContractState, 'open' | 'signed' | 'already_signed'>;
      number: string | null;
      message: string;
    };

/** Conta a abertura (no máximo 1 a cada 10 min, nunca o robô da prévia). Nunca muda estado. */
async function registerOpen(context: ContractLinkContext, evidence: RequestEvidence) {
  try {
    await countCommercialLinkOpen(context.link, evidence.userAgent);
  } catch (error) {
    logger.warn(
      { err: error, contract_ulid: context.contract.ulid, link_ulid: context.link.ulid },
      'Comercial: a abertura do link do contrato não foi contada',
    );
  }
}

/** `openContractLink(token)`: o que a página mostra (só o estado `open` traz o documento). */
export async function openContractLink(token: unknown): Promise<OpenContractLinkResult> {
  const evidence = await requestEvidence();
  await throttlePublicContract(evidence.ip, token);
  const context = await loadLinkContext(token);
  if (context === null) {
    return { state: 'not_found', number: null, message: CONTRACT_FLOW_MESSAGES.publicNotFound };
  }
  const { contract, version, signer, signers, state } = context;
  const number = documentNumberOf('contract', contract);
  if (state === 'signed' || state === 'already_signed') {
    const completedAt = state === 'signed' ? version.completedAt : null;
    const when = completedAt === null ? null : agencyDateAndTime(completedAt);
    return {
      state,
      number: number ?? '',
      message:
        when === null
          ? CONTRACT_FLOW_MESSAGES.publicAlreadySigned
          : CONTRACT_FLOW_MESSAGES.publicSigned(when.date, when.time),
      finalReady: state === 'signed' && version.finalPdfStatus === 'ready',
    };
  }
  if (state !== 'open') {
    return { state, number, message: stateError(state).message };
  }
  if (number === null) {
    return { state: 'not_found', number: null, message: CONTRACT_FLOW_MESSAGES.publicNotFound };
  }
  const documentHtml = assertContractIntegrity(contract, version);
  await registerOpen(context, evidence);
  const contentSha256 = version.contentSha256 as string;
  return {
    state: 'open',
    view: {
      contractUlid: contract.ulid,
      number,
      version: version.version,
      title: contract.title,
      documentHtml,
      contentSha256,
      documentCode: documentCodeOf(contentSha256),
      agencySeal: agencySealOf(signers),
      signer: { name: signer.name, maskedEmail: maskEmail(signer.email) },
      consentTexts: signatureConsentTexts({ number, version: version.version, contentSha256 }),
      whatHappens: COMMERCIAL_MESSAGES.publicContract.whatHappens,
      deadlineAt: version.signingDeadlineAt?.toISOString() ?? null,
      pdfReady: version.pdfStatus === 'ready',
    },
  };
}

// ---------------------------------------------------------------------------
// "Assinar contrato" (passo 1: CPF, caixas e código)

export interface SignatureCodeSent {
  challengeUlid: string;
  maskedEmail: string;
  message: string;
  resendInSeconds: number;
}

/**
 * Confere o CPF digitado contra o do signatário (422 por campo) e monta o payload do desafio com
 * os textos das caixas e o hash mostrado.
 */
export function signaturePayloadOf(
  data: { documentConfirm: string; contentSha256: string },
  input: {
    signer: Pick<ContractSignerRow, 'document'>;
    number: string;
    version: number;
    contentSha256: string;
  },
): SignaturePayload {
  if (data.documentConfirm !== input.signer.document) {
    throw ValidationError.field(
      'documentConfirm',
      COMMERCIAL_MESSAGES.publicContract.documentMismatch,
    );
  }
  if (data.contentSha256 !== input.contentSha256) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicContract.corrected);
  }
  return {
    contentSha256: input.contentSha256,
    consentVersion: SIGNATURE_CONSENT_VERSION,
    consentTexts: signatureConsentTexts({
      number: input.number,
      version: input.version,
      contentSha256: input.contentSha256,
    }),
    document: input.signer.document,
  };
}

/** Os erros que devolvem as vagas do limite de envio de código (nada foi enviado). */
export function releasesSendLimit(error: unknown): boolean {
  return (
    error instanceof ValidationError ||
    error instanceof ConflictError ||
    error instanceof GoneError ||
    error instanceof NotFoundError
  );
}

export async function requestSignatureCode(
  token: unknown,
  input: unknown,
): Promise<SignatureCodeSent> {
  const evidence = await requestEvidence();
  await throttlePublicContract(evidence.ip, token);
  const data = parseInput(signatureCodeRequestSchema, input);
  const context = await requireLink(token);
  if (context.state !== 'open') {
    throw stateError(context.state);
  }
  await throttle(RATE_LIMITS.documentConfirmLink, `link:${context.link.ulid}`);
  const reservation = await reserveOtpSendLimits(
    {
      target: `contract-link:${context.link.ulid}`,
      email: context.signer.email,
      ip: evidence.ip,
    },
    tooManySignatureCodes,
  );
  let sent: {
    challenge: CommercialOtpChallengeRow;
    code: string;
    number: string;
    signerName: string;
  };
  try {
    sent = await withTransaction(async (tx) => {
      const locked = await lockedLinkContext(tx, context.link);
      if (locked.state !== 'open') {
        throw stateError(locked.state);
      }
      const { contract, version, signer } = locked.context;
      // Documento que não confere com o hash do envio não é assinado (C16, C15-05).
      assertContractIntegrity(contract, version);
      const number = documentNumberOf('contract', contract) as string;
      const payload = signaturePayloadOf(data, {
        signer,
        number,
        version: version.version,
        contentSha256: version.contentSha256 as string,
      });
      const created = await createCommercialOtpChallenge(tx, {
        purpose: CommercialOtpPurpose.ContractSignature,
        linkId: locked.link.id,
        contractSignerId: signer.id,
        email: signer.email,
        payload: { ...payload },
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        now: locked.context.now,
      });
      await appendCommercialEvent(tx, {
        documentKey: contractDocumentKey(contract.ulid),
        type: CommercialEventType.OtpSent,
        actor: signerActor(signer.name),
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        data: {
          challenge: created.challenge.ulid,
          link: locked.link.ulid,
          signer: signer.ulid,
          version: version.version,
          email: maskEmail(signer.email),
        },
        refs: { contractId: contract.id },
      });
      return { challenge: created.challenge, code: created.code, number, signerName: signer.name };
    });
  } catch (error) {
    if (releasesSendLimit(error)) {
      await reservation.release().catch(() => undefined);
    }
    throw error;
  }
  await sendCommercialOtpMail({
    challenge: sent.challenge,
    code: sent.code,
    recipientName: sent.signerName,
    action: CONTRACT_FLOW_MESSAGES.codeAction(sent.number),
    subjectUlid: context.contract.ulid,
    clientUlid: context.party.client?.ulid ?? null,
  });
  const maskedEmail = maskEmail(sent.challenge.email);
  return {
    challengeUlid: sent.challenge.ulid,
    maskedEmail,
    message: CONTRACT_FLOW_MESSAGES.codeSent(maskedEmail),
    resendInSeconds: 60,
  };
}

// ---------------------------------------------------------------------------
// "Confirmar assinatura" (passo 2)

export interface SignatureDone {
  contractUlid: string;
  number: string;
  completed: boolean;
  signerName: string;
  signedAt: string;
  maskedEmail: string;
  message: string;
}

export type SignatureOutcome =
  | { kind: 'otp_error'; error: DomainError }
  | { kind: 'done'; applied: AppliedSignature }
  | { kind: 'replay'; contract: ContractRow; signer: ContractSignerRow; completed: boolean };

function doneView(input: {
  contract: ContractRow;
  signer: ContractSignerRow;
  completed: boolean;
}): SignatureDone {
  const number = documentNumberOf('contract', input.contract) ?? '';
  const maskedEmail = maskEmail(input.signer.email);
  return {
    contractUlid: input.contract.ulid,
    number,
    completed: input.completed,
    signerName: input.signer.name,
    signedAt: (input.signer.signedAt ?? new Date()).toISOString(),
    maskedEmail,
    message: input.completed
      ? COMMERCIAL_MESSAGES.publicContract.done(number, maskedEmail)
      : CONTRACT_FLOW_MESSAGES.publicAlreadySigned,
  };
}

/** Finaliza depois do commit: erro do código (422) ou os avisos e a tela "Pronto". */
export async function finishSignature(outcome: SignatureOutcome): Promise<SignatureDone> {
  if (outcome.kind === 'otp_error') {
    throw outcome.error;
  }
  if (outcome.kind === 'replay') {
    return doneView(outcome);
  }
  await queueSignatureNotices(outcome.applied);
  return doneView({
    contract: outcome.applied.contract,
    signer: outcome.applied.signer,
    completed: outcome.applied.completed,
  });
}

/**
 * O núcleo da confirmação comum ao link e ao portal, com o desafio **já travado**: desafio já
 * consumido por esta assinatura devolve "Pronto" (duplo toque); código errado grava a tentativa e
 * devolve o erro (a transação confirma a contagem); certo: confere o hash e assina.
 */
export async function confirmSignatureWithChallenge(
  tx: Transaction,
  input: {
    context: SignatureContext;
    state: PublicContractState;
    challenge: CommercialOtpChallengeRow;
    code: string;
    channel: 'link' | 'portal';
    evidence: RequestEvidence;
    actor: CommercialEventActor;
    onVerifying: () => void;
    causer: RequestContext | null;
  },
): Promise<SignatureOutcome> {
  const { context, challenge } = input;
  if (challenge.consumedAt !== null && context.signer.otpChallengeId === challenge.id) {
    return {
      kind: 'replay',
      contract: context.contract,
      signer: context.signer,
      completed: context.contract.status === 'signed',
    };
  }
  if (input.state !== 'open') {
    throw stateError(input.state);
  }
  input.onVerifying();
  const result = await checkCommercialOtp(tx, challenge, input.code, context.now);
  const error = otpVerificationError(result);
  if (error !== null) {
    await signatureOtpError(tx, {
      result,
      challenge,
      contract: context.contract,
      actor: input.actor,
      evidence: input.evidence,
    });
    return { kind: 'otp_error', error };
  }
  const payload = readSignaturePayload(challenge);
  if (
    payload.contentSha256 !== context.version.contentSha256 ||
    payload.document !== context.signer.document
  ) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicContract.corrected);
  }
  const applied = await applySignature(tx, {
    context,
    challenge,
    channel: input.channel,
    evidence: input.evidence,
    actor: input.actor,
    consentTexts: payload.consentTexts,
    causer: input.causer,
  });
  return { kind: 'done', applied };
}

/**
 * Passo 2 pelo link, `otpVerifyIp`: travas na ordem global e o desafio por último; o código errado
 * conta e responde 422 depois do commit; a corrida perdida (correção, cancelamento, outra
 * confirmação) responde 409/410 e nada é assinado.
 */
export async function confirmSignature(token: unknown, input: unknown): Promise<SignatureDone> {
  const evidence = await requestEvidence();
  await throttlePublicContract(evidence.ip, token);
  const data = parseInput(otpConfirmSchema, input);
  const context = await requireLink(token);
  const reservation = await reserveOtpVerifyLimit(evidence.ip, tooManySignatureCodes);
  let verifying = false;
  try {
    const outcome = await withTransaction(async (tx) => {
      const locked = await lockedLinkContext(tx, context.link);
      const challenge = await lockOtpChallengeByUlid(tx, data.challengeUlid);
      if (
        challenge.linkId !== locked.link.id ||
        challenge.purpose !== CommercialOtpPurpose.ContractSignature ||
        challenge.contractSignerId !== locked.context.signer.id
      ) {
        throw ValidationError.field('code', COMMERCIAL_MESSAGES.otp.expired);
      }
      return confirmSignatureWithChallenge(tx, {
        context: locked.context,
        state: locked.state,
        challenge,
        code: data.code,
        channel: 'link',
        evidence,
        actor: signerActor(locked.context.signer.name),
        onVerifying: () => {
          verifying = true;
        },
        causer: null,
      });
    });
    return await finishSignature(outcome);
  } catch (error) {
    if (!verifying) {
      await reservation.release().catch(() => undefined);
    }
    if (error instanceof NotFoundError && !verifying) {
      throw ValidationError.field('code', COMMERCIAL_MESSAGES.otp.expired);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// "Não vou assinar"

/**
 * "Não vou assinar" (motivo opcional, até 500): o signatário fica `declined`, a equipe recebe a
 * notificação `ContractSignerDeclined`, o e-mail e o push. O contrato continua aguardando: a
 * agência corrige (versão nova, links novos) ou cancela. `commercialPublicAction` (5 por dia).
 */
export async function declineSignature(
  token: unknown,
  input: unknown,
): Promise<{ message: string }> {
  const evidence = await requestEvidence();
  await throttlePublicContract(evidence.ip, token);
  const data = parseInput(declineSignatureSchema, input);
  const context = await requireLink(token);
  if (context.state !== 'open' && context.state !== 'waiting_agency') {
    throw stateError(context.state);
  }
  await throttle(RATE_LIMITS.commercialPublicAction, `contract-link:${context.link.ulid}`);
  const done = await withTransaction(async (tx) => {
    const locked = await lockedLinkContext(tx, context.link);
    if (locked.state !== 'open' && locked.state !== 'waiting_agency') {
      throw stateError(locked.state);
    }
    const { quote, contract, signer, party, now } = locked.context;
    SignerStatus.assertCanTransitionTo(signer.status, SignerStatus.Declined);
    const reason = data.reason ?? null;
    await tx
      .update(contractSigners)
      .set({ status: SignerStatus.Declined, declinedAt: now, declineReason: reason })
      .where(eq(contractSigners.id, signer.id));
    await appendCommercialEvent(tx, {
      documentKey: contractDocumentKey(contract.ulid),
      type: CommercialEventType.ContractSignerDeclined,
      actor: signerActor(signer.name),
      ip: evidence.ip,
      userAgent: evidence.userAgent,
      data: {
        signer: signer.ulid,
        link: locked.link.ulid,
        hasReason: reason !== null,
        reasonSha256: reason === null ? null : sha256Hex(reason),
      },
      refs: { contractId: contract.id },
    });
    const number = documentNumberOf('contract', contract) as string;
    const team = await quoteTeam(tx, quote, party);
    await notifyQuoteTeam(
      tx,
      NotificationType.ContractSignerDeclined,
      team,
      contractNotificationData(contract, quote, party, {
        number,
        signer_name: signer.name,
      }),
    );
    return { contract, signer, party, team, number, reason };
  });
  const outbox = new MailOutbox();
  const client = done.party.client;
  if (client !== null) {
    for (const person of done.team) {
      outbox.add(
        'contract-signer-declined',
        person.email,
        {
          clientName: client.name,
          contractUlid: done.contract.ulid,
          number: done.number,
          signerName: done.signer.name,
          reason: done.reason,
          contractUrl: contractPanelUrl(done.contract.ulid),
        },
        { clientUlid: client.ulid },
      );
    }
    await addTeamPush(outbox, done.team, done.party, {
      title: `Assinatura recusada — ${client.name}`.slice(0, 120),
      body: `${done.signer.name} informou que não vai assinar o contrato ${done.number}. Corrija ou cancele o contrato.`.slice(
        0,
        180,
      ),
      url: `/painel/comercial/contratos/${done.contract.ulid}`,
      tag: `contrato-recusado-${done.contract.ulid}`.slice(0, 64),
    });
  }
  await flushQuoteOutbox(outbox, done.contract.ulid, 'recusa da assinatura');
  return { message: COMMERCIAL_MESSAGES.publicContract.declined };
}

// ---------------------------------------------------------------------------
// PDFs pelo link

/**
 * `GET /contrato/<token>/pdf`: o PDF que a página oferece — o final assinado quando todos
 * assinaram ("Baixar contrato assinado"), senão o da versão enviada ("Baixar PDF"). Link que deixou
 * de valer → 404/410 conforme o estado.
 */
export async function resolvePublicContractPdf(token: unknown): Promise<ContractPdfFile> {
  const evidence = await requestEvidence();
  await throttlePublicContract(evidence.ip, token);
  const context = await requireLink(token);
  const number = documentNumberOf('contract', context.contract);
  if (number === null) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.publicNotFound);
  }
  if (context.state === 'signed') {
    return finalPdfOrConflict(context.version, number);
  }
  if (
    context.state === 'open' ||
    context.state === 'already_signed' ||
    context.state === 'waiting_agency'
  ) {
    return versionPdfOrConflict(context.version, number);
  }
  throw stateError(context.state);
}

export type { ContractLinkContext };
