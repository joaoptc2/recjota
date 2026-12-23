import 'server-only';
import { asc, eq } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { clients, commercialLeads, quoteInstallments, quoteItems, users } from '@/server/db/schema';
import { GoneError } from '@/server/lib/errors';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import type { ContratadaSnapshot } from '@/shared/rules/commercial/party';
import type { QuoteBlockerInput } from '@/shared/rules/commercial/quote-blockers';
import { QUOTE_TEMPLATE_VERSION, type QuoteDocumentSnapshot } from './documents/quote-html';
import type { QuoteRow, QuoteVersionRow } from './records';
import type { CommercialSettingsRow } from './settings';

/**
 * Leituras de apoio do orçamento (ESPEC-FASES-2-4, G.5.3; passo C5): a parte (cliente ou contato)
 * com o que o caso de uso precisa (arquivado, ULID, nome), os itens e as parcelas de uma versão, a
 * contratada copiada das Configurações → Comercial no congelamento e o retrato (`snapshot`) que
 * vira o documento. Nada aqui autoriza: quem chama já passou pela policy.
 */

export type QuoteItemRow = typeof quoteItems.$inferSelect;
export type QuoteInstallmentRow = typeof quoteInstallments.$inferSelect;

export interface QuoteParty {
  client: { id: number; ulid: string; name: string; timezone: string; archived: boolean } | null;
  lead: { id: number; ulid: string; name: string; ownerUserId: number | null } | null;
}

/** O cliente ou o contato do orçamento (sem escopo de tenant). */
export async function loadQuoteParty(
  db: DbOrTx,
  quote: Pick<QuoteRow, 'clientId' | 'leadId'>,
): Promise<QuoteParty> {
  let client: QuoteParty['client'] = null;
  if (quote.clientId !== null) {
    const [row] = await db
      .select({
        id: clients.id,
        ulid: clients.ulid,
        name: clients.name,
        timezone: clients.timezone,
        deletedAt: clients.deletedAt,
      })
      .from(clients)
      .where(eq(clients.id, quote.clientId))
      .limit(1);
    if (row !== undefined) {
      client = {
        id: row.id,
        ulid: row.ulid,
        name: row.name,
        timezone: row.timezone,
        archived: row.deletedAt !== null,
      };
    }
  }
  let lead: QuoteParty['lead'] = null;
  if (quote.leadId !== null) {
    const [row] = await db
      .select({
        id: commercialLeads.id,
        ulid: commercialLeads.ulid,
        contactName: commercialLeads.contactName,
        organizationName: commercialLeads.organizationName,
        ownerUserId: commercialLeads.ownerUserId,
      })
      .from(commercialLeads)
      .where(eq(commercialLeads.id, quote.leadId))
      .limit(1);
    if (row !== undefined) {
      lead = {
        id: row.id,
        ulid: row.ulid,
        name: row.organizationName?.trim() || row.contactName,
        ownerUserId: row.ownerUserId,
      };
    }
  }
  return { client, lead };
}

/** Cliente arquivado não recebe orçamento novo nem mudança (409, G.9). */
export function assertClientNotArchived(party: QuoteParty, message: string): void {
  if (party.client?.archived === true) {
    throw new GoneError(message);
  }
}

/** Nome que aparece nas listas e nos avisos: o cliente, ou o contato. */
export function partyName(party: QuoteParty): string {
  return party.client?.name ?? party.lead?.name ?? 'contato';
}

/** O marcador da limpeza LGPD da fila (só quando o orçamento é de um cliente). */
export function clientUlidOf(party: QuoteParty): string | null {
  return party.client?.ulid ?? null;
}

/** Itens e parcelas da versão, na ordem. */
export async function loadVersionChildren(
  db: DbOrTx,
  versionId: number,
): Promise<{ items: QuoteItemRow[]; installments: QuoteInstallmentRow[] }> {
  const items = await db
    .select()
    .from(quoteItems)
    .where(eq(quoteItems.quoteVersionId, versionId))
    .orderBy(asc(quoteItems.position));
  const installments = await db
    .select()
    .from(quoteInstallments)
    .where(eq(quoteInstallments.quoteVersionId, versionId))
    .orderBy(asc(quoteInstallments.seq));
  return { items, installments };
}

