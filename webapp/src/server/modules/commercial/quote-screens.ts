import 'server-only';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { commercialLeadPolicy, contractPolicy, quotePolicy } from '@/server/authz/policies';
import { assertCan, can, seesEveryClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  clients,
  commercialLeads,
  commercialLinks,
  contracts,
  quoteAcceptances,
  quoteVersions,
  serviceCatalogItems,
  users,
} from '@/server/db/schema';
import { dbClock } from '@/server/lib/evidence';
import { memoizePerRequest } from '@/server/lib/request-memo';
import { assertCanOpenAgencyArea } from '@/server/modules/shell/navigation';
import { agencyDateBr, agencyDateTimeBr, COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import {
  type AcceptanceChannel,
  CommercialEventType,
  type CommercialPdfStatus,
  ContractStatus,
  LeadStatus,
  QuoteStatus,
  QuoteVersionStatus,
} from '@/shared/enums';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { QUOTE_DETAIL_MESSAGES } from '@/shared/rules/commercial/agency-screens';
import { leadDisplayName } from '@/shared/rules/commercial/leads';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import type { QuoteBlocker } from '@/shared/rules/commercial/quote-blockers';
import { quoteSendBlockers } from '@/shared/rules/commercial/quote-blockers';
import {
  type EditorCatalogItem,
  type EditorState,
  editorStateOf,
} from '@/shared/rules/commercial/quote-editor';
import { quoteValidity } from '@/shared/rules/commercial/validity';
import { buildQuoteDocument } from './documents/quote-html';
import { listCommercialEvents, quoteDocumentKey, verifyCommercialTrail } from './events';
import { documentNumberOf, previewDocumentNumber } from './numbering';
import {
  blockerInputOf,
  contratadaFromSettings,
  loadQuoteParty,
  loadVersionChildren,
  type QuoteParty,
  quoteSnapshotOf,
} from './quote-data';
import {
  findQuoteByUlid,
  type QuoteVersionRow,
  type QuoteWithParty,
  quoteRecordOf,
} from './records';
import { readCommercialSettings } from './settings';

/**
 * Leituras das telas da agência do orçamento (ESPEC-FASES-2-4, G.2.2 e G.6; passo C10b): "Novo
 * orçamento", o editor com os totais ao vivo e o "Revisar e enviar" (prévia do documento e
 * pendências), e a página do orçamento (versões, links, aceite, contrato e a trilha com "Trilha
 * íntegra"). Carga por ULID sem escopo e a policy decide (403 de outro cliente; 404 do que não
 * existe); listas de cliente por `tenantScope`. Uma leitura por requisição (`memoizePerRequest`).
 * Nada de token em claro: o link só existe no envio e no "Reenviar link".
 */

const db = (): DbOrTx => getDb();

function quoteOf(found: QuoteWithParty) {
  return quoteRecordOf(found);
}

async function draftVersionOf(quoteId: number): Promise<QuoteVersionRow | null> {
  const [row] = await db()
    .select()
    .from(quoteVersions)
    .where(
      and(eq(quoteVersions.quoteId, quoteId), eq(quoteVersions.status, QuoteVersionStatus.Draft)),
    )
    .limit(1);
  return row ?? null;
}

function partyView(party: QuoteParty) {
  if (party.client !== null) {
    return {
      kind: 'client' as const,
      name: party.client.name,
      href: CLIENT_ROUTES.show(party.client.ulid),
      archived: party.client.archived,
    };
  }
  if (party.lead !== null) {
    return {
      kind: 'lead' as const,
      name: party.lead.name,
      href: COMMERCIAL_ROUTES.lead(party.lead.ulid),
      archived: false,
    };
  }
  return { kind: 'lead' as const, name: 'contato', href: null, archived: false };
}

function restoreMessage(quote: { restoreAttentionAt: Date | null }): string | null {
  return quote.restoreAttentionAt === null
    ? null
    : COMMERCIAL_MESSAGES.quote.restoreAttention(agencyDateBr(quote.restoreAttentionAt));
}

// ---------------------------------------------------------------------------
// "Novo orçamento"

export interface NewQuotePage {
  clients: Array<{ ulid: string; name: string }>;
  leads: Array<{ ulid: string; name: string }>;
  selected: { kind: 'client' | 'lead'; ulid: string } | null;
}

/** A tela "Novo orçamento": clientes ativos do alcance e contatos em negociação que a pessoa alcança. */
export async function loadNewQuotePage(
  ctx: RequestContext,
  query: { cliente?: string | null; contato?: string | null },
): Promise<NewQuotePage> {
  assertCanOpenAgencyArea(ctx, 'commercial');
  assertCan(ctx, quotePolicy, 'create');
  const clientRows = await db()
    .select({ ulid: clients.ulid, name: clients.name })
    .from(clients)
    .where(and(tenantScope(ctx, clients.id), isNull(clients.deletedAt)))
    .orderBy(asc(clients.name));
  const leadRows = can(ctx, commercialLeadPolicy, 'viewAny')
    ? await db()
        .select({
          ulid: commercialLeads.ulid,
          contactName: commercialLeads.contactName,
          organizationName: commercialLeads.organizationName,
          ownerUserId: commercialLeads.ownerUserId,
          createdBy: commercialLeads.createdBy,
        })
        .from(commercialLeads)
        .where(eq(commercialLeads.status, LeadStatus.Open))
        .orderBy(asc(commercialLeads.contactName))
    : [];
  const userId = ctx.user?.id ?? null;
  const leads = leadRows
    .filter(
      (lead) => seesEveryClient(ctx) || lead.ownerUserId === userId || lead.createdBy === userId,
    )
    .map((lead) => ({
      ulid: lead.ulid,
      name: leadDisplayName({
        contactName: lead.contactName,
        organizationName: lead.organizationName,
      }),
    }));
  const clientList = clientRows.map((row) => ({ ulid: row.ulid, name: row.name }));
  const cliente = query.cliente?.trim() ?? '';
  const contato = query.contato?.trim() ?? '';
  const selected =
    cliente !== '' && clientList.some((row) => row.ulid === cliente)
      ? { kind: 'client' as const, ulid: cliente }
      : contato !== '' && leads.some((row) => row.ulid === contato)
        ? { kind: 'lead' as const, ulid: contato }
        : null;
  return { clients: clientList, leads, selected };
}

/** Pode criar orçamento (o botão "Novo orçamento" do hub, do contato e do cliente). */
export function canCreateQuote(ctx: RequestContext): boolean {
  return can(ctx, quotePolicy, 'create');
}

// ---------------------------------------------------------------------------
// Editor

export type QuoteEditorPage =
  | {
      kind: 'frozen';
      quoteUlid: string;
      numberLabel: string;
      title: string;
    }
  | {
      kind: 'draft';
      quoteUlid: string;
      versionUlid: string;
      lockVersion: number;
      version: number;
      numberLabel: string;
      /** "2026/113" quando o orçamento ainda não tem número (o envio confirma). */
      nextNumber: string | null;
      party: ReturnType<typeof partyView>;
      state: EditorState;
      catalog: EditorCatalogItem[];
      contratada: { legalName: string | null; document: string | null };
      /** As pendências do rascunho salvo (as mesmas que o envio confere). */
      blockers: QuoteBlocker[];
      canSend: boolean;
      restoreBlocked: string | null;
      /** Prévia do documento a partir do rascunho salvo (HTML gerado com `escapeHtml`). */
      previewHtml: string;
    };

async function activeCatalog(): Promise<EditorCatalogItem[]> {
  const rows = await db()
    .select()
    .from(serviceCatalogItems)
    .where(isNull(serviceCatalogItems.archivedAt))
    .orderBy(asc(serviceCatalogItems.position), asc(serviceCatalogItems.name));
  return rows.map((row) => ({
    ulid: row.ulid,
    name: row.name,
    description: row.description,
    unit: row.unit,
    unitLabel: row.unitLabel,
    defaultPriceCents: row.defaultPriceCents,
    billing: row.billing,
    includedRevisionRounds: row.includedRevisionRounds,
    deliveryBusinessDays: row.deliveryBusinessDays,
    licenseDefaults: row.licenseDefaults,
    photosIncluded: row.photosIncluded,
    extraPhotoCents: row.extraPhotoCents,
  }));
}

async function catalogUlids(ids: readonly number[]): Promise<Map<number, string>> {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await db()
    .select({ id: serviceCatalogItems.id, ulid: serviceCatalogItems.ulid })
    .from(serviceCatalogItems)
    .where(inArray(serviceCatalogItems.id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, row.ulid]));
}

