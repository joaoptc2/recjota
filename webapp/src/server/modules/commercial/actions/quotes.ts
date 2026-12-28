import 'server-only';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { quotePolicy } from '@/server/authz/policies/quote';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, type Transaction, withTransaction } from '@/server/db/client';
import {
  clients,
  commercialLinks,
  contractSigners,
  contracts,
  contractVersions,
  quoteInstallments,
  quoteItems,
  quotes,
  quoteVersions,
  serviceCatalogItems,
} from '@/server/db/schema';
import { ConflictError, NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import {
  BrDocumentKind,
  CommercialEventType,
  CommercialLinkRevokedReason,
  ContractStatus,
  LeadStatus,
  QuoteStatus,
  QuoteVersionStatus,
} from '@/shared/enums';
import { parseBrDocument } from '@/shared/rules/br-document';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { emptyParty, type PartySnapshot } from '@/shared/rules/commercial/party';
import { quoteSendBlockers } from '@/shared/rules/commercial/quote-blockers';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import { computeQuoteTotals } from '@/shared/rules/commercial/totals';
import {
  cancelQuoteSchema,
  createQuoteSchema,
  discardQuoteDraftSchema,
  reviseQuoteSchema,
  type SaveQuoteDraftData,
  saveQuoteDraftSchema,
} from '@/shared/schemas/commercial';
import { appendCommercialEvent, quoteDocumentKey, userActor } from '../events';
import { convertedLeadConflict, findLeadByUlid, type LeadRow } from '../lead-records';
import { revokeCommercialLinks } from '../links';
import { flushQuoteOutbox } from '../notify';
import { documentNumberOf } from '../numbering';
import {
  blockerInputOf,
  contratadaFromSettings,
  loadQuoteParty,
  loadVersionChildren,
} from '../quote-data';
import {
  findQuoteById,
  findQuoteByUlid,
  findQuoteVersionByUlid,
  lockQuote,
  lockQuoteVersion,
  type QuoteRow,
  type QuoteVersionRow,
  type QuoteWithParty,
  quoteRecordOf,
} from '../records';
import { readCommercialSettings } from '../settings';

/**
 * Orçamento na agência (ESPEC-FASES-2-4, G.2.2 e G.5.3; passo C5): criar (rascunho sem número),
 * salvar o rascunho (itens, grupos, desconto, fee, tributos, condições e plano, com os totais da
 * mesma função pura do editor), criar a versão seguinte, descartar o rascunho (o nunca enviado se
 * apaga) e cancelar. O envio fica em `send-quote.ts`.
 *
 * Padrão: carga sem escopo por ULID (404), policy (403), transação com as travas na ordem global
 * (orçamento → versão → contrato → … → links), a versão lida (`lockVersion`, 409) e o cliente
 * arquivado recusado (409). Auditoria (`Quote`) e trilha encadeada na mesma transação.
 */

// ---------------------------------------------------------------------------
// Peças

async function catalogIdsByUlid(
  db: DbOrTx,
  ulids: readonly string[],
): Promise<Map<string, number>> {
  const valid = [...new Set(ulids.filter((ulid) => isUlid(ulid)))];
  if (valid.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: serviceCatalogItems.id, ulid: serviceCatalogItems.ulid })
    .from(serviceCatalogItems)
    .where(inArray(serviceCatalogItems.ulid, valid));
  return new Map(rows.map((row) => [row.ulid, row.id]));
}

/**
 * Retrato do contratante a partir do cliente (ESPEC-FASE-5, D-D1 e D-D4). O documento do cliente
 * entra **normalizado**: o aceite compara o CPF de quem aceita com o do retrato normalizado
 * (`acceptancePayloadOf`), e o cliente com "123.456.789-09" gravado (legado ou importado) dava
 * "documento não confere" se o orçamento saísse sem o editor salvar o contratante. Documento que não
 * fecha (legado inválido) fica de fora; sem documento, PJ (CNPJ é o padrão).
 */
function contratanteFromClient(client: {
  name: string;
  legalName: string | null;
  document: string | null;
}): PartySnapshot {
  const parsed = client.document === null ? null : parseBrDocument(client.document);
  const valid = parsed?.ok === true ? parsed : null;
  const legal = client.legalName?.trim() || client.name;
  return {
    ...emptyParty(valid?.kind ?? BrDocumentKind.Cnpj),
    name: legal,
    tradeName: legal === client.name ? null : client.name,
    document: valid?.value ?? null,
  };
}

