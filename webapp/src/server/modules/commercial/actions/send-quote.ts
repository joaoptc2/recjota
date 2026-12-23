import 'server-only';
import { and, eq } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { quotePolicy } from '@/server/authz/policies/quote';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { quotes, quoteVersions } from '@/server/db/schema';
import { JobName, jobIdFor } from '@/server/jobs/queues';
import { formatDate } from '@/server/lib/dates';
import {
  ConflictError,
  describeWait,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { REPORT_JOB_PRIORITY } from '@/server/modules/reports/records';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import {
  CommercialEventType,
  CommercialLinkPurpose,
  CommercialLinkRevokedReason,
  CommercialPdfStatus,
  DocumentSequenceScope,
  QuoteStatus,
  QuoteVersionStatus,
} from '@/shared/enums';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { quoteSendBlockers } from '@/shared/rules/commercial/quote-blockers';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import { quoteLinkExpiresAt, quoteValidity } from '@/shared/rules/commercial/validity';
import { whatsAppQuoteText } from '@/shared/rules/commercial/whatsapp';
import { maskEmail, sha256Hex } from '@/shared/rules/evidence';
import { whatsAppUrl } from '@/shared/rules/whatsapp';
import { sendQuoteSchema } from '@/shared/schemas/commercial';
import { buildQuoteDocument, QUOTE_TEMPLATE_VERSION } from '../documents/quote-html';
import { appendCommercialEvent, quoteDocumentKey, userActor } from '../events';
import { issueCommercialLink, revokeCommercialLinks } from '../links';
import { flushQuoteOutbox } from '../notify';
import { allocateDocumentNumber, documentNumberOf } from '../numbering';
import {
  blockerInputOf,
  contratadaFromSettings,
  loadQuoteParty,
  loadVersionChildren,
  quoteSnapshotOf,
} from '../quote-data';
import {
  findQuoteByUlid,
  findQuoteVersionByUlid,
  lockQuote,
  lockQuoteVersion,
  quoteRecordOf,
} from '../records';
import { readCommercialSettings } from '../settings';

/**
 * "Enviar orçamento" (ESPEC-FASES-2-4, G.2.2 itens 4 a 6 e G.5.3 `sendQuote`; passo C5).
 *
 * Na transação, com as travas na ordem global (orçamento → versão): bloqueios do envio (422 com a
 * lista, cada um levando ao campo), validade de 15 dias até 23:59:59 de Recife pelo relógio do
 * banco, contratada copiada das configurações, versão anterior substituída (links revogados com
 * `superseded`), um link novo por destinatário e a trilha. O **número sai no 1º envio** (a revisão
 * mantém o número com "vN", C-D2) e é alocado depois de todas as conferências: entre a alocação e o
 * commit só ficam as gravações que dependem dele (o HTML do documento leva o número, e o hash, o
 * HTML), sem I/O fora do banco — um envio que falha devolve o número no rollback, e dois envios
 * simultâneos saem com N e N + 1.
 *
 * Depois do commit: o job `render-commercial-pdf` (o envio não espera o PDF) e o e-mail
 * `quote-sent` (sensível) por destinatário. Fila fora não desfaz o envio: a resposta diz quem ficou
 * sem e-mail e entrega o link e o WhatsApp para mandar à mão.
 */

export interface SentRecipient {
  name: string;
  email: string;
  phone: string | null;
  /** Link pessoal (o token só existe aqui e no e-mail). */
  url: string;
  whatsAppUrl: string;
  mailQueued: boolean;
}

export interface SentQuote {
  quoteUlid: string;
  versionUlid: string;
  number: string;
  version: number;
  validUntil: string;
  recipients: SentRecipient[];
  /** Uma mensagem por destinatário (sucesso ou "o e-mail não saiu agora"). */
  messages: string[];
}

export async function sendQuote(ctx: RequestContext, input: unknown): Promise<SentQuote> {
  const actor = requireContextUser(ctx);
  const data = parseInput(sendQuoteSchema, input);
  const found = await findQuoteByUlid(data.quoteUlid);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(found));
  const foundVersion = await findQuoteVersionByUlid(data.versionUlid);
  if (foundVersion.quoteId !== found.id) {
    throw new ConflictError(QUOTE_FLOW_MESSAGES.versionNotFound);
  }
  assertCan(ctx, quotePolicy, 'send', quoteRecordOf(found));
  const limit = await consumeRateLimit(RATE_LIMITS.quoteSend, `user:${actor.id}`);
  if (limit.limited) {
    throw new RateLimitedError(
      limit.retryAfterSeconds,
      `Muitos envios em pouco tempo. Espere ${describeWait(Math.max(1, Math.ceil(limit.retryAfterSeconds)))} e tente de novo.`,
    );
  }
  const branding = await getAgencyBranding();

  const sent = await withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.id);
    const version = await lockQuoteVersion(tx, foundVersion.id);
    if (quote.status === QuoteStatus.Accepted) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.alreadyAccepted);
    }
    assertCan(ctx, quotePolicy, 'send', quoteRecordOf(quote));
    if (version.status !== QuoteVersionStatus.Draft) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.frozen);
    }
    if (version.lockVersion !== data.lockVersion) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.conflict);
    }
    if (quote.restoreAttentionAt !== null) {
      throw new ConflictError(
        QUOTE_FLOW_MESSAGES.restoreBlocked(formatDate(quote.restoreAttentionAt, AGENCY_TIMEZONE)),
      );
    }
    const party = await loadQuoteParty(tx, quote);
    if (party.client?.archived === true) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.clientArchived);
    }
    const settings = await readCommercialSettings(tx);
    const contratada = await contratadaFromSettings(tx, settings);
    const children = await loadVersionChildren(tx, version.id);
    const blockers = quoteSendBlockers(
      blockerInputOf({ version, ...children, contratada, recipients: data.recipients }),
    );
    if (blockers.length > 0) {
      const fieldErrors: Record<string, string[]> = {};
      for (const blocker of blockers) {
        fieldErrors[blocker.field] ??= [];
        fieldErrors[blocker.field]?.push(blocker.message);
      }
      throw new ValidationError(fieldErrors, QUOTE_FLOW_MESSAGES.blocked, {
        details: { blockers },
      });
    }
    QuoteStatus.assertCanTransitionTo(quote.status, QuoteStatus.Sent);
    const now = await dbClock(tx);
    const validity = quoteValidity(now, version.validDays);
    const actorEvent = userActor(ctx);
    const documentKey = quoteDocumentKey(quote.ulid);

    // Versão anterior (enviada) → substituída; os links dela deixam de valer.
    const [previous] = await tx
      .select({ id: quoteVersions.id, version: quoteVersions.version })
      .from(quoteVersions)
      .where(
        and(eq(quoteVersions.quoteId, quote.id), eq(quoteVersions.status, QuoteVersionStatus.Sent)),
      )
      .for('no key update')
      .limit(1);
    if (previous !== undefined) {
      await tx
        .update(quoteVersions)
        .set({ status: QuoteVersionStatus.Superseded, supersededAt: now })
        .where(eq(quoteVersions.id, previous.id));
      const revoked = await revokeCommercialLinks(
        tx,
        { quoteVersionId: previous.id },
        CommercialLinkRevokedReason.Superseded,
        now,
      );
      await appendCommercialEvent(tx, {
        documentKey,
        type: CommercialEventType.QuoteSuperseded,
        actor: actorEvent,
        data: { version: previous.version, by: version.version, linksRevoked: revoked },
        refs: { quoteId: quote.id },
      });
    }

    // Número: no 1º envio, depois de todas as conferências (a revisão mantém o número).
    let numberYear = quote.numberYear;
    let numberSeq = quote.numberSeq;
    let number = documentNumberOf('quote', quote);
    if (number === null) {
      const allocated = await allocateDocumentNumber(tx, DocumentSequenceScope.Quote, { at: now });
      numberYear = allocated.year;
      numberSeq = allocated.seq;
      number = allocated.number;
    }
    const snapshot = quoteSnapshotOf({
      number,
      version,
      ...children,
      contratada,
      issuedOn: validity.issuedOn,
      validUntil: validity.validUntil,
    });
    const documentHtml = buildQuoteDocument(snapshot);
    const contentSha256 = sha256Hex(documentHtml);
    const [frozen] = await tx
      .update(quoteVersions)
      .set({
        status: QuoteVersionStatus.Sent,
        contratada,
        issuedOn: validity.issuedOn,
        validUntil: validity.validUntil,
        expiresAt: validity.expiresAt,
        frozenAt: now,
        templateVersion: QUOTE_TEMPLATE_VERSION,
        snapshot: snapshot as unknown as Record<string, unknown>,
        documentHtml,
        contentSha256,
        pdfStatus: CommercialPdfStatus.Pending,
        sentBy: actor.id,
      })
      .where(eq(quoteVersions.id, version.id))
      .returning();
    if (frozen === undefined) {
      throw new Error('A versão não foi congelada.');
    }
    const [after] = await tx
      .update(quotes)
      .set({
        status: QuoteStatus.Sent,
        numberYear,
        numberSeq,
        title: version.title,
        currentVersion: version.version,
        expiresAt: validity.expiresAt,
        sentAt: now,
        reminderStage: 0,
      })
      .where(eq(quotes.id, quote.id))
      .returning();
    if (after === undefined) {
      throw new Error('O orçamento não foi atualizado no envio.');
    }

    const linkExpiresAt = quoteLinkExpiresAt(validity.expiresAt);
    const issued = [];
    for (const recipient of data.recipients) {
      const link = await issueCommercialLink(
        tx,
        {
          purpose: CommercialLinkPurpose.QuoteAcceptance,
          quoteId: quote.id,
          quoteVersionId: version.id,
        },
        recipient,
        linkExpiresAt,
        actor.id,
      );
      issued.push({ recipient, link });
    }
    await appendCommercialEvent(tx, {
      documentKey,
      type: CommercialEventType.QuoteVersionFrozen,
      actor: actorEvent,
      data: { version: version.version, versionUlid: version.ulid, contentSha256, number },
      refs: { quoteId: quote.id },
    });
    await appendCommercialEvent(tx, {
      documentKey,
      type: CommercialEventType.QuoteSent,
      actor: actorEvent,
      data: {
        version: version.version,
        number,
        validUntil: validity.validUntil,
        recipients: data.recipients.map((recipient) => maskEmail(recipient.email)),
      },
      refs: { quoteId: quote.id },
    });
    for (const { recipient, link } of issued) {
      await appendCommercialEvent(tx, {
        documentKey,
        type: CommercialEventType.QuoteLinkIssued,
        actor: actorEvent,
        data: { link: link.link.ulid, version: version.version, email: maskEmail(recipient.email) },
        refs: { quoteId: quote.id },
      });
    }
    await auditWebappChange(tx, {
      model: 'Quote',
      event: 'updated',
      subjectId: quote.id,
      clientId: quote.clientId,
      before: quote,
      after,
      causer: ctx,
    });
    return { quote: after, version: frozen, party, number, validity, issued };
  });

  const outbox = new MailOutbox();
  outbox.job(
    JobName.RenderCommercialPdf,
    { kind: 'quote_version', id: sent.version.id },
    {
      jobId: jobIdFor(JobName.RenderCommercialPdf, 'quote_version', sent.version.id),
      priority: REPORT_JOB_PRIORITY.onDemand,
    },
  );
  const clientUlid = sent.party.client?.ulid ?? null;
  for (const { recipient, link } of sent.issued) {
    outbox.add(
      'quote-sent',
      recipient.email,
      {
        clientName: sent.party.client?.name ?? null,
        quoteUlid: sent.quote.ulid,
        number: sent.number,
        recipientName: recipient.name,
        title: sent.version.title,
        version: sent.version.version,
        totalOnceCents: sent.version.totalOnceCents,
        totalMonthlyCents: sent.version.totalMonthlyCents,
        validUntil: sent.validity.validUntil,
        quoteUrl: link.url,
      },
      { clientUlid },
    );
  }
  const flushed = await flushQuoteOutbox(outbox, sent.quote.ulid, 'envio');
  const mailQueued = flushed.mails.failed === 0;
  const validUntilBr = sent.validity.validUntil.split('-').reverse().join('/');
  const recipients: SentRecipient[] = sent.issued.map(({ recipient, link }) => ({
    name: recipient.name,
    email: recipient.email,
    phone: recipient.phone,
    url: link.url,
    whatsAppUrl: whatsAppUrl(
      recipient.phone,
      whatsAppQuoteText({
        recipientName: recipient.name,
        agencyName: branding.name,
        number: sent.number,
        title: sent.version.title,
        totalOnceCents: sent.version.totalOnceCents,
        totalMonthlyCents: sent.version.totalMonthlyCents,
        validUntil: sent.validity.validUntil,
        url: link.url,
      }),
    ),
    mailQueued,
  }));
  return {
    quoteUlid: sent.quote.ulid,
    versionUlid: sent.version.ulid,
    number: sent.number,
    version: sent.version.version,
    validUntil: sent.validity.validUntil,
    recipients,
    messages: recipients.map((recipient) =>
      recipient.mailQueued
        ? COMMERCIAL_MESSAGES.quote.sent(sent.number, recipient.name, recipient.email, validUntilBr)
        : COMMERCIAL_MESSAGES.quote.mailQueueDown(recipient.name),
    ),
  };
}