async function getQuoteEditorPage(ctx: RequestContext, ulid: string): Promise<QuoteEditorPage> {
  assertCanOpenAgencyArea(ctx, 'commercial');
  const quote = await findQuoteByUlid(ulid);
  assertCan(ctx, quotePolicy, 'view', quoteOf(quote));
  const numberLabel = documentNumberOf('quote', quote) ?? 'Rascunho';
  const draft = await draftVersionOf(quote.id);
  if (draft === null || quote.status === QuoteStatus.Accepted) {
    return { kind: 'frozen', quoteUlid: quote.ulid, numberLabel, title: quote.title };
  }
  assertCan(ctx, quotePolicy, 'update', quoteOf(quote));
  const reader = db();
  const [children, settings, party, catalog] = await Promise.all([
    loadVersionChildren(reader, draft.id),
    readCommercialSettings(reader),
    loadQuoteParty(reader, quote),
    activeCatalog(),
  ]);
  const contratada = await contratadaFromSettings(reader, settings);
  const ulids = await catalogUlids(
    children.items.map((item) => item.catalogItemId).filter((id): id is number => id !== null),
  );
  const state = editorStateOf({
    title: draft.title,
    subtitle: draft.subtitle,
    contratante: draft.contratante,
    items: children.items.map((item) => ({
      catalogItemUlid: item.catalogItemId === null ? null : (ulids.get(item.catalogItemId) ?? null),
      groupLabel: item.groupLabel,
      name: item.name,
      description: item.description,
      unit: item.unit,
      unitLabel: item.unitLabel,
      quantityMilli: item.quantityMilli,
      unitPriceCents: item.unitPriceCents,
      billing: item.billing,
      months: item.months,
      includedRevisionRounds: item.includedRevisionRounds,
      deliveryBusinessDays: item.deliveryBusinessDays,
      license: item.license,
      photosIncluded: item.photosIncluded,
      extraPhotoCents: item.extraPhotoCents,
    })),
    discount: { kind: draft.discountKind, bps: draft.discountBps, cents: draft.discountCents },
    installments: children.installments,
    monthlyDueDay: draft.monthlyDueDay,
    conditions: draft.conditions,
    validDays: draft.validDays,
    contractRequired: draft.contractRequired,
    estimatedTaxesBps: draft.estimatedTaxesBps,
  });
  const blockers = quoteSendBlockers(blockerInputOf({ version: draft, ...children, contratada }));
  const nextNumber =
    quote.numberSeq === null ? (await previewDocumentNumber(reader, 'quote')).number : null;
  const now = await dbClock(reader);
  const validity = quoteValidity(now, draft.validDays);
  const previewHtml = buildQuoteDocument(
    quoteSnapshotOf({
      number: documentNumberOf('quote', quote) ?? nextNumber ?? 'Rascunho',
      version: draft,
      items: children.items,
      installments: children.installments,
      contratada,
      issuedOn: validity.issuedOn,
      validUntil: validity.validUntil,
    }),
  );
  return {
    kind: 'draft',
    quoteUlid: quote.ulid,
    versionUlid: draft.ulid,
    lockVersion: draft.lockVersion,
    version: draft.version,
    numberLabel,
    nextNumber,
    party: partyView(party),
    state,
    catalog,
    contratada: { legalName: contratada.legalName, document: contratada.document },
    blockers,
    canSend: can(ctx, quotePolicy, 'send', quoteOf(quote)),
    restoreBlocked: restoreMessage(quote),
    previewHtml,
  };
}

