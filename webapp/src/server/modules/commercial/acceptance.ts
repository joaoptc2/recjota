import 'server-only';
import { and, eq } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import type { RequestContext } from '@/server/authz/context';
import type { Transaction } from '@/server/db/client';
import { NotificationType, quoteAcceptances, quotes, quoteVersions } from '@/server/db/schema';
import { JobName, jobIdFor } from '@/server/jobs/queues';
import { ConflictError, GoneError } from '@/server/lib/errors';
import { newUlid } from '@/server/lib/ulid';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import type { Recipient } from '@/server/modules/notifications/recipients';
import { REPORT_JOB_PRIORITY } from '@/server/modules/reports/records';
import {
  type AcceptanceChannel,
  BillingReleasedReason,
  type BrDocumentKind,
  CommercialEventType,
  QuoteStatus,
  QuoteVersionStatus,
  type ReportedAcceptanceChannel,
} from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { ACCEPTANCE_CONSENT_VERSION, quotePdfFilename } from '@/shared/rules/commercial/quote-flow';
import { maskEmail } from '@/shared/rules/evidence';
import { billingReleaseActor, onQuoteBillingReleased } from './billing-release';
import { appendCommercialEvent, type CommercialEventActor, quoteDocumentKey } from './events';
import {
  addTeamPush,
  flushQuoteOutbox,
  notifyQuoteTeam,
  quoteAcceptedPush,
  quoteNotificationData,
  quotePanelUrl,
  quoteTeam,
} from './notify';
import { documentNumberOf } from './numbering';
import type { QuoteParty } from './quote-data';
import type { QuoteAcceptanceRow, QuoteRow, QuoteVersionRow, QuoteWithParty } from './records';

/**
 * Núcleo do aceite do orçamento (ESPEC-FASES-2-4, G.5.4 `applyAcceptance`; passo C6): o mesmo para
 * o link público, o portal e o aceite informado pela agência. Quem chama já segura as travas na
 * ordem global (orçamento → versão → link → desafio), já conferiu o código (link e portal) ou o
 * anexo (informado) e já recusou o vencido, o cancelado e o recusado com o texto certo. Aqui:
 *
 * 1. confere de novo que a versão travada é a viva e está enviada (senão 410, "atualizou enquanto
 *    você confirmava");
 * 2. grava o evento encadeado (`quote.accepted` ou `quote.accepted_reported`) e usa o hash dele
 *    como âncora do comprovante (`event_hash`);
 * 3. grava o comprovante imutável (`quote_acceptances`; o único em `quote_id` barra o segundo, 409);
 * 4. muda o orçamento para aceito, descarta o rascunho de revisão (com aviso) e, sem contrato
 *    exigido, grava a liberação da cobrança (`billing_released_at`, `accepted_without_contract`) e
 *    chama o gancho do financeiro (`onQuoteBillingReleased` → `materializeReleasedQuote`, passo
 *    F4-8) **depois das travas**;
 * 5. notifica a equipe (`QuoteAccepted`, ou `LeadConversionNeeded` no orçamento de contato) e
 *    audita a mudança.
 *
 * E-mails, push e o PDF do comprovante saem depois do commit (`queueAcceptanceNotices`).
 */

export interface AcceptanceSigner {
  name: string;
  document: string | null;
  documentKind: BrDocumentKind | null;
  role: string | null;
  /** Empresa representada (PJ). */
  represents: string | null;
  email: string | null;
  emailVerifiedAt: Date | null;
}

export interface ApplyAcceptanceInput {
  quote: QuoteWithParty;
  version: QuoteVersionRow;
  party: QuoteParty;
  channel: AcceptanceChannel;
  linkId?: number | null;
  otpChallengeId?: number | null;
  portalUserId?: number | null;
  signer: AcceptanceSigner;
  ip: string | null;
  userAgent: string | null;
  /** Relógio do banco (link e portal) ou a data informada (aceite informado). */
  acceptedAt: Date;
  consentTexts: Record<string, string>;
  reported?: {
    reportedBy: number;
    channel: ReportedAcceptanceChannel;
    note: string | null;
    evidencePath: string;
    evidenceSha256: string;
  } | null;
  actor: CommercialEventActor;
  /** Quem agiu, para a auditoria (contexto da agência ou do portal; nulo no link). */
  causer?: RequestContext | null;
}

