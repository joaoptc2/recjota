import 'server-only';
import { and, eq } from 'drizzle-orm';
import { reserveOtpSendLimits, reserveOtpVerifyLimit } from '@/server/auth/email-otp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { contractPolicy } from '@/server/authz/policies/contract';
import { assertCan, isClient } from '@/server/authz/policy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import { contractVersions } from '@/server/db/schema';
import {
  ConflictError,
  ForbiddenError,
  GoneError,
  NotFoundError,
  ValidationError,
} from '@/server/lib/errors';
import { dbClock, requestEvidence } from '@/server/lib/evidence';
import { parseInput } from '@/server/lib/validation';
import {
  CommercialActorKind,
  CommercialEventType,
  CommercialOtpPurpose,
  ContractStatus,
  type ContractVersionStatus,
  SignerParty,
  type SignerStatus,
} from '@/shared/enums';
import {
  CONTRACT_FLOW_MESSAGES,
  earlierPendingCount,
  type PublicContractState,
  publicContractState,
  signatureConsentTexts,
  signerInitials,
} from '@/shared/rules/commercial/contract-flow';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { documentCodeOf } from '@/shared/rules/commercial/quote-flow';
import { maskEmail } from '@/shared/rules/evidence';
import {
  portalSignatureCodeSchema,
  portalSignatureConfirmSchema,
} from '@/shared/schemas/commercial';
import { contractRecordOf, versionSigners } from './contract-data';
import { appendCommercialEvent, type CommercialEventActor, contractDocumentKey } from './events';
import { documentNumberOf } from './numbering';
import { createCommercialOtpChallenge, sendCommercialOtpMail } from './otp';
import {
  assertContractIntegrity,
  ContractIntegrityError,
  confirmSignatureWithChallenge,
  finishSignature,
  releasesSendLimit,
  type SignatureCodeSent,
  type SignatureDone,
  signaturePayloadOf,
} from './public-contract';
import { loadQuoteParty } from './quote-data';
import {
  type ContractRow,
  type ContractSignerRow,
  type ContractVersionRow,
  findContractByUlid,
  findQuoteById,
  lockOtpChallengeByUlid,
} from './records';
import { tooManySignatureCodes } from './signature-otp';
import { agencySealOf, lockSignatureContext, type SignatureContext } from './signatures';

/**
 * Contrato no portal do cliente (ESPEC-FASES-2-4, D.3, G.2.7 e G.5.5; passo C7b): o `client_admin`
 * do cliente vê o contrato enviado ou assinado (nunca o rascunho) e **assina só se o e-mail da
 * conta for o do signatário do contratante** (senão: "A assinatura deste contrato está com …");
 * o código vai para o e-mail da conta e o núcleo é o mesmo do link (`applySignature`,
 * `channel='portal'`). O portal nunca mostra tela técnica: nada de token, IP, trilha ou hash da
 * cadeia (o código do documento é o texto curto da caixa "Li o contrato").
 */

/** O "link" do portal: nunca vence nem é revogado (entra na mesma tabela de estados do link). */
const PORTAL_LINK = Object.freeze({
  revokedAt: null,
  revokedReason: null,
  expiresAt: new Date(8_640_000_000_000_000),
});

function portalActor(ctx: RequestContext, name: string): CommercialEventActor {
  return {
    kind: CommercialActorKind.Signer,
    userId: ctx.user?.id ?? null,
    label: `${name.trim() || 'Cliente'} (portal)`,
  };
}

async function portalContract(ctx: RequestContext, contractUlid: string): Promise<ContractRow> {
  const contract = await findContractByUlid(contractUlid);
  assertCan(ctx, contractPolicy, 'view', contractRecordOf(contract));
  if (!isClient(ctx)) {
    throw new ForbiddenError();
  }
  return contract;
}

