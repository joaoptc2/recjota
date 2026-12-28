import 'server-only';
import { and, eq } from 'drizzle-orm';
import { reserveOtpSendLimits, reserveOtpVerifyLimit } from '@/server/auth/email-otp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { quotePolicy } from '@/server/authz/policies/quote';
import { assertCan, isClient } from '@/server/authz/policy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import { quoteAcceptances, quoteVersions } from '@/server/db/schema';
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
  AcceptanceChannel,
  CommercialActorKind,
  CommercialEventType,
  CommercialOtpPurpose,
  QuoteStatus,
  QuoteVersionStatus,
} from '@/shared/enums';
import { formatBrDocument } from '@/shared/rules/br-document';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import type { PartySnapshot } from '@/shared/rules/commercial/party';
import {
  acceptanceConsentTexts,
  documentCodeOf,
  type PublicQuoteState,
  publicQuoteState,
  QUOTE_FLOW_MESSAGES,
} from '@/shared/rules/commercial/quote-flow';
import { maskEmail } from '@/shared/rules/evidence';
import { acceptanceCodeRequestSchema, otpConfirmSchema } from '@/shared/schemas/commercial';
import { appendCommercialEvent, type CommercialEventActor, quoteDocumentKey } from './events';
import { documentNumberOf } from './numbering';
import { createCommercialOtpChallenge, sendCommercialOtpMail } from './otp';
import {
  type AcceptanceCodeSent,
  type AcceptanceDone,
  acceptancePayloadOf,
  assertDocumentIntegrity,
  confirmWithChallenge,
  finishConfirmation,
  type PortalAcceptanceContext,
} from './public-quote';
import { loadQuoteParty } from './quote-data';
import { type QuotePlanLine, quotePlanOf } from './quote-plan';
import {
  findQuoteByUlid,
  lockOtpChallengeByUlid,
  lockQuote,
  lockQuoteVersion,
  type QuoteVersionRow,
  type QuoteWithParty,
  quoteRecordOf,
} from './records';

/**
 * Orçamento no portal do cliente (ESPEC-FASES-2-4, D.3, G.2.7 e G.5.4; passo C6): o `client_admin`
 * do cliente vê a versão que vale para ele (a aceita ou a enviada que espera resposta) e aceita com o
 * mesmo núcleo do link (`confirmWithChallenge` → `applyAcceptance`), `channel='portal'`, sem link e
 * com o código no **e-mail da conta**. O portal nunca mostra tela técnica: nada de token, IP, hash ou
 * trilha aqui (o código do documento é o texto curto do PDF, não o hash).
 */

const portalCodeSchema = acceptanceCodeRequestSchema
  .omit({ email: true })
  .extend({ quoteUlid: otpConfirmSchema.shape.challengeUlid });
const portalConfirmSchema = otpConfirmSchema.extend({
  quoteUlid: otpConfirmSchema.shape.challengeUlid,
});

/** Um link que nunca vence nem é revogado: o portal entra na mesma tabela de estados do link. */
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

async function liveVersionOf(
  db: ReturnType<typeof getDb> | Transaction,
  quote: QuoteWithParty,
): Promise<QuoteVersionRow | null> {
  const wanted =
    quote.status === QuoteStatus.Accepted && quote.acceptedVersion !== null
      ? and(eq(quoteVersions.quoteId, quote.id), eq(quoteVersions.version, quote.acceptedVersion))
      : and(eq(quoteVersions.quoteId, quote.id), eq(quoteVersions.status, QuoteVersionStatus.Sent));
  const [version] = await db.select().from(quoteVersions).where(wanted).limit(1);
  return version ?? null;
}

/** Só o portal (cliente com alcance do orçamento); a agência usa o painel. */
async function portalQuote(ctx: RequestContext, quoteUlid: string): Promise<QuoteWithParty> {
  const quote = await findQuoteByUlid(quoteUlid);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(quote));
  if (!isClient(ctx)) {
    throw new ForbiddenError();
  }
  return quote;
}

function portalState(
  quote: QuoteWithParty,
  version: QuoteVersionRow | null,
  clientArchived: boolean,
  now: Date,
): PublicQuoteState {
  return publicQuoteState({
    found: version !== null,
    clientArchived,
    link: PORTAL_LINK,
    quote,
    version,
    now,
  });
}

export interface PortalQuoteDetail {
  quoteUlid: string;
  number: string;
  title: string;
  state: PublicQuoteState;
  version: number;
  issuedOn: string | null;
  validUntil: string | null;
  totalOnceCents: number;
  totalMonthlyCents: number;
  /** Plano de pagamento da versão (C11a: o resumo do topo da página). */
  plan: QuotePlanLine[];
  monthlyDueDay: number | null;
  expiresAt: string | null;
  documentHtml: string | null;
  /** Código curto do documento ("3F2A-91C0-7B1E"). */
  documentCode: string | null;
  contentSha256: string | null;
  contratante: { kind: PartySnapshot['kind']; name: string; document: string | null };
  /** O e-mail da conta, mascarado, que recebe o código. */
  maskedAccountEmail: string | null;
  canAccept: boolean;
  consentTexts: Record<string, string> | null;
  acceptance: {
    signerName: string;
    acceptedAt: string;
    channel: AcceptanceChannel;
    receiptReady: boolean;
  } | null;
  pdfReady: boolean;
}