export const loadQuoteEditorPage = memoizePerRequest(getQuoteEditorPage);

// ---------------------------------------------------------------------------
// Página do orçamento

export interface QuoteDetailVersion {
  ulid: string;
  version: number;
  status: QuoteVersionStatus;
  statusLabel: string;
  title: string;
  sentOn: string | null;
  totalOnceCents: number;
  totalMonthlyCents: number;
  pdfStatus: CommercialPdfStatus | null;
  pdfHref: string | null;
}

export interface QuoteDetailLink {
  ulid: string;
  version: number;
  recipientName: string;
  recipientEmail: string;
  state: 'active' | 'revoked' | 'expired';
  opens: number;
  lastOpened: string | null;
}

export interface QuoteTrailEvent {
  seq: number;
  label: string;
  actor: string;
  date: string;
  time: string;
  ip: string | null;
  hashShort: string;
}

export interface QuoteDetailPage {
  quoteUlid: string;
  title: string;
  status: QuoteStatus;
  numberLabel: string;
  currentVersion: number;
  party: ReturnType<typeof partyView>;
  ownerName: string | null;
  sentLine: string | null;
  totals: { totalOnceCents: number; totalMonthlyCents: number };
  versions: QuoteDetailVersion[];
  draft: { ulid: string; version: number; lockVersion: number } | null;
  links: QuoteDetailLink[];
  acceptance: {
    ulid: string;
    line: string;
    reported: boolean;
    receiptReady: boolean;
    receiptHref: string;
    attachmentHref: string | null;
  } | null;
  /** Aceito de contato sem cliente: o caminho para cadastrar o cliente. */
  needsClient: { message: string; leadHref: string | null } | null;
  contract: { ulid: string; label: string; status: ContractStatus; href: string } | null;
  contractRequired: boolean;
  trail: { intact: boolean; events: QuoteTrailEvent[] } | null;
  can: {
    edit: boolean;
    discard: boolean;
    revise: boolean;
    cancel: boolean;
    manageLinks: boolean;
    registerReported: boolean;
    createContract: boolean;
    regeneratePdf: boolean;
  };
  /** Versão enviada que vale (o aceite informado é dela). */
  liveVersion: { ulid: string; version: number } | null;
  restoreBlocked: string | null;
}