/** A versão que vale para o cliente: a assinada, ou a enviada que espera assinaturas. */
async function portalVersionOf(
  db: ReturnType<typeof getDb> | Transaction,
  contract: ContractRow,
): Promise<ContractVersionRow | null> {
  const wanted =
    contract.status === ContractStatus.Signed && contract.signedVersion !== null
      ? contract.signedVersion
      : contract.currentVersion;
  const [version] = await db
    .select()
    .from(contractVersions)
    .where(and(eq(contractVersions.contractId, contract.id), eq(contractVersions.version, wanted)))
    .limit(1);
  return version === undefined || version.frozenAt === null ? null : version;
}

function portalStateOf(context: Omit<SignatureContext, 'quote'>): PublicContractState {
  return publicContractState({
    found: true,
    clientArchived: context.party.client === null || context.party.client.archived,
    link: PORTAL_LINK,
    contract: context.contract,
    version: context.version,
    signer: context.signer,
    earlierPending: earlierPendingCount(context.signers, context.signer.signOrder),
    now: context.now,
  });
}

export interface PortalContractDetail {
  contractUlid: string;
  number: string;
  title: string;
  status: ContractStatus;
  version: number;
  versionStatus: ContractVersionStatus;
  documentHtml: string | null;
  documentCode: string | null;
  contentSha256: string | null;
  agencySeal: string | null;
  signers: Array<{
    party: SignerParty;
    initials: string;
    status: SignerStatus;
    signedAt: string | null;
  }>;
  /** Pode assinar agora (e-mail da conta = o do signatário, na vez dele). */
  canSign: boolean;
  /** "A assinatura deste contrato está com Dr. Paulo Lima. …" (quando o signatário é outra pessoa). */
  signerIsOther: string | null;
  state: PublicContractState;
  maskedAccountEmail: string | null;
  consentTexts: Record<string, string> | null;
  completedAt: string | null;
  pdfReady: boolean;
  finalReady: boolean;
}

/** `portalContractDetail`: a página do contrato no portal (403 por ULID de outro cliente). */
export async function portalContractDetail(
  ctx: RequestContext,
  contractUlid: string,
): Promise<PortalContractDetail> {
  const contract = await portalContract(ctx, contractUlid);
  const user = requireContextUser(ctx);
  const number = documentNumberOf('contract', contract);
  const version = await portalVersionOf(getDb(), contract);
  if (version === null || number === null) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.versionNotFound);
  }
  const signers = await versionSigners(getDb(), version.id);
  const contratante = signers.find((row) => row.party === SignerParty.Contratante) ?? null;
  const quote = await findQuoteById(contract.quoteId);
  const party = await loadQuoteParty(getDb(), quote);
  const now = await dbClock(getDb());
  const state: PublicContractState =
    contratante === null
      ? 'not_found'
      : portalStateOf({ contract, version, signers, signer: contratante, party, now });
  const accountEmail = (user.email ?? '').trim().toLowerCase();
  const isSigner = contratante !== null && contratante.email.trim().toLowerCase() === accountEmail;
  // O HTML guardado só sai se conferir com o hash do envio (C16, achado C15-05): senão a página
  // mostra o aviso, sem o documento e sem "Assinar contrato" (o alerta vai para o log).
  const documentHtml = intactContractHtml(contract, version);
  const canSign =
    documentHtml !== null &&
    isSigner &&
    state === 'open' &&
    contratante !== null &&
    contractPolicy.signInPortal(ctx, contractRecordOf(contract), contratante);
  const contentSha256 = version.contentSha256;
  return {
    contractUlid: contract.ulid,
    number,
    title: contract.title,
    status: contract.status,
    version: version.version,
    versionStatus: version.status,
    documentHtml,
    documentCode: contentSha256 === null ? null : documentCodeOf(contentSha256),
    contentSha256,
    agencySeal: agencySealOf(signers),
    signers: signers.map((row) => ({
      party: row.party,
      initials: signerInitials(row.name),
      status: row.status,
      signedAt: row.signedAt?.toISOString() ?? null,
    })),
    canSign,
    signerIsOther:
      contratante !== null && !isSigner && contract.status === ContractStatus.AwaitingSignatures
        ? COMMERCIAL_MESSAGES.portal.signerIsOther(contratante.name)
        : null,
    state,
    maskedAccountEmail: accountEmail === '' ? null : maskEmail(accountEmail),
    consentTexts:
      canSign && contentSha256 !== null
        ? signatureConsentTexts({ number, version: version.version, contentSha256 })
        : null,
    completedAt: version.completedAt?.toISOString() ?? null,
    pdfReady: version.pdfStatus === 'ready',
    finalReady: version.finalPdfStatus === 'ready',
  };
}