/** `portalQuoteDetail`: a página do orçamento no portal (403 por ULID de outro cliente). */
export async function portalQuoteDetail(
  ctx: RequestContext,
  quoteUlid: string,
): Promise<PortalQuoteDetail> {
  const quote = await portalQuote(ctx, quoteUlid);
  const user = requireContextUser(ctx);
  const version = await liveVersionOf(getDb(), quote);
  const number = documentNumberOf('quote', quote);
  if (version === null || number === null) {
    throw new NotFoundError(QUOTE_FLOW_MESSAGES.versionNotFound);
  }
  const party = await loadQuoteParty(getDb(), quote);
  const now = await dbClock(getDb());
  const state = portalState(quote, version, party.client?.archived === true, now);
  const [acceptance] = await getDb()
    .select()
    .from(quoteAcceptances)
    .where(eq(quoteAcceptances.quoteId, quote.id))
    .limit(1);
  const contratante = version.contratante as PartySnapshot;
  const canAccept = state === 'open' && quotePolicy.acceptInPortal(ctx, quoteRecordOf(quote));
  return {
    quoteUlid: quote.ulid,
    number,
    title: version.title,
    state,
    version: version.version,
    issuedOn: version.issuedOn,
    validUntil: version.validUntil,
    totalOnceCents: version.totalOnceCents,
    totalMonthlyCents: version.totalMonthlyCents,
    plan: await quotePlanOf(getDb(), version.id),
    monthlyDueDay: version.monthlyDueDay,
    expiresAt: version.expiresAt?.toISOString() ?? null,
    documentHtml: version.documentHtml,
    documentCode: version.contentSha256 === null ? null : documentCodeOf(version.contentSha256),
    contentSha256: version.contentSha256,
    contratante: {
      kind: contratante.kind,
      name: contratante.name,
      document: contratante.document === null ? null : formatBrDocument(contratante.document),
    },
    maskedAccountEmail: user.email ? maskEmail(user.email) : null,
    canAccept,
    consentTexts:
      canAccept && version.contentSha256 !== null
        ? acceptanceConsentTexts({
            number,
            version: version.version,
            contentSha256: version.contentSha256,
            contratante: { kind: contratante.kind, name: contratante.name },
          })
        : null,
    acceptance:
      acceptance === undefined
        ? null
        : {
            signerName: acceptance.signerName,
            acceptedAt: acceptance.acceptedAt.toISOString(),
            channel: acceptance.channel as AcceptanceChannel,
            receiptReady: acceptance.receiptPdfStatus === 'ready',
          },
    pdfReady: version.pdfStatus === 'ready',
  };
}

/** Trava quote → versão viva e relê o estado (mesma ordem do link, sem link). */
async function lockedPortalContext(
  tx: Transaction,
  ctx: RequestContext,
  quote: QuoteWithParty,
): Promise<PortalAcceptanceContext> {
  const lockedQuote = await lockQuote(tx, quote.id);
  const live = await liveVersionOf(tx, lockedQuote);
  const version = live === null ? null : await lockQuoteVersion(tx, live.id);
  if (version === null) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicQuote.versionChanged);
  }
  const party = await loadQuoteParty(tx, lockedQuote);
  const now = await dbClock(tx);
  return {
    quote: lockedQuote,
    version,
    party,
    now,
    state: portalState(lockedQuote, version, party.client?.archived === true, now),
    portalUserId: requireContextUser(ctx).id,
  };
}

function tooManyCodes(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return COMMERCIAL_MESSAGES.otp.tooMany(minutes === 1 ? '1 minuto' : `${minutes} minutos`);
}

async function portalStateError(context: PortalAcceptanceContext): Promise<Error> {
  const M = COMMERCIAL_MESSAGES.publicQuote;
  switch (context.state) {
    case 'client_archived':
      return new GoneError(M.clientArchived);
    case 'canceled':
      return new GoneError(M.canceled);
    case 'expired':
    case 'link_expired':
      return new GoneError(M.expired(context.version.validUntil ?? ''));
    case 'declined':
      return new ConflictError(M.alreadyDeclined(''));
    case 'accepted':
      return new ConflictError(COMMERCIAL_MESSAGES.quote.alreadyAccepted);
    default:
      return new GoneError(M.versionChanged);
  }
}

/**
 * "Enviar código" no portal: `acceptInPortal`, o e-mail é o da conta (sem campo de e-mail), alvo do
 * limite `portal:<versão>:<usuário>`; o resto é o passo 1 do link.
 */
