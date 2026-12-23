import 'server-only';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { quotePolicy } from '@/server/authz/policies/quote';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { ConflictError, NotFoundError } from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import {
  CommercialEventType,
  CommercialLinkPurpose,
  CommercialLinkRevokedReason,
  QuoteStatus,
  QuoteVersionStatus,
} from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import { quoteLinkExpiresAt } from '@/shared/rules/commercial/validity';
import { whatsAppQuoteText } from '@/shared/rules/commercial/whatsapp';
import { maskEmail } from '@/shared/rules/evidence';
import { whatsAppUrl } from '@/shared/rules/whatsapp';
import { commercialLinkActionSchema } from '@/shared/schemas/commercial';
import { appendCommercialEvent, quoteDocumentKey, userActor } from '../events';
import {
  commercialLinkUnavailableReason,
  issueCommercialLink,
  revokeCommercialLinks,
} from '../links';
import { flushQuoteOutbox } from '../notify';
import { documentNumberOf } from '../numbering';
import { loadQuoteParty } from '../quote-data';
import {
  COMMERCIAL_NOT_FOUND,
  findCommercialLinkByUlid,
  findQuoteById,
  lockCommercialLink,
  lockQuote,
  lockQuoteVersion,
  quoteRecordOf,
} from '../records';

/**
 * "Reenviar link" e "Revogar link" do orçamento (ESPEC-FASES-2-4, G.2.2 item 7 e G.5.3; passo C5),
 * com `manageLinks` e as travas na ordem global (orçamento → versão → link).
 *
 * - Reenviar: só enquanto a versão do link está enviada e o orçamento espera resposta (senão 409
 *   "este link é de uma versão que não está mais valendo"); revoga os links válidos do mesmo e-mail
 *   na versão (`reissued`) e emite um novo, com e-mail e WhatsApp.
 * - Revogar: um link válido deixa de abrir (`manual`); o já revogado responde 409.
 */

async function loadLink(ctx: RequestContext, linkUlid: string) {
  const link = await findCommercialLinkByUlid(linkUlid);
  if (link.purpose !== CommercialLinkPurpose.QuoteAcceptance || link.quoteId === null) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.link);
  }
  const quote = await findQuoteById(link.quoteId);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(quote));
  assertCan(ctx, quotePolicy, 'manageLinks', quoteRecordOf(quote));
  return { link, quote };
}

export interface ReissuedQuoteLink {
  linkUlid: string;
  url: string;
  whatsAppUrl: string;
  mailQueued: boolean;
  message: string;
}