/** O HTML da versão se conferir com o `content_sha256`; `null` (com o alerta no log) se não. */
function intactContractHtml(
  contract: Pick<ContractRow, 'ulid'>,
  version: Pick<ContractVersionRow, 'ulid' | 'documentHtml' | 'contentSha256'>,
): string | null {
  try {
    return assertContractIntegrity(contract, version);
  } catch (error) {
    if (error instanceof ContractIntegrityError) {
      return null;
    }
    throw error;
  }
}

/** Trava a cadeia do signatário do contratante da versão viva e confere o portal (403). */
async function lockPortalContext(
  tx: Transaction,
  ctx: RequestContext,
  contract: ContractRow,
): Promise<{ context: SignatureContext; state: PublicContractState }> {
  const version = await portalVersionOf(tx, contract);
  if (version === null) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicContract.corrected);
  }
  const signers = await versionSigners(tx, version.id);
  const contratante = signers.find((row) => row.party === SignerParty.Contratante);
  if (contratante === undefined) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.signerNotFound);
  }
  const context = await lockSignatureContext(tx, contratante.id);
  const state = portalStateOf(context);
  if (state === 'open') {
    assertCan(
      ctx,
      contractPolicy,
      'signInPortal',
      contractRecordOf(context.contract),
      context.signer,
    );
  } else if (!signerIsAccount(ctx, context.signer)) {
    throw new ForbiddenError(COMMERCIAL_MESSAGES.portal.signerIsOther(context.signer.name));
  }
  return { context, state };
}

function signerIsAccount(ctx: RequestContext, signer: Pick<ContractSignerRow, 'email'>): boolean {
  return (
    (ctx.user?.email ?? '').trim().toLowerCase() === signer.email.trim().toLowerCase() &&
    signer.email.trim() !== ''
  );
}

function portalStateError(state: PublicContractState): Error {
  switch (state) {
    case 'client_archived':
      return new GoneError(CONTRACT_FLOW_MESSAGES.clientArchived);
    case 'canceled':
      return new GoneError(CONTRACT_FLOW_MESSAGES.publicCanceled);
    case 'link_expired':
      return new GoneError(CONTRACT_FLOW_MESSAGES.publicExpired);
    case 'signed':
    case 'already_signed':
      return new ConflictError(CONTRACT_FLOW_MESSAGES.publicAlreadySigned);
    case 'declined':
      return new ConflictError(CONTRACT_FLOW_MESSAGES.publicDeclined);
    case 'waiting_agency':
      return new ConflictError(COMMERCIAL_MESSAGES.contract.agencyFirst);
    default:
      return new GoneError(COMMERCIAL_MESSAGES.publicContract.corrected);
  }
}

/**
 * "Assinar contrato" no portal → "Enviar código": `signInPortal` (e-mail da conta = o do
 * signatário), CPF conferido, caixas e o hash mostrado; o código vai para o e-mail da conta. Alvo
 * do limite `portal-contract:<versão>:<usuário>`.
 */