/**
 * Retrato do contratante a partir do contato (ESPEC-FASE-5, D-D1): o tipo segue o documento do
 * contato; sem documento, PJ (antes caía em PF quando o contato não tinha clínica). PJ leva a
 * clínica (ou o nome do contato) como razão social e o contato como representante.
 */
function contratanteFromLead(lead: LeadRow): PartySnapshot {
  const kind = lead.documentKind ?? BrDocumentKind.Cnpj;
  const isCompany = kind === 'cnpj';
  return {
    ...emptyParty(kind),
    name: isCompany ? lead.organizationName?.trim() || lead.contactName : lead.contactName,
    tradeName: null,
    document: lead.document,
    cityUf: lead.city,
    email: lead.email,
    phone: lead.phone,
    representativeName: isCompany ? lead.contactName : null,
  };
}

/** 409 com o texto da versão congelada, da versão lida ou do orçamento que não muda mais. */
function assertDraftVersion(version: QuoteVersionRow, quote: QuoteRow, lockVersion: number): void {
  if (version.quoteId !== quote.id) {
    throw new NotFoundError(QUOTE_FLOW_MESSAGES.versionNotFound);
  }
  if (version.status !== QuoteVersionStatus.Draft) {
    throw new ConflictError(COMMERCIAL_MESSAGES.quote.frozen);
  }
  if (version.lockVersion !== lockVersion) {
    throw new ConflictError(COMMERCIAL_MESSAGES.quote.conflict);
  }
}

/** Orçamento e versão por ULID, autorizados para ler (403 de outro cliente vem antes de tudo). */
async function loadForAction(
  ctx: RequestContext,
  quoteUlid: string,
  versionUlid: string,
): Promise<{ quote: QuoteWithParty; version: QuoteVersionRow }> {
  const quote = await findQuoteByUlid(quoteUlid);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(quote));
  const version = await findQuoteVersionByUlid(versionUlid);
  if (version.quoteId !== quote.id) {
    throw new NotFoundError(QUOTE_FLOW_MESSAGES.versionNotFound);
  }
  return { quote, version };
}

// ---------------------------------------------------------------------------
// "Novo orçamento"

export interface CreatedQuote {
  quote: QuoteRow;
  version: QuoteVersionRow;
}

