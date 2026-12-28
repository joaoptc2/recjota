import 'server-only';
import { and, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { reserveOtpSendLimits, reserveOtpVerifyLimit } from '@/server/auth/email-otp';
import { RATE_LIMITS, rateLimitIp, throttle } from '@/server/auth/rate-limit';
import type { RequestContext } from '@/server/authz/context';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  commercialEvents,
  NotificationType,
  quoteAcceptances,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import { formatDate, formatTime } from '@/server/lib/dates';
import {
  ConflictError,
  type DomainError,
  GoneError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { dbClock, type RequestEvidence, requestEvidence } from '@/server/lib/evidence';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { parsePublicToken } from '@/server/modules/public-links/tokens';
import {
  AcceptanceChannel,
  CommercialActorKind,
  CommercialEventType,
  CommercialLinkPurpose,
  CommercialOtpPurpose,
  QuoteStatus,
} from '@/shared/enums';
import {
  AGENCY_TIMEZONE,
  agencyToday,
  endOfAgencyDay,
  startOfLocalDay,
} from '@/shared/rules/agency-time';
import { formatBrDocument } from '@/shared/rules/br-document';
import {
  COMMERCIAL_MESSAGES,
  QUOTE_DECLINE_REASON_LABELS,
} from '@/shared/rules/commercial/messages';
import type { PartySnapshot } from '@/shared/rules/commercial/party';
import {
  ACCEPTANCE_CONSENT_VERSION,
  acceptanceConsentTexts,
  documentCodeOf,
  type PublicQuoteState,
  publicQuoteState,
  QUOTE_FLOW_MESSAGES,
} from '@/shared/rules/commercial/quote-flow';
import { maskEmail, sha256Hex } from '@/shared/rules/evidence';
import {
  type AcceptanceCodeRequestData,
  acceptanceCodeRequestSchema,
  declineQuoteSchema,
  otpConfirmSchema,
  requestQuoteChangeSchema,
  requestUpdatedQuoteSchema,
} from '@/shared/schemas/commercial';
import { type AppliedAcceptance, applyAcceptance, queueAcceptanceNotices } from './acceptance';
import { appendCommercialEvent, type CommercialEventActor, quoteDocumentKey } from './events';
import { countCommercialLinkOpen, resolveCommercialLink } from './links';
import {
  flushQuoteOutbox,
  notifyQuoteTeam,
  quoteNotificationData,
  quotePanelUrl,
  quoteTeam,
} from './notify';
import { documentNumberOf } from './numbering';
import {
  checkCommercialOtp,
  consumeCommercialOtp,
  createCommercialOtpChallenge,
  otpVerificationError,
  sendCommercialOtpMail,
} from './otp';
import { type QuotePdfFile, receiptPdfOrConflict, versionPdfOrConflict } from './pdf-job';
import { loadQuoteParty, partyName, type QuoteParty } from './quote-data';
import { type QuotePlanLine, quotePlanOf } from './quote-plan';
import {
  type CommercialLinkRow,
  type CommercialOtpChallengeRow,
  findQuoteById,
  lockCommercialLink,
  lockOtpChallengeByUlid,
  lockQuote,
  lockQuoteVersion,
  type QuoteAcceptanceRow,
  type QuoteVersionRow,
  type QuoteWithParty,
} from './records';

/**
 * Link público do orçamento (`/orcamento/<token>`; ESPEC-FASES-2-4, A.4, A.5, G.2.5 e G.5.4; passo
 * C6). Quem abre não tem conta: o link é resolvido sem escopo de tenant e **toda** requisição passa
 * pelos limites `commercialLinkIp` (por IP) e `commercialLinkPerLink` (pelo hash do token). IP e
 * navegador vêm de `requestEvidence()`; a hora que vale é a do banco (`dbClock`). O token em claro
 * nunca vai para o log nem para evento (só o ULID do link); o código por e-mail nunca sai daqui.
 *
 * Ordem global de travas (A.3): quotes → quote_versions → commercial_links → commercial_otp_challenges.
 * Corridas (aceite × revisão, × vencimento às 23:59:59, × cancelamento, dois aceites) se resolvem
 * na trava do orçamento: quem chega depois relê o estado e recebe 409/410 com o que fazer.
 */

// ---------------------------------------------------------------------------
// Estado do link

interface LinkContext {
  link: CommercialLinkRow;
  quote: QuoteWithParty;
  version: QuoteVersionRow;
  party: QuoteParty;
  state: PublicQuoteState;
  now: Date;
}

const LINK_LABEL_SUFFIX = ' (link)';

function signerActor(name: string | null): CommercialEventActor {
  return {
    kind: CommercialActorKind.Signer,
    label: `${(name ?? '').trim() || 'Cliente'}${LINK_LABEL_SUFFIX}`,
  };
}

/** Limites de toda requisição pública do orçamento (antes de qualquer consulta). */
async function throttlePublicQuote(ip: string, token: unknown): Promise<void> {
  await throttle(RATE_LIMITS.commercialLinkIp, rateLimitIp(ip));
  const tokenHash = parsePublicToken(token);
  if (tokenHash !== null) {
    await throttle(RATE_LIMITS.commercialLinkPerLink, tokenHash);
  }
}

async function versionOfLink(link: CommercialLinkRow): Promise<QuoteVersionRow | null> {
  if (link.quoteVersionId === null) {
    return null;
  }
  const [version] = await getDb()
    .select()
    .from(quoteVersions)
    .where(eq(quoteVersions.id, link.quoteVersionId))
    .limit(1);
  return version ?? null;
}

/** O link do token com orçamento, versão, partes e o estado da página (sem travas). */
async function loadLinkContext(token: unknown): Promise<LinkContext | null> {
  const resolved = await resolveCommercialLink(token, CommercialLinkPurpose.QuoteAcceptance);
  if (resolved.status === 'not_found' || resolved.link.quoteId === null) {
    return null;
  }
  const { link } = resolved;
  const quoteId = link.quoteId;
  if (quoteId === null) {
    return null;
  }
  const quote = await findQuoteById(quoteId).catch((error: unknown) => {
    if (error instanceof NotFoundError) {
      return null;
    }
    throw error;
  });
  const version = await versionOfLink(link);
  if (quote === null || version === null || version.quoteId !== quote.id) {
    return null;
  }
  const party = await loadQuoteParty(getDb(), quote);
  const now = await dbClock(getDb());
  const state = publicQuoteState({
    found: true,
    clientArchived: party.client?.archived === true,
    link,
    quote,
    version,
    now,
  });
  return { link, quote, version, party, state, now };
}

function validUntilLabel(version: Pick<QuoteVersionRow, 'expiresAt' | 'validUntil'>): string {
  if (version.expiresAt !== null) {
    return formatDate(version.expiresAt, AGENCY_TIMEZONE);
  }
  return version.validUntil === null ? '' : formatDate(`${version.validUntil}T12:00:00Z`, 'UTC');
}

async function acceptanceOfQuote(
  db: ReturnType<typeof getDb> | Transaction,
  quoteId: number,
): Promise<QuoteAcceptanceRow | null> {
  const [acceptance] = await db
    .select()
    .from(quoteAcceptances)
    .where(eq(quoteAcceptances.quoteId, quoteId))
    .limit(1);
  return acceptance ?? null;
}

/**
 * O erro de um estado que não aceita ação (aceite, recusa, ajuste): 404 inexistente; 410 para o que
 * deixou de valer (substituído, revogado, cancelado, vencido, cliente arquivado); 409 para o que já
 * foi respondido (aceito, recusado). Sempre com o texto da tela (o que aconteceu e o que fazer).
 */
async function stateError(
  context: Pick<LinkContext, 'state' | 'quote' | 'version'>,
  db: ReturnType<typeof getDb> | Transaction = getDb(),
): Promise<DomainError> {
  const M = COMMERCIAL_MESSAGES.publicQuote;
  switch (context.state) {
    case 'not_found':
      return new NotFoundError(M.notFound);
    case 'client_archived':
      return new GoneError(M.clientArchived);
    case 'superseded':
      return new GoneError(M.superseded);
    case 'revoked':
      return new GoneError(M.revoked);
    case 'canceled':
      return new GoneError(M.canceled);
    case 'link_expired':
    case 'expired':
      return new GoneError(M.expired(validUntilLabel(context.version)));
    case 'declined':
      return new ConflictError(
        M.alreadyDeclined(
          context.quote.declinedAt === null
            ? ''
            : formatDate(context.quote.declinedAt, AGENCY_TIMEZONE),
        ),
      );
    case 'accepted': {
      const acceptance = await acceptanceOfQuote(db, context.quote.id);
      return new ConflictError(
        acceptance === null
          ? COMMERCIAL_MESSAGES.quote.alreadyAccepted
          : M.acceptedByOther(
              acceptance.signerName,
              `${formatDate(acceptance.acceptedAt, AGENCY_TIMEZONE)} às ${formatTime(acceptance.acceptedAt, AGENCY_TIMEZONE)}`,
            ),
      );
    }
    case 'open':
      return new ConflictError(M.versionChanged);
  }
}

/** Relê o estado com as travas já tomadas (quote → version → link) e o relógio do banco. */
async function lockedContext(
  tx: Transaction,
  link: Pick<CommercialLinkRow, 'id' | 'quoteId' | 'quoteVersionId'>,
): Promise<LinkContext> {
  if (link.quoteId === null || link.quoteVersionId === null) {
    throw new NotFoundError(COMMERCIAL_MESSAGES.publicQuote.notFound);
  }
  const quote = await lockQuote(tx, link.quoteId);
  const version = await lockQuoteVersion(tx, link.quoteVersionId);
  const lockedLink = await lockCommercialLink(tx, link.id);
  const party = await loadQuoteParty(tx, quote);
  const now = await dbClock(tx);
  const state = publicQuoteState({
    found: version.quoteId === quote.id,
    clientArchived: party.client?.archived === true,
    link: lockedLink,
    quote,
    version,
    now,
  });
  return { link: lockedLink, quote, version, party, state, now };
}

async function requireLink(token: unknown): Promise<LinkContext> {
  const context = await loadLinkContext(token);
  if (context === null) {
    throw new NotFoundError(COMMERCIAL_MESSAGES.publicQuote.notFound);
  }
  return context;
}

// ---------------------------------------------------------------------------
// Abrir o link

export interface PublicQuoteView {
  quoteUlid: string;
  versionUlid: string;
  number: string;
  version: number;
  title: string;
  /** O HTML guardado no envio, conferido contra `content_sha256` antes de sair. */
  documentHtml: string;
  contentSha256: string;
  /** "3F2A-91C0-7B1E". */
  documentCode: string;
  issuedOn: string | null;
  validUntil: string | null;
  expiresAt: string | null;
  totalOnceCents: number;
  totalMonthlyCents: number;
  /** Plano de pagamento da versão (C11a: o resumo do topo da página). */
  plan: QuotePlanLine[];
  /** Dia do vencimento do fee mensal (1–28), quando há fee. */
  monthlyDueDay: number | null;
  contratante: { kind: PartySnapshot['kind']; name: string; document: string | null };
  /** Destinatário do link (nome e e-mail sugeridos no passo 1). */
  recipient: { name: string | null; email: string | null };
  /** Os textos exatos das caixas (gravados no aceite). */
  consentTexts: Record<string, string>;
  pdfReady: boolean;
}

export type OpenQuoteLinkResult =
  | { state: 'open'; view: PublicQuoteView }
  | {
      state: 'accepted';
      number: string;
      message: string;
      receipt: {
        acceptedAt: string;
        signerName: string;
        maskedEmail: string | null;
        receiptReady: boolean;
      };
    }
  | { state: 'declined' | 'expired' | 'link_expired'; number: string | null; message: string }
  | {
      state: 'not_found' | 'client_archived' | 'superseded' | 'revoked' | 'canceled';
      message: string;
    };

/** O documento guardado não confere com o hash do envio: 500 com alerta, nada mostrado. */
export class CommercialIntegrityError extends Error {
  constructor() {
    super(QUOTE_FLOW_MESSAGES.integrityBroken);
    this.name = 'CommercialIntegrityError';
  }
}

/**
 * O HTML congelado da versão, conferido contra o `content_sha256` do envio. Também antes de
 * mandar o código do aceite (C16, achado C15-05): ninguém aceita um documento que não confere.
 */
export function assertDocumentIntegrity(
  quote: Pick<QuoteWithParty, 'ulid'>,
  version: Pick<QuoteVersionRow, 'ulid' | 'documentHtml' | 'contentSha256'>,
): string {
  const html = version.documentHtml;
  if (
    html === null ||
    version.contentSha256 === null ||
    sha256Hex(html) !== version.contentSha256
  ) {
    logger.error(
      { quote_ulid: quote.ulid, version_ulid: version.ulid, alert: 'commercial_integrity' },
      'Comercial: o documento guardado do orçamento não confere com o content_sha256 do envio',
    );
    throw new CommercialIntegrityError();
  }
  return html;
}

/** Conta a abertura (no máximo 1 a cada 10 min, nunca o robô da prévia) e grava `quote.link_opened`. */
async function registerOpen(context: LinkContext, evidence: RequestEvidence): Promise<void> {
  try {
    const counted = await countCommercialLinkOpen(context.link, evidence.userAgent);
    if (!counted) {
      return;
    }
    await withTransaction(async (tx) => {
      await lockQuote(tx, context.quote.id);
      await appendCommercialEvent(tx, {
        documentKey: quoteDocumentKey(context.quote.ulid),
        type: CommercialEventType.QuoteLinkOpened,
        actor: signerActor(context.link.recipientName),
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        data: { link: context.link.ulid, version: context.version.version },
        refs: { quoteId: context.quote.id },
      });
    });
  } catch (error) {
    // Abrir nunca muda estado de negócio: falhar a contagem não impede ver o orçamento.
    logger.warn(
      { err: error, quote_ulid: context.quote.ulid, link_ulid: context.link.ulid },
      'Comercial: a abertura do link do orçamento não foi contada',
    );
  }
}

/**
 * `openQuoteLink(token)`: o que a página mostra. Só o estado `open` traz o documento (conferido por
 * hash) e conta a abertura; o aceito mostra o comprovante a quem abre o link da versão aceita.
 */
export async function openQuoteLink(token: unknown): Promise<OpenQuoteLinkResult> {
  const evidence = await requestEvidence();
  await throttlePublicQuote(evidence.ip, token);
  const context = await loadLinkContext(token);
  const M = COMMERCIAL_MESSAGES.publicQuote;
  if (context === null) {
    return { state: 'not_found', message: M.notFound };
  }
  const { quote, version, link } = context;
  const number = documentNumberOf('quote', quote);
  switch (context.state) {
    case 'not_found':
      return { state: 'not_found', message: M.notFound };
    case 'client_archived':
      return { state: 'client_archived', message: M.clientArchived };
    case 'superseded':
      return { state: 'superseded', message: M.superseded };
    case 'revoked':
      return { state: 'revoked', message: M.revoked };
    case 'canceled':
      return { state: 'canceled', message: M.canceled };
    case 'link_expired':
    case 'expired':
      return { state: context.state, number, message: M.expired(validUntilLabel(version)) };
    case 'declined':
      return {
        state: 'declined',
        number,
        message: ((await stateError(context)) as ConflictError).message,
      };
    case 'accepted': {
      const acceptance = await acceptanceOfQuote(getDb(), quote.id);
      if (acceptance === null || number === null) {
        return { state: 'superseded', message: M.superseded };
      }
      const maskedEmail =
        acceptance.signerEmail === null || acceptance.emailVerifiedAt === null
          ? null
          : maskEmail(acceptance.signerEmail);
      return {
        state: 'accepted',
        number,
        message: M.alreadyAccepted(
          formatDate(acceptance.acceptedAt, AGENCY_TIMEZONE),
          formatTime(acceptance.acceptedAt, AGENCY_TIMEZONE),
          acceptance.signerName,
          maskedEmail ?? '',
        ),
        receipt: {
          acceptedAt: acceptance.acceptedAt.toISOString(),
          signerName: acceptance.signerName,
          maskedEmail,
          receiptReady: acceptance.receiptPdfStatus === 'ready',
        },
      };
    }
    case 'open':
      break;
  }
  if (number === null) {
    return { state: 'not_found', message: M.notFound };
  }
  const documentHtml = assertDocumentIntegrity(quote, version);
  await registerOpen(context, evidence);
  const contratante = version.contratante as PartySnapshot;
  return {
    state: 'open',
    view: {
      quoteUlid: quote.ulid,
      versionUlid: version.ulid,
      number,
      version: version.version,
      title: version.title,
      documentHtml,
      contentSha256: version.contentSha256 as string,
      documentCode: documentCodeOf(version.contentSha256 as string),
      issuedOn: version.issuedOn,
      validUntil: version.validUntil,
      expiresAt: version.expiresAt?.toISOString() ?? null,
      totalOnceCents: version.totalOnceCents,
      totalMonthlyCents: version.totalMonthlyCents,
      plan: await quotePlanOf(getDb(), version.id),
      monthlyDueDay: version.monthlyDueDay,
      contratante: {
        kind: contratante.kind,
        name: contratante.name,
        document: contratante.document === null ? null : formatBrDocument(contratante.document),
      },
      recipient: { name: link.recipientName, email: link.recipientEmail },
      consentTexts: acceptanceConsentTexts({
        number,
        version: version.version,
        contentSha256: version.contentSha256 as string,
        contratante: { kind: contratante.kind, name: contratante.name },
      }),
      pdfReady: version.pdfStatus === 'ready',
    },
  };
}

// ---------------------------------------------------------------------------
// Quem aceita (passo 1)

/** O que o desafio guarda e o aceite grava quando o código confere (A.5). */
const acceptancePayloadSchema = z.object({
  name: z.string().min(1),
  document: z.string().min(1),
  documentKind: z.enum(['cpf', 'cnpj']),
  role: z.string().nullable(),
  represents: z.string().nullable(),
  email: z.string().min(3),
  contentSha256: z.string().regex(/^[0-9a-f]{64}$/),
  consentVersion: z.string(),
  consentTexts: z.record(z.string(), z.string()),
});
export type AcceptancePayload = z.output<typeof acceptancePayloadSchema>;

/**
 * Confere quem aceita contra o contratante do documento (pura, sem banco): PF aceita com o próprio
 * CPF (igual ao do orçamento, se o orçamento tiver CPF); PJ aceita com o CPF de quem assina, o cargo
 * e a declaração de poderes. Devolve o `payload` do desafio ou lança 422 por campo.
 */
export function acceptancePayloadOf(
  data: AcceptanceCodeRequestData,
  input: {
    contratante: Pick<PartySnapshot, 'kind' | 'name' | 'document'>;
    number: string;
    version: number;
    contentSha256: string;
    email: string;
  },
): AcceptancePayload {
  const fieldErrors: Record<string, string[]> = {};
  const documentKind = data.document.length === 11 ? 'cpf' : 'cnpj';
  const { contratante } = input;
  if (contratante.kind === 'cnpj') {
    if (documentKind !== 'cpf') {
      fieldErrors.document = [QUOTE_FLOW_MESSAGES.pjSignerCpf];
    }
    if (data.role === null || data.role.trim() === '') {
      fieldErrors.role = [QUOTE_FLOW_MESSAGES.powersRoleRequired];
    }
    if (data.powersConfirmed !== true) {
      fieldErrors.powersConfirmed = [QUOTE_FLOW_MESSAGES.powersRequired];
    }
  } else if (documentKind !== 'cpf') {
    fieldErrors.document = [QUOTE_FLOW_MESSAGES.signerCpf];
  } else if (contratante.document !== null && contratante.document !== data.document) {
    fieldErrors.document = [COMMERCIAL_MESSAGES.publicQuote.documentMismatch];
  }
  if (Object.keys(fieldErrors).length > 0) {
    throw new ValidationError(fieldErrors);
  }
  return {
    name: data.name,
    document: data.document,
    documentKind,
    role: contratante.kind === 'cnpj' ? (data.role?.trim() ?? null) : data.role?.trim() || null,
    represents: contratante.kind === 'cnpj' ? contratante.name : null,
    email: input.email.trim().toLowerCase(),
    contentSha256: input.contentSha256,
    consentVersion: ACCEPTANCE_CONSENT_VERSION,
    consentTexts: acceptanceConsentTexts({
      number: input.number,
      version: input.version,
      contentSha256: input.contentSha256,
      contratante: { kind: contratante.kind, name: contratante.name },
    }),
  };
}

export function readAcceptancePayload(challenge: Pick<CommercialOtpChallengeRow, 'payload'>) {
  const parsed = acceptancePayloadSchema.safeParse(challenge.payload);
  if (!parsed.success) {
    throw new GoneError(COMMERCIAL_MESSAGES.otp.expired);
  }
  return parsed.data;
}

function tooManyCodes(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return COMMERCIAL_MESSAGES.otp.tooMany(minutes === 1 ? '1 minuto' : `${minutes} minutos`);
}

/** As conferências do documento para pedir ou confirmar (versão viva, no prazo, hash igual). */
async function assertAcceptable(
  tx: Transaction,
  context: LinkContext,
  contentSha256: string,
): Promise<void> {
  if (context.state !== 'open') {
    throw await stateError(context, tx);
  }
  if (context.version.contentSha256 !== contentSha256) {
    throw new ConflictError(COMMERCIAL_MESSAGES.publicQuote.versionChanged);
  }
}

export interface AcceptanceCodeSent {
  challengeUlid: string;
  maskedEmail: string;
  message: string;
  /** Segundos até "Enviar outro código" valer. */
  resendInSeconds: number;
}

/**
 * Passo 1 ("Enviar código"): limites `otpSendLink`/`otpSendEmail`/`otpSendIp` reservados depois da
 * validação do formulário e devolvidos se a conferência do documento falhar; desafio criado com o
 * payload (nome, documento, cargo, empresa, textos das caixas, hash mostrado) e evento `otp.sent`
 * com o e-mail mascarado; o e-mail sai depois do commit (fila fora → desafio invalidado e 503).
 */
export async function requestAcceptanceCode(
  token: unknown,
  input: unknown,
): Promise<AcceptanceCodeSent> {
  const evidence = await requestEvidence();
  await throttlePublicQuote(evidence.ip, token);
  const data = parseInput(acceptanceCodeRequestSchema, input);
  const context = await requireLink(token);
  if (context.state !== 'open') {
    throw await stateError(context);
  }
  const reservation = await reserveOtpSendLimits(
    { target: `quote-link:${context.link.ulid}`, email: data.email, ip: evidence.ip },
    tooManyCodes,
  );
  let created: Awaited<ReturnType<typeof createCommercialOtpChallenge>>;
  let number: string;
  try {
    ({ created, number } = await withTransaction(async (tx) => {
      const locked = await lockedContext(tx, context.link);
      await assertAcceptable(tx, locked, data.contentSha256);
      assertDocumentIntegrity(locked.quote, locked.version);
      const documentNumber = documentNumberOf('quote', locked.quote) as string;
      const payload = acceptancePayloadOf(data, {
        contratante: locked.version.contratante as PartySnapshot,
        number: documentNumber,
        version: locked.version.version,
        contentSha256: locked.version.contentSha256 as string,
        email: data.email,
      });
      const challenge = await createCommercialOtpChallenge(tx, {
        purpose: CommercialOtpPurpose.QuoteAcceptance,
        linkId: locked.link.id,
        quoteVersionId: locked.version.id,
        email: payload.email,
        payload,
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        now: locked.now,
      });
      await appendCommercialEvent(tx, {
        documentKey: quoteDocumentKey(locked.quote.ulid),
        type: CommercialEventType.OtpSent,
        actor: signerActor(payload.name),
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        data: {
          challenge: challenge.challenge.ulid,
          link: locked.link.ulid,
          version: locked.version.version,
          email: maskEmail(payload.email),
        },
        refs: { quoteId: locked.quote.id },
      });
      return { created: challenge, number: documentNumber };
    }));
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
    challenge: created.challenge,
    code: created.code,
    recipientName: data.name,
    action: QUOTE_FLOW_MESSAGES.portalCodeAction(number),
    subjectUlid: context.quote.ulid,
    clientUlid: context.party.client?.ulid ?? null,
  });
  const maskedEmail = maskEmail(created.challenge.email);
  return {
    challengeUlid: created.challenge.ulid,
    maskedEmail,
    message: COMMERCIAL_MESSAGES.publicQuote.codeSent(maskedEmail),
    resendInSeconds: 60,
  };
}

// ---------------------------------------------------------------------------
// Confirmar o aceite (passo 2)

export interface AcceptanceDone {
  acceptanceUlid: string;
  number: string;
  signerName: string;
  acceptedAt: string;
  maskedEmail: string | null;
  message: string;
  /** Rascunho de revisão descartado pelo aceite (aviso só para a agência). */
  discardedDraftVersion: number | null;
}

type ConfirmOutcome =
  | { kind: 'otp_error'; error: DomainError }
  | { kind: 'done'; applied: AppliedAcceptance; replay: false }
  | { kind: 'replay'; acceptance: QuoteAcceptanceRow; number: string };

function doneView(
  acceptance: QuoteAcceptanceRow,
  number: string,
  discardedDraftVersion: number | null,
): AcceptanceDone {
  const maskedEmail =
    acceptance.signerEmail === null || acceptance.emailVerifiedAt === null
      ? null
      : maskEmail(acceptance.signerEmail);
  return {
    acceptanceUlid: acceptance.ulid,
    number,
    signerName: acceptance.signerName,
    acceptedAt: acceptance.acceptedAt.toISOString(),
    maskedEmail,
    message: COMMERCIAL_MESSAGES.publicQuote.done(
      acceptance.signerName.split(/\s+/)[0] ?? acceptance.signerName,
      number,
      formatDate(acceptance.acceptedAt, AGENCY_TIMEZONE),
      formatTime(acceptance.acceptedAt, AGENCY_TIMEZONE),
      maskedEmail ?? '',
    ),
    discardedDraftVersion,
  };
}

/**
 * O núcleo da confirmação, comum ao link e ao portal, com o desafio **já travado** (o último da
 * ordem): confere o código (errado: grava a tentativa e os eventos `otp.failed`/`otp.locked` e
 * devolve o erro, para a transação confirmar a contagem); certo: as conferências do documento,
 * consome o desafio, `otp.verified` e `applyAcceptance`. Desafio já consumido por este aceite
 * devolve o comprovante (idempotência do duplo toque).
 */
export async function confirmWithChallenge(
  tx: Transaction,
  input: {
    context: LinkContext | PortalAcceptanceContext;
    challenge: CommercialOtpChallengeRow;
    code: string;
    channel: AcceptanceChannel;
    evidence: RequestEvidence;
    actor: CommercialEventActor;
    onVerifying: () => void;
    causer?: RequestContext | null;
  },
): Promise<ConfirmOutcome> {
  const { context, challenge } = input;
  const number = documentNumberOf('quote', context.quote);
  if (challenge.consumedAt !== null) {
    const [replayed] = await tx
      .select()
      .from(quoteAcceptances)
      .where(eq(quoteAcceptances.otpChallengeId, challenge.id))
      .limit(1);
    if (replayed !== undefined && number !== null) {
      return { kind: 'replay', acceptance: replayed, number };
    }
  }
  if (context.state !== 'open') {
    throw await stateError(context, tx);
  }
  input.onVerifying();
  const result = await checkCommercialOtp(tx, challenge, input.code, context.now);
  const error = otpVerificationError(result);
  if (error !== null) {
    if (result.kind === 'wrong') {
      const base = {
        documentKey: quoteDocumentKey(context.quote.ulid),
        actor: input.actor,
        ip: input.evidence.ip,
        userAgent: input.evidence.userAgent,
        refs: { quoteId: context.quote.id },
      };
      await appendCommercialEvent(tx, {
        ...base,
        type: CommercialEventType.OtpFailed,
        data: { challenge: challenge.ulid, attempts: result.attempts },
      });
      if (result.locked) {
        await appendCommercialEvent(tx, {
          ...base,
          type: CommercialEventType.OtpLocked,
          data: { challenge: challenge.ulid },
        });
      }
    }
    return { kind: 'otp_error', error };
  }
  const payload = readAcceptancePayload(challenge);
  if (payload.contentSha256 !== context.version.contentSha256) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicQuote.versionChanged);
  }
  await consumeCommercialOtp(tx, challenge.id, context.now);
  await appendCommercialEvent(tx, {
    documentKey: quoteDocumentKey(context.quote.ulid),
    type: CommercialEventType.OtpVerified,
    actor: input.actor,
    ip: input.evidence.ip,
    userAgent: input.evidence.userAgent,
    data: { challenge: challenge.ulid, email: maskEmail(payload.email) },
    refs: { quoteId: context.quote.id },
  });
  const applied = await applyAcceptance(tx, {
    quote: context.quote,
    version: context.version,
    party: context.party,
    channel: input.channel,
    linkId: 'link' in context ? context.link.id : null,
    otpChallengeId: challenge.id,
    portalUserId: 'portalUserId' in context ? context.portalUserId : null,
    signer: {
      name: payload.name,
      document: payload.document,
      documentKind: payload.documentKind,
      role: payload.role,
      represents: payload.represents,
      email: payload.email,
      emailVerifiedAt: context.now,
    },
    ip: input.evidence.ip,
    userAgent: input.evidence.userAgent,
    acceptedAt: context.now,
    consentTexts: payload.consentTexts,
    actor: input.actor,
    causer: input.causer ?? null,
  });
  return { kind: 'done', applied, replay: false };
}