export async function requestPortalAcceptanceCode(
  ctx: RequestContext,
  input: unknown,
): Promise<AcceptanceCodeSent> {
  const data = parseInput(portalCodeSchema, input);
  const quote = await portalQuote(ctx, data.quoteUlid);
  const user = requireContextUser(ctx);
  if (quote.status === QuoteStatus.Sent) {
    assertCan(ctx, quotePolicy, 'acceptInPortal', quoteRecordOf(quote));
  }
  const email = user.email?.trim().toLowerCase() ?? '';
  if (email === '') {
    throw new ConflictError(QUOTE_FLOW_MESSAGES.portalAccountEmail);
  }
  const evidence = await requestEvidence();
  const live = await liveVersionOf(getDb(), quote);
  if (live === null) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicQuote.versionChanged);
  }
  const reservation = await reserveOtpSendLimits(
    { target: `portal:${live.ulid}:${user.id}`, email, ip: evidence.ip },
    tooManyCodes,
  );
  let sent: {
    challenge: { id: number; ulid: string; email: string };
    code: string;
    number: string;
    clientUlid: string | null;
  };
  try {
    sent = await withTransaction(async (tx) => {
      const context = await lockedPortalContext(tx, ctx, quote);
      if (context.state !== 'open') {
        throw await portalStateError(context);
      }
      if (context.version.contentSha256 !== data.contentSha256) {
        throw new ConflictError(COMMERCIAL_MESSAGES.publicQuote.versionChanged);
      }
      // Documento que não confere com o hash do envio não é aceito (C16, C15-05).
      assertDocumentIntegrity(context.quote, context.version);
      const number = documentNumberOf('quote', context.quote) as string;
      const payload = acceptancePayloadOf(
        { ...data, email },
        {
          contratante: context.version.contratante as PartySnapshot,
          number,
          version: context.version.version,
          contentSha256: context.version.contentSha256,
          email,
        },
      );
      const created = await createCommercialOtpChallenge(tx, {
        purpose: CommercialOtpPurpose.QuoteAcceptance,
        quoteVersionId: context.version.id,
        requestedByUserId: user.id,
        email,
        payload,
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        now: context.now,
      });
      await appendCommercialEvent(tx, {
        documentKey: quoteDocumentKey(context.quote.ulid),
        type: CommercialEventType.OtpSent,
        actor: portalActor(ctx, payload.name),
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        data: {
          challenge: created.challenge.ulid,
          channel: AcceptanceChannel.Portal,
          version: context.version.version,
          email: maskEmail(email),
        },
        refs: { quoteId: context.quote.id },
      });
      return {
        challenge: created.challenge,
        code: created.code,
        number,
        clientUlid: context.party.client?.ulid ?? null,
      };
    });
  } catch (error) {
    if (
      error instanceof ValidationError ||
      error instanceof ConflictError ||
      error instanceof GoneError ||
      error instanceof NotFoundError
    ) {
      await reservation.release().catch(() => undefined);
    }
    throw error;
  }
  await sendCommercialOtpMail({
    challenge: sent.challenge,
    code: sent.code,
    recipientName: data.name,
    action: QUOTE_FLOW_MESSAGES.portalCodeAction(sent.number),
    subjectUlid: quote.ulid,
    clientUlid: sent.clientUlid,
  });
  const maskedEmail = maskEmail(email);
  return {
    challengeUlid: sent.challenge.ulid,
    maskedEmail,
    message: COMMERCIAL_MESSAGES.otp.agencyCodeSent(maskedEmail),
    resendInSeconds: 60,
  };
}

/** "Confirmar aceite" no portal: mesmo núcleo do link, `channel='portal'`, `portal_user_id`. */
export async function acceptQuoteInPortal(
  ctx: RequestContext,
  input: unknown,
): Promise<AcceptanceDone> {
  const data = parseInput(portalConfirmSchema, input);
  const quote = await portalQuote(ctx, data.quoteUlid);
  const user = requireContextUser(ctx);
  const evidence = await requestEvidence();
  const reservation = await reserveOtpVerifyLimit(evidence.ip, tooManyCodes);
  let verifying = false;
  try {
    const outcome = await withTransaction(async (tx) => {
      const context = await lockedPortalContext(tx, ctx, quote);
      const challenge = await lockOtpChallengeByUlid(tx, data.challengeUlid);
      if (
        challenge.requestedByUserId !== user.id ||
        challenge.linkId !== null ||
        challenge.purpose !== CommercialOtpPurpose.QuoteAcceptance
      ) {
        throw ValidationError.field('code', COMMERCIAL_MESSAGES.otp.expired);
      }
      if (context.state === 'open' && challenge.quoteVersionId !== context.version.id) {
        throw new GoneError(COMMERCIAL_MESSAGES.publicQuote.versionChanged);
      }
      if (context.state !== 'open' && challenge.consumedAt === null) {
        throw await portalStateError(context);
      }
      return confirmWithChallenge(tx, {
        context,
        challenge,
        code: data.code,
        channel: AcceptanceChannel.Portal,
        evidence,
        actor: portalActor(ctx, user.name ?? ''),
        onVerifying: () => {
          verifying = true;
        },
        causer: ctx,
      });
    });
    return await finishConfirmation(outcome);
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
