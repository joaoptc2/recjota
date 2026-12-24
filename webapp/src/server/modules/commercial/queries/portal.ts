import 'server-only';
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { quotePolicy } from '@/server/authz/policies/quote';
import { assertCan, can, isClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients, quoteAcceptances, quotes, quoteVersions } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { logger } from '@/server/lib/logger';
import { memoizePerRequest } from '@/server/lib/request-memo';
import { agencyDateBr, agencyDateTimeBr, COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { AcceptanceChannel, QuoteStatus, QuoteVersionStatus } from '@/shared/enums';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import {
  PORTAL_QUOTE_STATUS_LABELS,
  type PortalQuoteStatus,
  QUOTE_SCREEN_MESSAGES,
  quoteEyebrowOf,
} from '@/shared/rules/commercial/quote-screens';
import { sha256Hex } from '@/shared/rules/evidence';
import { documentNumberOf } from '../numbering';
import type { QuotePdfFile } from '../pdf-job';
import { receiptPdfOrConflict } from '../pdf-job';
import { type PortalQuoteDetail, portalQuoteDetail } from '../portal-quote';
import { findQuoteByUlid, quoteRecordOf } from '../records';

/**
 * Orçamentos no portal do cliente (ESPEC-FASES-2-4, G.2.7 e A.18; passo C11a): a aba "Orçamentos"
 * de `/portal/contratos`, o cartão "Orçamento ou contrato aguardando você" do "Seu painel", a
 * página de um orçamento (o mesmo documento da página pública, conferido pelo hash) e o
 * comprovante. Só o `client_admin` (`commercial.portal`): o `client_viewer` não vê valores (403
 * pela policy); a agência usa o painel. Alcance pelo `tenantScope`; cada linha ainda passa pela
 * policy. Nada técnico sai daqui: nem token, nem IP, nem hash (só o código curto do documento).
 */

/** Só o portal com `commercial.portal`; quem não alcança recebe 403. */
function assertPortalCommercial(ctx: RequestContext): void {
  if (!isClient(ctx)) {
    throw new ForbiddenError();
  }
  assertCan(ctx, quotePolicy, 'viewAny');
}

export interface PortalQuoteRow {
  ulid: string;
  number: string;
  title: string;
  status: PortalQuoteStatus;
  statusLabel: string;
  totalOnceCents: number;
  totalMonthlyCents: number;
  /** "Vale até 08/01/2027" (aguardando) ou "Aceito em 24/12/2026" etc. */
  dateLine: string | null;
  /** Nome do cliente, só quando a pessoa alcança mais de um. */
  clientName: string | null;
  href: string;
  awaitingYou: boolean;
}

/** Como o cliente lê a situação (o "Enviado" da agência é "Aguardando sua resposta"). */
export function portalQuoteStatusOf(input: {
  status: QuoteStatus;
  expiresAt: Date | null;
  now: Date;
}): PortalQuoteStatus {
  switch (input.status) {
    case QuoteStatus.Accepted:
      return 'accepted';
    case QuoteStatus.Declined:
      return 'declined';
    case QuoteStatus.Canceled:
      return 'canceled';
    case QuoteStatus.Expired:
      return 'expired';
    default:
      return input.expiresAt !== null && input.now.getTime() > input.expiresAt.getTime()
        ? 'expired'
        : 'open';
  }
}

function dateLineOf(
  status: PortalQuoteStatus,
  quote: { expiresAt: Date | null; acceptedAt: Date | null; declinedAt: Date | null },
): string | null {
  if (status === 'open' && quote.expiresAt !== null) {
    return QUOTE_SCREEN_MESSAGES.validUntil(agencyDateBr(quote.expiresAt));
  }
  if (status === 'accepted' && quote.acceptedAt !== null) {
    return `Aceito em ${agencyDateBr(quote.acceptedAt)}`;
  }
  if (status === 'declined' && quote.declinedAt !== null) {
    return `Recusado em ${agencyDateBr(quote.declinedAt)}`;
  }
  if (status === 'expired' && quote.expiresAt !== null) {
    return `Venceu em ${agencyDateBr(quote.expiresAt)}`;
  }
  return null;
}

async function portalQuoteRows(ctx: RequestContext): Promise<PortalQuoteRow[]> {
  const db = getDb();
  const rows = await db
    .select({ quote: quotes, clientName: clients.name })
    .from(quotes)
    .innerJoin(clients, eq(clients.id, quotes.clientId))
    .where(
      and(
        isNotNull(quotes.clientId),
        tenantScope(ctx, quotes.clientId),
        isNull(clients.deletedAt),
        ne(quotes.status, QuoteStatus.Draft),
        isNotNull(quotes.numberSeq),
      ),
    )
    .orderBy(desc(sql`coalesce(${quotes.sentAt}, ${quotes.createdAt})`), desc(quotes.id));
  const visible = rows.filter(({ quote }) =>
    can(ctx, quotePolicy, 'view', quoteRecordOf({ ...quote, leadOwnerUserId: null })),
  );
  if (visible.length === 0) {
    return [];
  }
  // A versão que vale para o cliente: a aceita ou a enviada (a mesma regra de `portalQuoteDetail`).
  const versions = await db
    .select({
      quoteId: quoteVersions.quoteId,
      version: quoteVersions.version,
      status: quoteVersions.status,
      title: quoteVersions.title,
      totalOnceCents: quoteVersions.totalOnceCents,
      totalMonthlyCents: quoteVersions.totalMonthlyCents,
    })
    .from(quoteVersions)
    .where(
      and(
        inArray(
          quoteVersions.quoteId,
          visible.map(({ quote }) => quote.id),
        ),
        or(
          eq(quoteVersions.status, QuoteVersionStatus.Sent),
          eq(quoteVersions.status, QuoteVersionStatus.Superseded),
        ),
      ),
    );
  const now = await dbClock(db);
  const showClient = new Set(visible.map(({ quote }) => quote.clientId)).size > 1;
  return visible.flatMap(({ quote, clientName }) => {
    const ofQuote = versions.filter((version) => version.quoteId === quote.id);
    const live =
      quote.status === QuoteStatus.Accepted && quote.acceptedVersion !== null
        ? ofQuote.find((version) => version.version === quote.acceptedVersion)
        : ofQuote.find((version) => version.status === QuoteVersionStatus.Sent);
    const number = documentNumberOf('quote', quote);
    if (live === undefined || number === null) {
      return [];
    }
    const status = portalQuoteStatusOf({ status: quote.status, expiresAt: quote.expiresAt, now });
    return [
      {
        ulid: quote.ulid,
        number,
        title: live.title,
        status,
        statusLabel: PORTAL_QUOTE_STATUS_LABELS[status],
        totalOnceCents: live.totalOnceCents,
        totalMonthlyCents: live.totalMonthlyCents,
        dateLine: dateLineOf(status, quote),
        clientName: showClient ? clientName : null,
        href: COMMERCIAL_ROUTES.portalQuote(quote.ulid),
        awaitingYou:
          status === 'open' &&
          quotePolicy.acceptInPortal(ctx, quoteRecordOf({ ...quote, leadOwnerUserId: null })),
      },
    ];
  });
}

/** Aba "Orçamentos" de `/portal/contratos`: os orçamentos enviados ao cliente, do mais novo. */
export async function listPortalQuotes(ctx: RequestContext): Promise<PortalQuoteRow[]> {
  assertPortalCommercial(ctx);
  return portalQuoteRows(ctx);
}

export interface PortalCommercialPending {
  title: string;
  hint: string;
  rows: PortalQuoteRow[];
}

/**
 * Cartão "Orçamento ou contrato aguardando você" do "Seu painel" (A.18, só client_admin): os
 * orçamentos que esperam a resposta dele. Sem pendência ou sem `commercial.portal` → `null`. A
 * parte de contratos (assinatura) entra no passo C11b.
 */
export async function portalCommercialPending(
  ctx: RequestContext,
): Promise<PortalCommercialPending | null> {
  if (!isClient(ctx) || !can(ctx, quotePolicy, 'viewAny')) {
    return null;
  }
  const rows = (await portalQuoteRows(ctx)).filter((row) => row.awaitingYou);
  if (rows.length === 0) {
    return null;
  }
  return {
    title: QUOTE_SCREEN_MESSAGES.pendingTitle,
    hint: QUOTE_SCREEN_MESSAGES.pendingHint(rows.length),
    rows,
  };
}

/** O link discreto "Ver orçamentos e contratos" do "Seu painel" (quem pode abrir a área). */
export function canOpenPortalContracts(ctx: RequestContext): boolean {
  return isClient(ctx) && can(ctx, quotePolicy, 'viewAny');
}

// ---------------------------------------------------------------------------
// Página do orçamento no portal

export interface PortalQuotePage {
  detail: PortalQuoteDetail;
  eyebrow: string;
  statusLabel: string;
  /** O documento guardado, só quando confere com o hash do envio. */
  documentHtml: string | null;
  pdfHref: string;
  receiptHref: string | null;
  acceptedLine: string | null;
}

function acceptedLineOf(acceptance: NonNullable<PortalQuoteDetail['acceptance']>): string {
  const when = agencyDateTimeBr(new Date(acceptance.acceptedAt));
  const channel =
    QUOTE_SCREEN_MESSAGES.portalAcceptedChannel[
      acceptance.channel === AcceptanceChannel.Portal
        ? 'portal'
        : acceptance.channel === AcceptanceChannel.Link
          ? 'link'
          : 'reported'
    ];
  return `${QUOTE_SCREEN_MESSAGES.portalAcceptedBy(acceptance.signerName, when.date, when.time)} ${channel.charAt(0).toUpperCase()}${channel.slice(1)}.`;
}

function portalStatusOfState(state: PortalQuoteDetail['state']): PortalQuoteStatus {
  switch (state) {
    case 'accepted':
      return 'accepted';
    case 'declined':
      return 'declined';
    case 'canceled':
    case 'client_archived':
    case 'revoked':
      return 'canceled';
    case 'expired':
    case 'link_expired':
      return 'expired';
    case 'superseded':
    case 'not_found':
      return 'superseded';
    case 'open':
      return 'open';
  }
}

/**
 * `/portal/contratos/orcamentos/<ulid>`: inexistente ou rascunho → 404; de outro cliente → 403
 * (policy). O documento só aparece se conferir com o `content_sha256` do envio (senão, o aviso
 * do C6: "o documento não confere com o registro", sem "Aceitar orçamento" e com o alerta
 * `commercial_integrity` no log; C16, achado C15-05).
 */
export const loadPortalQuotePage = memoizePerRequest(
  async (ctx: RequestContext, quoteUlid: string): Promise<PortalQuotePage> => {
    assertPortalCommercial(ctx);
    const detail = await portalQuoteDetail(ctx, quoteUlid);
    const intact =
      detail.documentHtml !== null &&
      detail.contentSha256 !== null &&
      sha256Hex(detail.documentHtml) === detail.contentSha256;
    if (!intact && detail.documentHtml !== null) {
      logger.error(
        { quote_ulid: detail.quoteUlid, alert: 'commercial_integrity' },
        'Comercial: o documento guardado do orçamento não confere com o content_sha256 do envio',
      );
    }
    const status = portalStatusOfState(detail.state);
    return {
      detail: intact ? detail : { ...detail, canAccept: false, consentTexts: null },
      eyebrow: quoteEyebrowOf(detail),
      statusLabel: PORTAL_QUOTE_STATUS_LABELS[status],
      documentHtml: intact ? detail.documentHtml : null,
      pdfHref: COMMERCIAL_ROUTES.portalQuotePdf(detail.quoteUlid),
      receiptHref:
        detail.acceptance === null ? null : COMMERCIAL_ROUTES.portalQuoteReceipt(detail.quoteUlid),
      acceptedLine: detail.acceptance === null ? null : acceptedLineOf(detail.acceptance),
    };
  },
);

/** Título da aba da página do orçamento ("Orçamento 2026/113"). */
export function portalQuoteTitle(page: PortalQuotePage): string {
  return `Orçamento ${page.detail.number}`;
}

/** Comprovante do aceite no portal: o mesmo arquivo do link, pela policy do cliente. */
export async function resolvePortalQuoteReceipt(
  ctx: RequestContext,
  quoteUlid: string,
): Promise<QuotePdfFile> {
  const quote = await findQuoteByUlid(quoteUlid);
  assertCan(ctx, quotePolicy, 'downloadPdf', quoteRecordOf(quote));
  if (!isClient(ctx)) {
    throw new ForbiddenError();
  }
  const number = documentNumberOf('quote', quote);
  const [acceptance] = await getDb()
    .select()
    .from(quoteAcceptances)
    .where(eq(quoteAcceptances.quoteId, quote.id))
    .limit(1);
  if (acceptance === undefined || number === null) {
    throw new NotFoundError(QUOTE_FLOW_MESSAGES.noReceipt);
  }
  return receiptPdfOrConflict(acceptance, number);
}