export async function requestPortalSignatureCode(
  ctx: RequestContext,
  input: unknown,
): Promise<SignatureCodeSent> {
  const data = parseInput(portalSignatureCodeSchema, input);
  const contract = await portalContract(ctx, data.contractUlid);
  const user = requireContextUser(ctx);
  const email = (user.email ?? '').trim().toLowerCase();
  if (email === '') {
    throw new ForbiddenError();
  }
  const evidence = await requestEvidence();
  const live = await portalVersionOf(getDb(), contract);
  if (live === null) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicContract.corrected);
  }
  const reservation = await reserveOtpSendLimits(
    { target: `portal-contract:${live.ulid}:${user.id}`, email, ip: evidence.ip },
    tooManySignatureCodes,
  );
  let sent: {
    challenge: { id: number; ulid: string; email: string };
    code: string;
    number: string;
    clientUlid: string | null;
    signerName: string;
  };
  try {
    sent = await withTransaction(async (tx) => {
      const { context, state } = await lockPortalContext(tx, ctx, contract);
      if (state !== 'open') {
        throw portalStateError(state);
      }
      assertContractIntegrity(context.contract, context.version);
      const number = documentNumberOf('contract', context.contract) as string;
      const payload = signaturePayloadOf(data, {
        signer: context.signer,
        number,
        version: context.version.version,
        contentSha256: context.version.contentSha256 as string,
      });
      const created = await createCommercialOtpChallenge(tx, {
        purpose: CommercialOtpPurpose.ContractSignature,
        contractSignerId: context.signer.id,
        requestedByUserId: user.id,
        email,
        payload: { ...payload },
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        now: context.now,
      });
      await appendCommercialEvent(tx, {
        documentKey: contractDocumentKey(context.contract.ulid),
        type: CommercialEventType.OtpSent,
        actor: portalActor(ctx, context.signer.name),
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        data: {
          challenge: created.challenge.ulid,
          signer: context.signer.ulid,
          channel: 'portal',
          version: context.version.version,
          email: maskEmail(email),
        },
        refs: { contractId: context.contract.id },
      });
      return {
        challenge: created.challenge,
        code: created.code,
        number,
        clientUlid: context.party.client?.ulid ?? null,
        signerName: context.signer.name,
      };
    });
  } catch (error) {
    if (releasesSendLimit(error) || error instanceof ForbiddenError) {
      await reservation.release().catch(() => undefined);
    }
    throw error;
  }
  await sendCommercialOtpMail({
    challenge: sent.challenge,
    code: sent.code,
    recipientName: sent.signerName,
    action: CONTRACT_FLOW_MESSAGES.codeAction(sent.number),
    subjectUlid: contract.ulid,
    clientUlid: sent.clientUlid,
  });
  const maskedEmail = maskEmail(email);
  return {
    challengeUlid: sent.challenge.ulid,
    maskedEmail,
    message: CONTRACT_FLOW_MESSAGES.codeSent(maskedEmail),
    resendInSeconds: 60,
  };
}

/** "Confirmar assinatura" no portal: mesmo núcleo do link, `channel='portal'`. */
export async function signContractInPortal(
  ctx: RequestContext,
  input: unknown,
): Promise<SignatureDone> {
  const data = parseInput(portalSignatureConfirmSchema, input);
  const contract = await portalContract(ctx, data.contractUlid);
  const user = requireContextUser(ctx);
  const evidence = await requestEvidence();
  const reservation = await reserveOtpVerifyLimit(evidence.ip, tooManySignatureCodes);
  let verifying = false;
  try {
    const outcome = await withTransaction(async (tx) => {
      const { context, state } = await lockPortalContext(tx, ctx, contract);
      const challenge = await lockOtpChallengeByUlid(tx, data.challengeUlid);
      if (
        challenge.requestedByUserId !== user.id ||
        challenge.linkId !== null ||
        challenge.purpose !== CommercialOtpPurpose.ContractSignature ||
        challenge.contractSignerId !== context.signer.id
      ) {
        throw ValidationError.field('code', COMMERCIAL_MESSAGES.otp.expired);
      }
      return confirmSignatureWithChallenge(tx, {
        context,
        state,
        challenge,
        code: data.code,
        channel: 'portal',
        evidence,
        actor: portalActor(ctx, user.name ?? context.signer.name),
        onVerifying: () => {
          verifying = true;
        },
        causer: ctx,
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