export interface AppliedAcceptance {
  acceptance: QuoteAcceptanceRow;
  quote: QuoteRow;
  version: QuoteVersionRow;
  party: QuoteParty;
  number: string;
  /** Versão do rascunho de revisão descartado pelo aceite (com o aviso de G.2.2, item 8). */
  discardedDraftVersion: number | null;
  billingReleased: boolean;
  team: Recipient[];
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export async function applyAcceptance(
  tx: Transaction,
  input: ApplyAcceptanceInput,
): Promise<AppliedAcceptance> {
  const { quote, version, party } = input;
  if (
    version.quoteId !== quote.id ||
    version.status !== QuoteVersionStatus.Sent ||
    quote.status !== QuoteStatus.Sent
  ) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicQuote.versionChanged);
  }
  const number = documentNumberOf('quote', quote);
  if (number === null || version.contentSha256 === null) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicQuote.versionChanged);
  }
  QuoteStatus.assertCanTransitionTo(quote.status, QuoteStatus.Accepted);
  const reported = input.reported ?? null;
  const acceptanceUlid = newUlid();
  const event = await appendCommercialEvent(tx, {
    documentKey: quoteDocumentKey(quote.ulid),
    type:
      reported === null
        ? CommercialEventType.QuoteAccepted
        : CommercialEventType.QuoteAcceptedReported,
    actor: input.actor,
    ip: input.ip,
    userAgent: input.userAgent,
    data: {
      acceptance: acceptanceUlid,
      version: version.version,
      versionUlid: version.ulid,
      contentSha256: version.contentSha256,
      channel: input.channel,
      email: input.signer.email === null ? null : maskEmail(input.signer.email),
      acceptedAt: input.acceptedAt.toISOString(),
      ...(reported === null ? {} : { evidenceSha256: reported.evidenceSha256 }),
    },
    refs: { quoteId: quote.id },
  });

  let acceptance: QuoteAcceptanceRow | undefined;
  try {
    [acceptance] = await tx
      .insert(quoteAcceptances)
      .values({
        ulid: acceptanceUlid,
        quoteId: quote.id,
        quoteVersionId: version.id,
        channel: input.channel,
        linkId: input.linkId ?? null,
        otpChallengeId: input.otpChallengeId ?? null,
        portalUserId: input.portalUserId ?? null,
        signerName: input.signer.name,
        signerDocument: input.signer.document,
        signerDocumentKind: input.signer.documentKind,
        signerRole: input.signer.role,
        represents: input.signer.represents,
        signerEmail: input.signer.email,
        emailVerifiedAt: input.signer.emailVerifiedAt,
        ip: input.ip,
        userAgent: input.userAgent,
        acceptedAt: input.acceptedAt,
        contentSha256: version.contentSha256,
        pdfSha256: version.pdfSha256,
        consentVersion: ACCEPTANCE_CONSENT_VERSION,
        consentTexts: input.consentTexts,
        reportedBy: reported?.reportedBy ?? null,
        reportedChannel: reported?.channel ?? null,
        reportedNote: reported?.note ?? null,
        reportedEvidencePath: reported?.evidencePath ?? null,
        reportedEvidenceSha256: reported?.evidenceSha256 ?? null,
        eventHash: event.hash,
      })
      .returning();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.alreadyAccepted, { cause: error });
    }
    throw error;
  }
  if (acceptance === undefined) {
    throw new Error('O aceite não foi gravado.');
  }

  const [draft] = await tx
    .select({ id: quoteVersions.id, version: quoteVersions.version })
    .from(quoteVersions)
    .where(
      and(eq(quoteVersions.quoteId, quote.id), eq(quoteVersions.status, QuoteVersionStatus.Draft)),
    )
    .limit(1);
  if (draft !== undefined) {
    await tx
      .update(quoteVersions)
      .set({ status: QuoteVersionStatus.Discarded })
      .where(eq(quoteVersions.id, draft.id));
  }

  const billingReleased = !version.contractRequired;
  const [after] = await tx
    .update(quotes)
    .set({
      status: QuoteStatus.Accepted,
      acceptedAt: input.acceptedAt,
      acceptedVersion: version.version,
      currentVersion: version.version,
      ...(billingReleased
        ? {
            billingReleasedAt: input.acceptedAt,
            billingReleasedReason: BillingReleasedReason.AcceptedWithoutContract,
          }
        : {}),
    })
    .where(eq(quotes.id, quote.id))
    .returning();
  if (after === undefined) {
    throw new Error('O orçamento não foi atualizado no aceite.');
  }
  if (billingReleased) {
    // F4-8: a cobrança nasce aqui (títulos das parcelas e fee), na mesma transação e depois das
    // travas do orçamento e da versão; uma falha do financeiro não derruba o aceite.
    await onQuoteBillingReleased(tx, quote.id, billingReleaseActor(input.causer));
  }

  const team = await quoteTeam(tx, quote, party);
  await notifyQuoteTeam(
    tx,
    party.client === null ? NotificationType.LeadConversionNeeded : NotificationType.QuoteAccepted,
    team,
    quoteNotificationData(quote, party, {
      number,
      acceptance_ulid: acceptance.ulid,
      signer_name: input.signer.name,
      channel: input.channel,
    }),
  );
  await auditWebappChange(tx, {
    model: 'Quote',
    event: 'updated',
    subjectId: quote.id,
    clientId: quote.clientId,
    before: quote,
    after,
    causer: input.causer ?? null,
  });

  return {
    acceptance,
    quote: after,
    version,
    party,
    number,
    discardedDraftVersion: draft?.version ?? null,
    billingReleased,
    team,
  };
}