export async function createQuote(ctx: RequestContext, input: unknown): Promise<CreatedQuote> {
  assertCan(ctx, quotePolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(createQuoteSchema, input);
  return withTransaction(async (tx) => {
    let clientId: number | null = null;
    let lead: LeadRow | null = null;
    let contratante: PartySnapshot;
    if (data.clientUlid !== null) {
      const [client] = isUlid(data.clientUlid)
        ? await tx
            .select({
              id: clients.id,
              name: clients.name,
              legalName: clients.legalName,
              document: clients.document,
              deletedAt: clients.deletedAt,
            })
            .from(clients)
            .where(eq(clients.ulid, data.clientUlid))
            .limit(1)
        : [];
      if (client === undefined) {
        throw new NotFoundError('Não encontramos este cliente. Volte para a lista de clientes.');
      }
      assertCan(ctx, quotePolicy, 'update', {
        clientId: client.id,
        leadId: null,
        ownerUserId: actor.id,
        leadOwnerUserId: null,
        status: QuoteStatus.Draft,
      });
      if (client.deletedAt !== null) {
        throw new ConflictError(COMMERCIAL_MESSAGES.quote.clientArchived);
      }
      clientId = client.id;
      contratante = contratanteFromClient(client);
    } else {
      lead = await findLeadByUlid(data.leadUlid ?? '', tx, { forUpdate: true });
      assertCan(ctx, quotePolicy, 'update', {
        clientId: null,
        leadId: lead.id,
        ownerUserId: actor.id,
        leadOwnerUserId: lead.ownerUserId,
        status: QuoteStatus.Draft,
      });
      if (lead.status === LeadStatus.Converted) {
        throw await convertedLeadConflict(tx, lead);
      }
      contratante = contratanteFromLead(lead);
    }
    const settings = await readCommercialSettings(tx);
    const [quote] = await tx
      .insert(quotes)
      .values({
        clientId,
        leadId: lead?.id ?? null,
        title: data.title,
        status: QuoteStatus.Draft,
        currentVersion: 1,
        ownerUserId: actor.id,
        createdBy: actor.id,
      })
      .returning();
    if (quote === undefined) {
      throw new Error('O orçamento não foi gravado.');
    }
    const [version] = await tx
      .insert(quoteVersions)
      .values({
        quoteId: quote.id,
        version: 1,
        status: QuoteVersionStatus.Draft,
        title: data.title,
        contratante,
        conditions: settings.defaultConditions,
        validDays: settings.quoteValidityDays,
        contractRequired: true,
        createdBy: actor.id,
      })
      .returning();
    if (version === undefined) {
      throw new Error('A versão do orçamento não foi gravada.');
    }
    await appendCommercialEvent(tx, {
      documentKey: quoteDocumentKey(quote.ulid),
      type: CommercialEventType.QuoteCreated,
      actor: userActor(ctx),
      data: { quote: quote.ulid, version: 1 },
      refs: { quoteId: quote.id },
    });
    await auditWebappChange(tx, {
      model: 'Quote',
      event: 'created',
      subjectId: quote.id,
      clientId,
      after: quote,
      causer: ctx,
    });
    return { quote, version };
  });
}

// ---------------------------------------------------------------------------
// "Salvar rascunho"

export interface SavedQuoteDraft {
  version: QuoteVersionRow;
  totals: ReturnType<typeof computeQuoteTotals>;
  blockers: ReturnType<typeof quoteSendBlockers>;
}

async function writeDraftChildren(
  tx: Transaction,
  versionId: number,
  data: SaveQuoteDraftData,
  lineTotals: readonly number[],
): Promise<void> {
  await tx.delete(quoteItems).where(eq(quoteItems.quoteVersionId, versionId));
  await tx.delete(quoteInstallments).where(eq(quoteInstallments.quoteVersionId, versionId));
  const catalog = await catalogIdsByUlid(
    tx,
    data.items.map((item) => item.catalogItemUlid ?? '').filter((ulid) => ulid !== ''),
  );
  if (data.items.length > 0) {
    await tx.insert(quoteItems).values(
      data.items.map((item, index) => ({
        quoteVersionId: versionId,
        position: index + 1,
        catalogItemId:
          item.catalogItemUlid === null ? null : (catalog.get(item.catalogItemUlid) ?? null),
        groupLabel: item.groupLabel,
        name: item.name,
        description: item.description,
        unit: item.unit,
        unitLabel: item.unitLabel,
        quantityMilli: item.quantity,
        unitPriceCents: item.unitPrice,
        lineTotalCents: lineTotals[index] as number,
        billing: item.billing,
        months: item.billing === 'monthly' ? item.months : null,
        includedRevisionRounds: item.includedRevisionRounds,
        deliveryBusinessDays: item.deliveryBusinessDays,
        license: item.license,
        // G5-D6: cópia das fotos incluídas e do preço da extra (só no "Pacote de fotos").
        photosIncluded: item.photosIncluded,
        extraPhotoCents: item.extraPhotoCents,
      })),
    );
  }
  if (data.installments.length > 0) {
    await tx.insert(quoteInstallments).values(
      data.installments.map((installment, index) => ({
        quoteVersionId: versionId,
        seq: index + 1,
        label: installment.label,
        kind: installment.kind,
        amountCents: installment.amount,
        dueKind: installment.dueKind,
        dueDays: installment.dueDays,
        dueDate: installment.dueDate,
        milestoneLabel: installment.milestoneLabel,
        methodHint: installment.methodHint,
      })),
    );
  }
}

export async function saveQuoteDraft(
  ctx: RequestContext,
  input: unknown,
): Promise<SavedQuoteDraft> {
  const data = parseInput(saveQuoteDraftSchema, input);
  const found = await loadForAction(ctx, data.quoteUlid, data.versionUlid);
  return withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.quote.id);
    const version = await lockQuoteVersion(tx, found.version.id);
    if (quote.status === QuoteStatus.Accepted) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.alreadyAccepted);
    }
    assertCan(ctx, quotePolicy, 'update', quoteRecordOf(quote));
    assertDraftVersion(version, quote, data.lockVersion);
    const party = await loadQuoteParty(tx, quote);
    if (party.client?.archived === true) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.clientArchived);
    }
    const discount =
      data.discount.kind === 'percent'
        ? { kind: data.discount.kind, bps: data.discount.percent, cents: 0 }
        : data.discount.kind === 'amount'
          ? { kind: data.discount.kind, bps: 0, cents: data.discount.amount }
          : { kind: data.discount.kind, bps: 0, cents: 0 };
    const totals = computeQuoteTotals({
      items: data.items.map((item) => ({
        quantityMilli: item.quantity,
        unitPriceCents: item.unitPrice,
        billing: item.billing,
        groupLabel: item.groupLabel,
      })),
      discount,
    });
    await writeDraftChildren(tx, version.id, data, totals.lineTotals);
    const hasMonthly = data.items.some((item) => item.billing === 'monthly');
    const [saved] = await tx
      .update(quoteVersions)
      .set({
        title: data.title,
        subtitle: data.subtitle,
        contratante: data.contratante,
        conditions: data.conditions,
        discountKind: discount.kind,
        discountBps: discount.bps,
        discountCents: discount.cents,
        subtotalCents: totals.subtotalCents,
        discountTotalCents: totals.discountTotalCents,
        totalOnceCents: totals.totalOnceCents,
        totalMonthlyCents: totals.totalMonthlyCents,
        monthlyDueDay: hasMonthly ? data.monthlyDueDay : null,
        estimatedTaxesBps: data.estimatedTaxesBps,
        validDays: data.validDays,
        contractRequired: data.contractRequired,
      })
      .where(eq(quoteVersions.id, version.id))
      .returning();
    if (saved === undefined) {
      throw new Error('O rascunho não foi gravado.');
    }
    if (quote.status === QuoteStatus.Draft && quote.title !== data.title) {
      const [after] = await tx
        .update(quotes)
        .set({ title: data.title })
        .where(eq(quotes.id, quote.id))
        .returning();
      await auditWebappChange(tx, {
        model: 'Quote',
        event: 'updated',
        subjectId: quote.id,
        clientId: quote.clientId,
        before: quote,
        after: after ?? null,
        causer: ctx,
      });
    }
    const settings = await readCommercialSettings(tx);
    const children = await loadVersionChildren(tx, version.id);
    const blockers = quoteSendBlockers(
      blockerInputOf({
        version: saved,
        ...children,
        contratada: await contratadaFromSettings(tx, settings),
      }),
    );
    return { version: saved, totals, blockers };
  });
}