/** A contratada como sai no documento (cópia das configurações no congelamento). */
export async function contratadaFromSettings(
  db: DbOrTx,
  settings: CommercialSettingsRow,
): Promise<ContratadaSnapshot> {
  let signerName: string | null = null;
  if (settings.signerUserId !== null) {
    const [signer] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, settings.signerUserId))
      .limit(1);
    signerName = signer?.name ?? null;
  }
  return {
    legalName: settings.contractorLegalName,
    tradeName: settings.contractorTradeName,
    document: settings.contractorDocument,
    address: settings.contractorAddress,
    cityUf: settings.contractorCityUf,
    email: settings.contractorEmail,
    phone: settings.contractorPhone,
    website: settings.contractorWebsite,
    signerName,
    signerTitle: settings.signerTitle,
  };
}

/** Entrada dos bloqueios do envio a partir das linhas gravadas. */
export function blockerInputOf(input: {
  version: QuoteVersionRow;
  items: readonly QuoteItemRow[];
  installments: readonly QuoteInstallmentRow[];
  contratada: Pick<ContratadaSnapshot, 'legalName' | 'document'> | null;
  recipients?: readonly { email: string | null }[];
}): QuoteBlockerInput {
  const { version } = input;
  return {
    contratante: version.contratante,
    items: input.items.map((item) => ({
      name: item.name,
      description: item.description,
      billing: item.billing,
      includedRevisionRounds: item.includedRevisionRounds,
      deliveryBusinessDays: item.deliveryBusinessDays,
    })),
    conditions: version.conditions,
    installments: input.installments.map((installment) => ({
      amountCents: installment.amountCents,
    })),
    totalOnceCents: version.totalOnceCents,
    monthlyDueDay: version.monthlyDueDay,
    validDays: version.validDays,
    contratada: input.contratada,
    ...(input.recipients === undefined ? {} : { recipients: input.recipients }),
  };
}

/** O retrato congelado da versão (o `snapshot jsonb`), que `buildQuoteDocument` transforma em HTML. */
export function quoteSnapshotOf(input: {
  number: string;
  version: QuoteVersionRow;
  items: readonly QuoteItemRow[];
  installments: readonly QuoteInstallmentRow[];
  contratada: ContratadaSnapshot;
  issuedOn: string;
  validUntil: string;
}): QuoteDocumentSnapshot {
  const { version } = input;
  return {
    templateVersion: QUOTE_TEMPLATE_VERSION,
    number: input.number,
    version: version.version,
    issuedOn: input.issuedOn,
    validUntil: input.validUntil,
    validDays: version.validDays,
    title: version.title,
    subtitle: version.subtitle,
    contratante: version.contratante,
    contratada: input.contratada,
    items: input.items.map((item) => ({
      groupLabel: item.groupLabel,
      name: item.name,
      description: item.description,
      unit: item.unit,
      unitLabel: item.unitLabel,
      quantityMilli: item.quantityMilli,
      unitPriceCents: item.unitPriceCents,
      lineTotalCents: item.lineTotalCents,
      billing: item.billing,
      months: item.months,
    })),
    discount: {
      kind: version.discountKind,
      bps: version.discountBps,
      cents: version.discountCents,
    },
    totals: {
      subtotalCents: version.subtotalCents,
      discountTotalCents: version.discountTotalCents,
      totalOnceCents: version.totalOnceCents,
      totalMonthlyCents: version.totalMonthlyCents,
    },
    monthlyDueDay: version.monthlyDueDay,
    estimatedTaxesBps: version.estimatedTaxesBps,
    installments: input.installments.map((installment) => ({
      label: installment.label,
      amountCents: installment.amountCents,
      dueKind: installment.dueKind,
      dueDays: installment.dueDays,
      dueDate: installment.dueDate,
      milestoneLabel: installment.milestoneLabel,
      methodHint: installment.methodHint,
    })),
    conditions: version.conditions,
  };
}

/** Texto padrão do 410 de cliente arquivado no link (G.9). */
export const CLIENT_ARCHIVED_PUBLIC = COMMERCIAL_MESSAGES.publicQuote.clientArchived;