/**
 * Depois do commit do aceite: o PDF do comprovante (fila `reports`, à frente do mensal), o
 * comprovante por e-mail para quem aceitou (com o PDF da versão, se já estava pronto), o aviso à
 * equipe e o push (só com cliente). Redis fora não desfaz o aceite.
 */
export async function queueAcceptanceNotices(applied: AppliedAcceptance): Promise<void> {
  const { acceptance, quote, version, party, number } = applied;
  const outbox = new MailOutbox();
  const clientUlid = party.client?.ulid ?? null;
  const about = { clientUlid };
  outbox.job(
    JobName.RenderCommercialPdf,
    { kind: 'quote_receipt', id: acceptance.id },
    {
      jobId: jobIdFor(JobName.RenderCommercialPdf, 'quote_receipt', acceptance.id),
      priority: REPORT_JOB_PRIORITY.onDemand,
    },
  );
  if (acceptance.signerEmail !== null) {
    outbox.add(
      'quote-accepted-receipt',
      acceptance.signerEmail,
      {
        clientName: party.client?.name ?? null,
        quoteUlid: quote.ulid,
        number,
        recipientName: acceptance.signerName,
        version: version.version,
        acceptedAt: acceptance.acceptedAt.toISOString(),
        signerName: acceptance.signerName,
        maskedEmail: acceptance.emailVerifiedAt === null ? null : maskEmail(acceptance.signerEmail),
        contentSha256: acceptance.contentSha256,
        attachment:
          version.pdfPath !== null && version.pdfStatus === 'ready'
            ? { storagePath: version.pdfPath, filename: quotePdfFilename(number, version.version) }
            : null,
      },
      about,
    );
  }
  for (const person of applied.team) {
    outbox.add(
      'quote-accepted-agency',
      person.email,
      {
        clientName: party.client?.name ?? null,
        quoteUlid: quote.ulid,
        number,
        partyName: party.client?.name ?? party.lead?.name ?? 'contato',
        signerName: acceptance.signerName,
        channel: acceptance.channel,
        totalOnceCents: version.totalOnceCents,
        totalMonthlyCents: version.totalMonthlyCents,
        acceptedAt: acceptance.acceptedAt.toISOString(),
        needsClient: party.client === null,
        quoteUrl: quotePanelUrl(quote.ulid),
      },
      about,
    );
  }
  if (party.client !== null) {
    await addTeamPush(
      outbox,
      applied.team,
      party,
      quoteAcceptedPush({
        signerName: acceptance.signerName,
        number,
        clientName: party.client.name,
        quoteUlid: quote.ulid,
      }),
    );
  }
  await flushQuoteOutbox(outbox, quote.ulid, 'aceite');
}