// ---------------------------------------------------------------------------
// "Criar nova versão"

export interface RevisedQuote {
  version: QuoteVersionRow;
  /** Já havia um rascunho: devolvido sem criar outro. */
  existing: boolean;
  message: string;
}

export async function reviseQuote(ctx: RequestContext, input: unknown): Promise<RevisedQuote> {
  const actor = requireContextUser(ctx);
  const data = parseInput(reviseQuoteSchema, input);
  const found = await findQuoteByUlid(data.quoteUlid);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(found));
  return withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.id);
    if (quote.status === QuoteStatus.Accepted) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.alreadyAccepted);
    }
    assertCan(ctx, quotePolicy, 'revise', quoteRecordOf(quote));
    const [existing] = await tx
      .select()
      .from(quoteVersions)
      .where(
        and(
          eq(quoteVersions.quoteId, quote.id),
          eq(quoteVersions.status, QuoteVersionStatus.Draft),
        ),
      )
      .limit(1);
    if (existing !== undefined) {
      return {
        version: existing,
        existing: true,
        message: COMMERCIAL_MESSAGES.quote.reviseNotice(existing.version, existing.version - 1),
      };
    }
    const party = await loadQuoteParty(tx, quote);
    if (party.client?.archived === true) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.clientArchived);
    }
    const [source] = await tx
      .select()
      .from(quoteVersions)
      .where(
        and(
          eq(quoteVersions.quoteId, quote.id),
          ne(quoteVersions.status, QuoteVersionStatus.Discarded),
        ),
      )
      .orderBy(desc(quoteVersions.version))
      .limit(1);
    if (source === undefined) {
      throw new NotFoundError(QUOTE_FLOW_MESSAGES.versionNotFound);
    }
    const [{ max } = { max: 0 }] = await tx
      .select({ max: sql<number>`coalesce(max(${quoteVersions.version}), 0)`.mapWith(Number) })
      .from(quoteVersions)
      .where(eq(quoteVersions.quoteId, quote.id));
    const nextVersion = max + 1;
    const [version] = await tx
      .insert(quoteVersions)
      .values({
        quoteId: quote.id,
        version: nextVersion,
        status: QuoteVersionStatus.Draft,
        title: source.title,
        subtitle: source.subtitle,
        contratante: source.contratante,
        conditions: source.conditions,
        discountKind: source.discountKind,
        discountBps: source.discountBps,
        discountCents: source.discountCents,
        subtotalCents: source.subtotalCents,
        discountTotalCents: source.discountTotalCents,
        totalOnceCents: source.totalOnceCents,
        totalMonthlyCents: source.totalMonthlyCents,
        monthlyDueDay: source.monthlyDueDay,
        estimatedTaxesBps: source.estimatedTaxesBps,
        validDays: source.validDays,
        contractRequired: source.contractRequired,
        createdBy: actor.id,
      })
      .returning();
    if (version === undefined) {
      throw new Error('A versão nova não foi gravada.');
    }
    const children = await loadVersionChildren(tx, source.id);
    if (children.items.length > 0) {
      await tx.insert(quoteItems).values(
        children.items.map(
          ({ id: _id, ulid: _ulid, createdAt: _c, quoteVersionId: _v, ...item }) => ({
            ...item,
            quoteVersionId: version.id,
          }),
        ),
      );
    }
    if (children.installments.length > 0) {
      await tx.insert(quoteInstallments).values(
        children.installments.map(
          ({ id: _id, ulid: _ulid, createdAt: _c, quoteVersionId: _v, ...installment }) => ({
            ...installment,
            quoteVersionId: version.id,
          }),
        ),
      );
    }
    await tx.update(quotes).set({ currentVersion: nextVersion }).where(eq(quotes.id, quote.id));
    return {
      version,
      existing: false,
      message: COMMERCIAL_MESSAGES.quote.reviseNotice(nextVersion, source.version),
    };
  });
}