export async function reissueQuoteLink(
  ctx: RequestContext,
  input: unknown,
): Promise<ReissuedQuoteLink> {
  const actor = requireContextUser(ctx);
  const data = parseInput(commercialLinkActionSchema, input);
  const found = await loadLink(ctx, data.linkUlid);
  const branding = await getAgencyBranding();
  const result = await withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.quote.id);
    const version = await lockQuoteVersion(tx, found.link.quoteVersionId ?? 0);
    const link = await lockCommercialLink(tx, found.link.id);
    assertCan(ctx, quotePolicy, 'manageLinks', quoteRecordOf(quote));
    if (
      quote.status !== QuoteStatus.Sent ||
      version.status !== QuoteVersionStatus.Sent ||
      version.expiresAt === null
    ) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.linkVersionNotSent);
    }
    const party = await loadQuoteParty(tx, quote);
    if (party.client?.archived === true) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.clientArchived);
    }
    const now = await dbClock(tx);
    const email = link.recipientEmail;
    const revoked =
      email === null
        ? await revokeCommercialLinks(
            tx,
            { linkId: link.id },
            CommercialLinkRevokedReason.Reissued,
            now,
          )
        : await revokeCommercialLinks(
            tx,
            { quoteVersionId: version.id, recipientEmail: email },
            CommercialLinkRevokedReason.Reissued,
            now,
          );
    const issued = await issueCommercialLink(
      tx,
      {
        purpose: CommercialLinkPurpose.QuoteAcceptance,
        quoteId: quote.id,
        quoteVersionId: version.id,
      },
      { name: link.recipientName, email, phone: link.recipientPhone },
      quoteLinkExpiresAt(version.expiresAt),
      actor.id,
    );
    const documentKey = quoteDocumentKey(quote.ulid);
    await appendCommercialEvent(tx, {
      documentKey,
      type: CommercialEventType.QuoteLinkRevoked,
      actor: userActor(ctx),
      data: { link: link.ulid, reason: CommercialLinkRevokedReason.Reissued, count: revoked },
      refs: { quoteId: quote.id },
    });
    await appendCommercialEvent(tx, {
      documentKey,
      type: CommercialEventType.QuoteLinkIssued,
      actor: userActor(ctx),
      data: {
        link: issued.link.ulid,
        version: version.version,
        email: email === null ? null : maskEmail(email),
      },
      refs: { quoteId: quote.id },
    });
    return { quote, version, party, issued, number: documentNumberOf('quote', quote) ?? '' };
  });

  const recipientLabel =
    result.issued.link.recipientName ?? result.issued.link.recipientEmail ?? '';
  let mailQueued = true;
  if (result.issued.link.recipientEmail !== null) {
    const outbox = new MailOutbox();
    outbox.add(
      'quote-sent',
      result.issued.link.recipientEmail,
      {
        clientName: result.party.client?.name ?? null,
        quoteUlid: result.quote.ulid,
        number: result.number,
        recipientName: result.issued.link.recipientName,
        title: result.version.title,
        version: result.version.version,
        totalOnceCents: result.version.totalOnceCents,
        totalMonthlyCents: result.version.totalMonthlyCents,
        validUntil: result.version.validUntil ?? '',
        quoteUrl: result.issued.url,
      },
      { clientUlid: result.party.client?.ulid ?? null },
    );
    mailQueued =
      (await flushQuoteOutbox(outbox, result.quote.ulid, 'reenvio do link')).mails.failed === 0;
  }
  return {
    linkUlid: result.issued.link.ulid,
    url: result.issued.url,
    whatsAppUrl: whatsAppUrl(
      result.issued.link.recipientPhone,
      whatsAppQuoteText({
        recipientName: result.issued.link.recipientName,
        agencyName: branding.name,
        number: result.number,
        title: result.version.title,
        totalOnceCents: result.version.totalOnceCents,
        totalMonthlyCents: result.version.totalMonthlyCents,
        validUntil: result.version.validUntil ?? '',
        url: result.issued.url,
      }),
    ),
    mailQueued,
    message: mailQueued
      ? QUOTE_FLOW_MESSAGES.linkReissued(recipientLabel)
      : COMMERCIAL_MESSAGES.quote.mailQueueDown(recipientLabel),
  };
}

export async function revokeQuoteLink(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(commercialLinkActionSchema, input);
  const found = await loadLink(ctx, data.linkUlid);
  return withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.quote.id);
    await lockQuoteVersion(tx, found.link.quoteVersionId ?? 0);
    const link = await lockCommercialLink(tx, found.link.id);
    assertCan(ctx, quotePolicy, 'manageLinks', quoteRecordOf(quote));
    const now = await dbClock(tx);
    if (commercialLinkUnavailableReason(link, now) !== null) {
      throw new ConflictError(QUOTE_FLOW_MESSAGES.linkAlreadyRevoked);
    }
    await revokeCommercialLinks(tx, { linkId: link.id }, CommercialLinkRevokedReason.Manual, now);
    await appendCommercialEvent(tx, {
      documentKey: quoteDocumentKey(quote.ulid),
      type: CommercialEventType.QuoteLinkRevoked,
      actor: userActor(ctx),
      data: { link: link.ulid, reason: CommercialLinkRevokedReason.Manual },
      refs: { quoteId: quote.id },
    });
    return {
      message: QUOTE_FLOW_MESSAGES.linkRevoked(link.recipientName ?? link.recipientEmail ?? ''),
    };
  });
}