const LINK_PURPOSE = 'quote_acceptance' as const;

async function getQuoteDetailPage(ctx: RequestContext, ulid: string): Promise<QuoteDetailPage> {
  assertCanOpenAgencyArea(ctx, 'commercial');
  const quote = await findQuoteByUlid(ulid);
  const record = quoteOf(quote);
  assertCan(ctx, quotePolicy, 'view', record);
  const reader = db();
  const [party, versionRows, linkRows, acceptanceRows, contractRows, owner, now] =
    await Promise.all([
      loadQuoteParty(reader, quote),
      reader
        .select()
        .from(quoteVersions)
        .where(eq(quoteVersions.quoteId, quote.id))
        .orderBy(desc(quoteVersions.version)),
      reader
        .select({ link: commercialLinks, version: quoteVersions.version })
        .from(commercialLinks)
        .innerJoin(quoteVersions, eq(quoteVersions.id, commercialLinks.quoteVersionId))
        .where(
          and(eq(commercialLinks.quoteId, quote.id), eq(commercialLinks.purpose, LINK_PURPOSE)),
        )
        .orderBy(desc(commercialLinks.id)),
      reader.select().from(quoteAcceptances).where(eq(quoteAcceptances.quoteId, quote.id)).limit(1),
      reader
        .select()
        .from(contracts)
        .where(eq(contracts.quoteId, quote.id))
        .orderBy(desc(contracts.id))
        .limit(1),
      quote.ownerUserId === null
        ? Promise.resolve([])
        : reader.select({ name: users.name }).from(users).where(eq(users.id, quote.ownerUserId)),
      dbClock(reader),
    ]);
  const numberLabel = documentNumberOf('quote', quote) ?? 'Rascunho';
  const draftRow = versionRows.find((row) => row.status === QuoteVersionStatus.Draft) ?? null;
  const liveRow =
    quote.status === QuoteStatus.Accepted && quote.acceptedVersion !== null
      ? (versionRows.find((row) => row.version === quote.acceptedVersion) ?? null)
      : (versionRows.find((row) => row.status === QuoteVersionStatus.Sent) ?? null);
  const shown = liveRow ?? draftRow ?? versionRows[0] ?? null;
  const versions: QuoteDetailVersion[] = versionRows
    .filter((row) => row.status !== QuoteVersionStatus.Discarded)
    .map((row) => ({
      ulid: row.ulid,
      version: row.version,
      status: row.status,
      statusLabel: QuoteVersionStatus.label(row.status),
      title: row.title,
      sentOn: row.frozenAt === null ? null : agencyDateBr(row.frozenAt),
      totalOnceCents: row.totalOnceCents,
      totalMonthlyCents: row.totalMonthlyCents,
      pdfStatus: row.frozenAt === null ? null : row.pdfStatus,
      pdfHref:
        row.frozenAt !== null && row.pdfStatus === 'ready'
          ? COMMERCIAL_ROUTES.quotePdf(quote.ulid, row.version)
          : null,
    }));
  const links: QuoteDetailLink[] = linkRows.map(({ link, version }) => {
    const lastOpened = link.lastOpenedAt === null ? null : agencyDateTimeBr(link.lastOpenedAt);
    return {
      ulid: link.ulid,
      version,
      recipientName: link.recipientName ?? link.recipientEmail ?? '',
      recipientEmail: link.recipientEmail ?? '',
      state:
        link.revokedAt !== null
          ? 'revoked'
          : link.expiresAt.getTime() <= now.getTime()
            ? 'expired'
            : 'active',
      opens: link.openCount,
      lastOpened: lastOpened === null ? null : `${lastOpened.date} às ${lastOpened.time}`,
    };
  });
  const liveOpens = linkRows
    .filter(({ version }) => liveRow !== null && version === liveRow.version)
    .reduce((sum, { link }) => sum + link.openCount, 0);
  const acceptanceRow = acceptanceRows[0] ?? null;
  const acceptance =
    acceptanceRow === null
      ? null
      : (() => {
          const when = agencyDateTimeBr(acceptanceRow.acceptedAt);
          return {
            ulid: acceptanceRow.ulid,
            line: QUOTE_DETAIL_MESSAGES.acceptedBy(
              acceptanceRow.signerName,
              when.date,
              when.time,
              QUOTE_DETAIL_MESSAGES.acceptanceChannel[acceptanceRow.channel as AcceptanceChannel],
            ),
            reported: acceptanceRow.channel === 'agency_reported',
            receiptReady: acceptanceRow.receiptPdfStatus === 'ready',
            receiptHref: COMMERCIAL_ROUTES.quoteReceipt(quote.ulid),
            attachmentHref:
              acceptanceRow.reportedEvidencePath === null
                ? null
                : COMMERCIAL_ROUTES.acceptanceAttachment(acceptanceRow.ulid),
          };
        })();
  const contractRow = contractRows[0] ?? null;
  const contract =
    contractRow === null
      ? null
      : {
          ulid: contractRow.ulid,
          label: documentNumberOf('contract', contractRow) ?? QUOTE_DETAIL_MESSAGES.contractNone,
          status: contractRow.status,
          href: COMMERCIAL_ROUTES.contract(contractRow.ulid),
        };
  const contractRequired = liveRow?.contractRequired ?? shown?.contractRequired ?? true;
  const needsClient =
    quote.status === QuoteStatus.Accepted && quote.clientId === null && acceptanceRow !== null
      ? {
          message: QUOTE_DETAIL_MESSAGES.needsClient(
            acceptanceRow.signerName,
            agencyDateBr(acceptanceRow.acceptedAt),
          ),
          leadHref: party.lead === null ? null : COMMERCIAL_ROUTES.lead(party.lead.ulid),
        }
      : null;

  let trail: QuoteDetailPage['trail'] = null;
  if (can(ctx, quotePolicy, 'viewTrail', record)) {
    const key = quoteDocumentKey(quote.ulid);
    const [events, verification] = await Promise.all([
      listCommercialEvents(reader, key),
      verifyCommercialTrail(reader, key),
    ]);
    trail = {
      intact: verification.ok,
      events: events.map((event) => {
        const when = agencyDateTimeBr(event.occurredAt);
        return {
          seq: event.seq,
          label: CommercialEventType.label(event.type),
          actor: event.actorLabel,
          date: when.date,
          time: when.time,
          ip: event.ip,
          hashShort: event.hash.slice(0, 12),
        };
      }),
    };
  }
  const canCreateContract =
    quote.status === QuoteStatus.Accepted &&
    contractRequired &&
    quote.clientId !== null &&
    (contractRow === null || contractRow.status === ContractStatus.Canceled) &&
    can(ctx, contractPolicy, 'create', { clientId: quote.clientId });
  return {
    quoteUlid: quote.ulid,
    title: quote.title,
    status: quote.status,
    numberLabel,
    currentVersion: quote.currentVersion,
    party: partyView(party),
    ownerName: owner[0]?.name ?? null,
    sentLine:
      quote.sentAt === null
        ? null
        : QUOTE_DETAIL_MESSAGES.sentLine(
            agencyDateBr(quote.sentAt),
            liveOpens,
            quote.status === QuoteStatus.Sent && quote.expiresAt !== null
              ? agencyDateBr(quote.expiresAt)
              : null,
          ),
    totals: {
      totalOnceCents: shown?.totalOnceCents ?? 0,
      totalMonthlyCents: shown?.totalMonthlyCents ?? 0,
    },
    versions,
    draft:
      draftRow === null
        ? null
        : { ulid: draftRow.ulid, version: draftRow.version, lockVersion: draftRow.lockVersion },
    links,
    acceptance,
    needsClient,
    contract,
    contractRequired,
    trail,
    can: {
      edit: draftRow !== null && can(ctx, quotePolicy, 'update', record),
      discard: draftRow !== null && can(ctx, quotePolicy, 'update', record),
      revise: draftRow === null && can(ctx, quotePolicy, 'revise', record),
      cancel: can(ctx, quotePolicy, 'cancel', record),
      manageLinks:
        quote.status === QuoteStatus.Sent && can(ctx, quotePolicy, 'manageLinks', record),
      registerReported:
        quote.status === QuoteStatus.Sent &&
        liveRow !== null &&
        can(ctx, quotePolicy, 'registerReportedAcceptance', record),
      createContract: canCreateContract,
      regeneratePdf: can(ctx, quotePolicy, 'manageLinks', record),
    },
    liveVersion: liveRow === null ? null : { ulid: liveRow.ulid, version: liveRow.version },
    restoreBlocked: restoreMessage(quote),
  };
}

export const loadQuoteDetailPage = memoizePerRequest(getQuoteDetailPage);

/** Título da aba: "Orçamento 2026/113" ou "Orçamento (rascunho)". */
export function quotePageTitle(page: { numberLabel: string }): string {
  return page.numberLabel === 'Rascunho' ? 'Orçamento (rascunho)' : `Orçamento ${page.numberLabel}`;
}