// ---------------------------------------------------------------------------
// Descartar o rascunho (o nunca enviado apaga o orçamento)

export interface DiscardedQuoteDraft {
  deleted: boolean;
  message: string;
}

export async function discardQuoteDraft(
  ctx: RequestContext,
  input: unknown,
): Promise<DiscardedQuoteDraft> {
  const data = parseInput(discardQuoteDraftSchema, input);
  const found = await findQuoteVersionByUlid(data.versionUlid);
  const owner = await findQuoteById(found.quoteId);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(owner));
  return withTransaction(async (tx) => {
    const quote = await lockQuote(tx, owner.id);
    const version = await lockQuoteVersion(tx, found.id);
    assertDraftVersion(version, quote, data.lockVersion);
    const neverSent =
      quote.status === QuoteStatus.Draft && quote.numberSeq === null && version.version === 1;
    if (neverSent) {
      assertCan(ctx, quotePolicy, 'delete', quoteRecordOf(quote));
      await tx.delete(quotes).where(eq(quotes.id, quote.id));
      await auditWebappChange(tx, {
        model: 'Quote',
        event: 'deleted',
        subjectId: quote.id,
        clientId: quote.clientId,
        before: quote,
        causer: ctx,
      });
      return { deleted: true, message: QUOTE_FLOW_MESSAGES.draftDeleted };
    }
    assertCan(ctx, quotePolicy, 'update', quoteRecordOf(quote));
    await tx
      .update(quoteVersions)
      .set({ status: QuoteVersionStatus.Discarded })
      .where(eq(quoteVersions.id, version.id));
    const [{ live } = { live: 1 }] = await tx
      .select({ live: sql<number>`coalesce(max(${quoteVersions.version}), 1)`.mapWith(Number) })
      .from(quoteVersions)
      .where(
        and(
          eq(quoteVersions.quoteId, quote.id),
          ne(quoteVersions.status, QuoteVersionStatus.Discarded),
        ),
      );
    await tx.update(quotes).set({ currentVersion: live }).where(eq(quotes.id, quote.id));
    return { deleted: false, message: QUOTE_FLOW_MESSAGES.draftDiscarded(version.version) };
  });
}

// ---------------------------------------------------------------------------
// "Cancelar orçamento"

export interface CanceledQuote {
  quote: QuoteRow;
  message: string;
  /** Destinatários avisados por e-mail (com "Avisar quem recebeu"). */
  notified: number;
}