/** O contexto do aceite no portal (sem link): o mesmo núcleo, `channel='portal'`. */
export interface PortalAcceptanceContext {
  quote: QuoteWithParty;
  version: QuoteVersionRow;
  party: QuoteParty;
  state: PublicQuoteState;
  now: Date;
  portalUserId: number;
}

/** Finaliza a confirmação depois do commit: erro do código (422) ou avisos e a tela "Pronto". */
export async function finishConfirmation(outcome: ConfirmOutcome): Promise<AcceptanceDone> {
  if (outcome.kind === 'otp_error') {
    throw outcome.error;
  }
  if (outcome.kind === 'replay') {
    return doneView(outcome.acceptance, outcome.number, null);
  }
  await queueAcceptanceNotices(outcome.applied);
  return doneView(
    outcome.applied.acceptance,
    outcome.applied.number,
    outcome.applied.discardedDraftVersion,
  );
}

/**
 * Passo 2 ("Confirmar aceite"), `otpVerifyIp`: (1) quote, (2) versão do link, (3) link, (4) desafio
 * travados nessa ordem; o código errado conta (a transação confirma) e responde 422 depois; o certo
 * grava o aceite. Corrida perdida (outro aceite, revisão enviada, vencimento, cancelamento) → 409/410
 * com o texto da tela; nada foi aceito.
 */
export async function confirmAcceptance(token: unknown, input: unknown): Promise<AcceptanceDone> {
  const evidence = await requestEvidence();
  await throttlePublicQuote(evidence.ip, token);
  const data = parseInput(otpConfirmSchema, input);
  const context = await requireLink(token);
  const reservation = await reserveOtpVerifyLimit(evidence.ip, tooManyCodes);
  let verifying = false;
  try {
    const outcome = await withTransaction(async (tx) => {
      const locked = await lockedContext(tx, context.link);
      const challenge = await lockOtpChallengeByUlid(tx, data.challengeUlid);
      if (
        challenge.linkId !== locked.link.id ||
        challenge.purpose !== CommercialOtpPurpose.QuoteAcceptance
      ) {
        throw ValidationError.field('code', COMMERCIAL_MESSAGES.otp.expired);
      }
      const payload = readAcceptancePayload(challenge);
      return confirmWithChallenge(tx, {
        context: locked,
        challenge,
        code: data.code,
        channel: AcceptanceChannel.Link,
        evidence,
        actor: signerActor(payload.name),
        onVerifying: () => {
          verifying = true;
        },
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

// ---------------------------------------------------------------------------
// Recusar, pedir ajuste, pedir versão atualizada

async function throttlePublicAction(link: Pick<CommercialLinkRow, 'ulid'>): Promise<void> {
  await throttle(RATE_LIMITS.commercialPublicAction, link.ulid);
}

/** E-mails e notificações para a equipe do orçamento, depois do commit. */
async function notifyTeamAfterCommit(input: {
  quote: QuoteWithParty;
  party: QuoteParty;
  mail:
    | { name: 'quote-declined-agency'; data: { reasonLabel: string; note: string | null } }
    | { name: 'quote-change-requested'; data: { message: string } }
    | { name: 'quote-renewal-requested'; data: { message: string | null } };
  what: string;
}): Promise<void> {
  const { quote, party } = input;
  const number = documentNumberOf('quote', quote) ?? '';
  const team = await quoteTeam(getDb(), quote, party);
  const outbox = new MailOutbox();
  for (const person of team) {
    outbox.add(
      input.mail.name,
      person.email,
      {
        clientName: party.client?.name ?? null,
        quoteUlid: quote.ulid,
        number,
        partyName: partyName(party),
        quoteUrl: quotePanelUrl(quote.ulid),
        ...input.mail.data,
      },
      { clientUlid: party.client?.ulid ?? null },
    );
  }
  await flushQuoteOutbox(outbox, quote.ulid, input.what);
}

/** "Não vou seguir": quote → `declined` com o motivo; a equipe é avisada (409/410 fora do prazo). */
export async function declineQuote(token: unknown, input: unknown): Promise<{ message: string }> {
  const evidence = await requestEvidence();
  await throttlePublicQuote(evidence.ip, token);
  const data = parseInput(declineQuoteSchema, input);
  const context = await requireLink(token);
  const result = await withTransaction(async (tx) => {
    const locked = await lockedContext(tx, context.link);
    if (locked.state !== 'open') {
      throw await stateError(locked, tx);
    }
    if (!QuoteStatus.canTransitionTo(locked.quote.status, QuoteStatus.Declined)) {
      throw new ConflictError(COMMERCIAL_MESSAGES.publicQuote.versionChanged);
    }
    await tx
      .update(quotes)
      .set({ status: QuoteStatus.Declined, declinedAt: locked.now, declineReason: data.reason })
      .where(eq(quotes.id, locked.quote.id));
    await appendCommercialEvent(tx, {
      documentKey: quoteDocumentKey(locked.quote.ulid),
      type: CommercialEventType.QuoteDeclined,
      actor: signerActor(locked.link.recipientName),
      ip: evidence.ip,
      userAgent: evidence.userAgent,
      data: {
        link: locked.link.ulid,
        version: locked.version.version,
        reason: data.reason,
        noteSha256: data.note === null ? null : sha256Hex(data.note),
      },
      refs: { quoteId: locked.quote.id },
    });
    const team = await quoteTeam(tx, locked.quote, locked.party);
    await notifyQuoteTeam(
      tx,
      NotificationType.QuoteDeclined,
      team,
      quoteNotificationData(locked.quote, locked.party, {
        number: documentNumberOf('quote', locked.quote),
        reason: data.reason,
        note: data.note,
      }),
    );
    return locked;
  });
  await notifyTeamAfterCommit({
    quote: result.quote,
    party: result.party,
    mail: {
      name: 'quote-declined-agency',
      data: { reasonLabel: QUOTE_DECLINE_REASON_LABELS[data.reason], note: data.note },
    },
    what: 'recusa',
  });
  return { message: COMMERCIAL_MESSAGES.publicQuote.declined };
}

/** "Pedir ajuste": o status não muda; a equipe recebe o pedido (`commercialPublicAction`). */
export async function requestQuoteChange(
  token: unknown,
  input: unknown,
): Promise<{ message: string }> {
  const evidence = await requestEvidence();
  await throttlePublicQuote(evidence.ip, token);
  const data = parseInput(requestQuoteChangeSchema, input);
  const context = await requireLink(token);
  if (context.state !== 'open') {
    throw await stateError(context);
  }
  await throttlePublicAction(context.link);
  const result = await withTransaction(async (tx) => {
    const locked = await lockedContext(tx, context.link);
    if (locked.state !== 'open') {
      throw await stateError(locked, tx);
    }
    await appendCommercialEvent(tx, {
      documentKey: quoteDocumentKey(locked.quote.ulid),
      type: CommercialEventType.QuoteChangeRequested,
      actor: signerActor(locked.link.recipientName),
      ip: evidence.ip,
      userAgent: evidence.userAgent,
      data: {
        link: locked.link.ulid,
        version: locked.version.version,
        messageSha256: sha256Hex(data.message),
      },
      refs: { quoteId: locked.quote.id },
    });
    const team = await quoteTeam(tx, locked.quote, locked.party);
    await notifyQuoteTeam(
      tx,
      NotificationType.QuoteChangeRequested,
      team,
      quoteNotificationData(locked.quote, locked.party, {
        number: documentNumberOf('quote', locked.quote),
        message: data.message,
      }),
    );
    return locked;
  });
  await notifyTeamAfterCommit({
    quote: result.quote,
    party: result.party,
    mail: { name: 'quote-change-requested', data: { message: data.message } },
    what: 'pedido de ajuste',
  });
  return { message: COMMERCIAL_MESSAGES.publicQuote.changeRequested };
}

const RENEWAL_STATES: ReadonlySet<PublicQuoteState> = new Set([
  'expired',
  'link_expired',
  'superseded',
]);

/**
 * "Pedir versão atualizada": só com o orçamento vencido ou substituído; um pedido por link por dia
 * (dia de Recife) — o segundo responde 429 "Seu pedido já foi enviado hoje".
 */
export async function requestUpdatedQuote(
  token: unknown,
  input: unknown,
): Promise<{ message: string }> {
  const evidence = await requestEvidence();
  await throttlePublicQuote(evidence.ip, token);
  const data = parseInput(requestUpdatedQuoteSchema, input);
  const context = await requireLink(token);
  if (!RENEWAL_STATES.has(context.state)) {
    throw context.state === 'open'
      ? new ConflictError(COMMERCIAL_MESSAGES.publicQuote.versionChanged)
      : await stateError(context);
  }
  await throttlePublicAction(context.link);
  const result = await withTransaction(async (tx) => {
    const locked = await lockedContext(tx, context.link);
    if (!RENEWAL_STATES.has(locked.state)) {
      throw await stateError(locked, tx);
    }
    const today = agencyToday(locked.now);
    const [already] = await tx
      .select({ id: commercialEvents.id })
      .from(commercialEvents)
      .where(
        and(
          eq(commercialEvents.quoteId, locked.quote.id),
          eq(commercialEvents.type, CommercialEventType.QuoteRenewalRequested),
          sql`${commercialEvents.data}->>'link' = ${locked.link.ulid}`,
          gte(commercialEvents.occurredAt, startOfLocalDay(today, AGENCY_TIMEZONE)),
        ),
      )
      .limit(1);
    if (already !== undefined) {
      const wait = Math.max(
        60,
        Math.ceil((endOfAgencyDay(today).getTime() - locked.now.getTime()) / 1000),
      );
      throw new RateLimitedError(wait, COMMERCIAL_MESSAGES.publicQuote.renewalAlreadyToday);
    }
    await appendCommercialEvent(tx, {
      documentKey: quoteDocumentKey(locked.quote.ulid),
      type: CommercialEventType.QuoteRenewalRequested,
      actor: signerActor(locked.link.recipientName),
      ip: evidence.ip,
      userAgent: evidence.userAgent,
      data: {
        link: locked.link.ulid,
        version: locked.version.version,
        messageSha256: data.message === null ? null : sha256Hex(data.message),
      },
      refs: { quoteId: locked.quote.id },
    });
    const team = await quoteTeam(tx, locked.quote, locked.party);
    await notifyQuoteTeam(
      tx,
      NotificationType.QuoteRenewalRequested,
      team,
      quoteNotificationData(locked.quote, locked.party, {
        number: documentNumberOf('quote', locked.quote),
        message: data.message,
      }),
    );
    return locked;
  });
  await notifyTeamAfterCommit({
    quote: result.quote,
    party: result.party,
    mail: { name: 'quote-renewal-requested', data: { message: data.message } },
    what: 'pedido de versão atualizada',
  });
  return { message: COMMERCIAL_MESSAGES.publicQuote.renewalRequested };
}

// ---------------------------------------------------------------------------
// PDFs pelo link (as rotas públicas ficam com o C11)

const PDF_STATES: ReadonlySet<PublicQuoteState> = new Set(['open', 'accepted']);

/** "Baixar PDF" pelo link: só a versão viva (aberta) ou a aceita; o resto responde como a página. */
export async function resolvePublicQuotePdf(token: unknown): Promise<QuotePdfFile> {
  const evidence = await requestEvidence();
  await throttlePublicQuote(evidence.ip, token);
  const context = await requireLink(token);
  const number = documentNumberOf('quote', context.quote);
  if (!PDF_STATES.has(context.state) || number === null) {
    throw await stateError(context);
  }
  return versionPdfOrConflict(context.version, number);
}

/** "Baixar comprovante" pelo link da versão aceita. */
export async function resolvePublicQuoteReceipt(token: unknown): Promise<QuotePdfFile> {
  const evidence = await requestEvidence();
  await throttlePublicQuote(evidence.ip, token);
  const context = await requireLink(token);
  const number = documentNumberOf('quote', context.quote);
  if (context.state !== 'accepted' || number === null) {
    throw context.state === 'open'
      ? new NotFoundError(QUOTE_FLOW_MESSAGES.noReceipt)
      : await stateError(context);
  }
  const acceptance = await acceptanceOfQuote(getDb(), context.quote.id);
  if (acceptance === null) {
    throw new NotFoundError(QUOTE_FLOW_MESSAGES.noReceipt);
  }
  return receiptPdfOrConflict(acceptance, number);
}

export type { LinkContext };