export async function cancelQuote(ctx: RequestContext, input: unknown): Promise<CanceledQuote> {
  const data = parseInput(cancelQuoteSchema, input);
  const found = await findQuoteByUlid(data.quoteUlid);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(found));
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.id);
    if (quote.status !== data.expectedStatus) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.conflict);
    }
    assertCan(ctx, quotePolicy, 'cancel', quoteRecordOf(quote));
    const now = new Date();
    // Contratos do orçamento (a ordem global trava o orçamento antes do contrato).
    const linked = await tx
      .select({ id: contracts.id, status: contracts.status })
      .from(contracts)
      .where(eq(contracts.quoteId, quote.id))
      .for('no key update');
    if (linked.some((contract) => contract.status === ContractStatus.Signed)) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.contractSigned);
    }
    const open = linked
      .filter((contract) => contract.status !== ContractStatus.Canceled)
      .map((contract) => contract.id);
    if (open.length > 0) {
      await tx
        .update(contracts)
        .set({ status: ContractStatus.Canceled, canceledAt: now, cancelReason: data.reason })
        .where(inArray(contracts.id, open));
      await tx
        .update(commercialLinks)
        .set({ revokedAt: now, revokedReason: CommercialLinkRevokedReason.Canceled })
        .where(
          and(
            isNull(commercialLinks.revokedAt),
            inArray(
              commercialLinks.contractSignerId,
              tx
                .select({ id: contractSigners.id })
                .from(contractSigners)
                .innerJoin(
                  contractVersions,
                  eq(contractVersions.id, contractSigners.contractVersionId),
                )
                .where(inArray(contractVersions.contractId, open)),
            ),
          ),
        );
    }
    const recipients = data.notifyRecipients
      ? await tx
          .selectDistinctOn([sql`lower(${commercialLinks.recipientEmail})`], {
            email: commercialLinks.recipientEmail,
            name: commercialLinks.recipientName,
          })
          .from(commercialLinks)
          .where(
            and(
              eq(commercialLinks.quoteId, quote.id),
              isNull(commercialLinks.revokedAt),
              sql`${commercialLinks.expiresAt} > ${now}`,
            ),
          )
      : [];
    const revoked = await revokeCommercialLinks(
      tx,
      { quoteId: quote.id },
      CommercialLinkRevokedReason.Canceled,
      now,
    );
    await tx
      .update(quoteVersions)
      .set({ status: QuoteVersionStatus.Discarded })
      .where(
        and(
          eq(quoteVersions.quoteId, quote.id),
          eq(quoteVersions.status, QuoteVersionStatus.Draft),
        ),
      );
    QuoteStatus.assertCanTransitionTo(quote.status, QuoteStatus.Canceled);
    const [after] = await tx
      .update(quotes)
      .set({ status: QuoteStatus.Canceled, canceledAt: now, cancelReason: data.reason })
      .where(eq(quotes.id, quote.id))
      .returning();
    if (after === undefined) {
      throw new Error('O orçamento não foi cancelado.');
    }
    await appendCommercialEvent(tx, {
      documentKey: quoteDocumentKey(quote.ulid),
      type: CommercialEventType.QuoteCanceled,
      actor: userActor(ctx),
      data: {
        quote: quote.ulid,
        from: quote.status,
        linksRevoked: revoked,
        contracts: open.length,
      },
      refs: { quoteId: quote.id },
    });
    await auditWebappChange(tx, {
      model: 'Quote',
      event: 'updated',
      subjectId: quote.id,
      clientId: quote.clientId,
      before: quote,
      after,
      causer: ctx,
    });
    const party = await loadQuoteParty(tx, quote);
    const number = documentNumberOf('quote', quote);
    const [live] = await tx
      .select({ title: quoteVersions.title })
      .from(quoteVersions)
      .where(eq(quoteVersions.quoteId, quote.id))
      .orderBy(desc(quoteVersions.version))
      .limit(1);
    if (number !== null) {
      for (const recipient of recipients) {
        if (recipient.email === null) {
          continue;
        }
        outbox.add(
          'quote-canceled',
          recipient.email,
          {
            clientName: party.client?.name ?? null,
            quoteUlid: quote.ulid,
            number,
            recipientName: recipient.name,
            title: live?.title ?? quote.title,
            reason: data.reason,
          },
          { clientUlid: party.client?.ulid ?? null },
        );
      }
    }
    return {
      quote: after,
      message:
        number === null ? QUOTE_FLOW_MESSAGES.canceledDraft : QUOTE_FLOW_MESSAGES.canceled(number),
      notified: number === null ? 0 : recipients.filter((r) => r.email !== null).length,
    };
  });
  await flushQuoteOutbox(outbox, result.quote.ulid, 'cancelamento');
  return result;
}
