import 'server-only';
import { and, asc, desc, eq, gt, inArray, isNotNull, or } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import {
  contracts,
  contractVersions,
  quoteAcceptances,
  quoteInstallments,
  quoteItems,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import {
  type BillingReleasedReason,
  ContractStatus,
  ContractVersionStatus,
  type InstallmentDueKind,
  type InstallmentKind,
  type PaymentMethodHint,
} from '@/shared/enums';
import { agencyToday } from '@/shared/rules/agency-time';
import {
  type CommercialEntitlements,
  entitlementsFromTerms,
} from '@/shared/rules/commercial/contract-flow';
import type { ContractTerms } from '@/shared/rules/commercial/contract-terms';
import { resolveInstallmentDueDate } from '@/shared/rules/commercial/payment-plan';

/**
 * Contrato de dados com as Fases 2, 4 e 5 (ESPEC-FASES-2-4, G.5.6; passo C7b): **só leitura**.
 *
 * - Liberação da cobrança = `quotes.billing_released_at` não nulo, gravada na mesma transação do
 *   fato: o aceite sem contrato (`accepted_without_contract`) ou a última assinatura do contrato
 *   (`contract_signed`).
 * - Parcelas = `quote_installments` da versão aceita (imutáveis desde o envio), com o vencimento
 *   de `resolveInstallmentDueDate` (pura; com contrato, nunca antes da data da assinatura).
 * - Mensalidade = `total_monthly_cents` + `monthly_due_day` + os itens `monthly` (com `months`),
 *   a partir de `terms.deadlines.startDate` do contrato assinado ou do mês seguinte ao aceite.
 * - `activeCommercialTermsOfClient` → os termos do último contrato assinado do cliente e o escopo
 *   contado (`entitlementsFromTerms`), para a Nova galeria (Fase 2) e a Fase 5.
 *
 * A Fase 4 grava os títulos pelo gancho `onQuoteBillingReleased` (F4-8) e usa estas leituras como
 * rede de segurança da rotina diária; a idempotência é dela (`quote_installment_id`, `quote_id`).
 */

export interface ReleasedQuote {
  quoteId: number;
  quoteUlid: string;
  clientId: number | null;
  acceptedVersion: number;
  acceptedAt: Date;
  billingReleasedAt: Date;
  billingReleasedReason: BillingReleasedReason;
  /** Quando a liberação veio da assinatura: o instante em que o contrato fechou. */
  contractSignedAt: Date | null;
}

/**
 * Os orçamentos com a cobrança liberada, em ordem de liberação (o cursor `after` continua de onde
 * parou: liberados depois daquele instante, ou no mesmo instante com id maior).
 */
export async function listReleasedQuotes(
  db: DbOrTx,
  options: { after?: { releasedAt: Date; quoteId: number } | null; limit?: number } = {},
): Promise<ReleasedQuote[]> {
  const after = options.after ?? null;
  const rows = await db
    .select({
      quoteId: quotes.id,
      quoteUlid: quotes.ulid,
      clientId: quotes.clientId,
      acceptedVersion: quotes.acceptedVersion,
      acceptedAt: quotes.acceptedAt,
      billingReleasedAt: quotes.billingReleasedAt,
      billingReleasedReason: quotes.billingReleasedReason,
    })
    .from(quotes)
    .where(
      and(
        isNotNull(quotes.billingReleasedAt),
        isNotNull(quotes.acceptedVersion),
        after === null
          ? undefined
          : or(
              gt(quotes.billingReleasedAt, after.releasedAt),
              and(eq(quotes.billingReleasedAt, after.releasedAt), gt(quotes.id, after.quoteId)),
            ),
      ),
    )
    .orderBy(asc(quotes.billingReleasedAt), asc(quotes.id))
    .limit(Math.min(Math.max(options.limit ?? 200, 1), 1000));
  const released: ReleasedQuote[] = [];
  for (const row of rows) {
    if (
      row.billingReleasedAt === null ||
      row.billingReleasedReason === null ||
      row.acceptedVersion === null ||
      row.acceptedAt === null
    ) {
      continue;
    }
    released.push({
      quoteId: row.quoteId,
      quoteUlid: row.quoteUlid,
      clientId: row.clientId,
      acceptedVersion: row.acceptedVersion,
      acceptedAt: row.acceptedAt,
      billingReleasedAt: row.billingReleasedAt,
      billingReleasedReason: row.billingReleasedReason,
      contractSignedAt:
        row.billingReleasedReason === 'contract_signed' ? await signedAtOf(db, row.quoteId) : null,
    });
  }
  return released;
}

/** O contrato assinado do orçamento (o único que fecha; os cancelados não contam). */
async function signedContractOf(db: DbOrTx, quoteId: number) {
  const [row] = await db
    .select({ contract: contracts, version: contractVersions })
    .from(contracts)
    .innerJoin(
      contractVersions,
      and(
        eq(contractVersions.contractId, contracts.id),
        eq(contractVersions.status, ContractVersionStatus.Signed),
      ),
    )
    .where(and(eq(contracts.quoteId, quoteId), eq(contracts.status, ContractStatus.Signed)))
    .orderBy(desc(contracts.signedAt))
    .limit(1);
  return row ?? null;
}

async function signedAtOf(db: DbOrTx, quoteId: number): Promise<Date | null> {
  return (await signedContractOf(db, quoteId))?.contract.signedAt ?? null;
}

/** A versão aceita do orçamento liberado (ou `null` se não está liberado). */
async function acceptedVersionOf(db: DbOrTx, quoteId: number) {
  const [row] = await db
    .select({ quote: quotes, version: quoteVersions, acceptance: quoteAcceptances })
    .from(quotes)
    .innerJoin(quoteAcceptances, eq(quoteAcceptances.quoteId, quotes.id))
    .innerJoin(quoteVersions, eq(quoteVersions.id, quoteAcceptances.quoteVersionId))
    .where(and(eq(quotes.id, quoteId), isNotNull(quotes.billingReleasedAt)))
    .limit(1);
  return row ?? null;
}

export interface ReleasedInstallment {
  installmentId: number;
  installmentUlid: string;
  seq: number;
  label: string;
  kind: InstallmentKind;
  amountCents: number;
  dueKind: InstallmentDueKind;
  /** `AAAA-MM-DD` no calendário da agência, ou `null` (vence na entrega, a agência informa). */
  dueDate: string | null;
  milestoneLabel: string | null;
  methodHint: PaymentMethodHint;
}

/** As parcelas do orçamento liberado, com o vencimento resolvido (vazio se não liberado). */
export async function installmentsOfReleasedQuote(
  db: DbOrTx,
  quoteId: number,
): Promise<ReleasedInstallment[]> {
  const accepted = await acceptedVersionOf(db, quoteId);
  if (accepted === null) {
    return [];
  }
  const signedAt =
    accepted.quote.billingReleasedReason === 'contract_signed'
      ? await signedAtOf(db, quoteId)
      : null;
  const rows = await db
    .select()
    .from(quoteInstallments)
    .where(eq(quoteInstallments.quoteVersionId, accepted.version.id))
    .orderBy(asc(quoteInstallments.seq));
  return rows.map((row) => ({
    installmentId: row.id,
    installmentUlid: row.ulid,
    seq: row.seq,
    label: row.label,
    kind: row.kind,
    amountCents: row.amountCents,
    dueKind: row.dueKind,
    dueDate: resolveInstallmentDueDate(row, {
      acceptedAt: accepted.acceptance.acceptedAt,
      signedAt,
    }),
    milestoneLabel: row.milestoneLabel,
    methodHint: row.methodHint,
  }));
}

export interface ReleasedMonthlyFee {
  totalMonthlyCents: number;
  /** Dia do vencimento (1 a 28). */
  monthlyDueDay: number | null;
  /** Primeiro mês cobrado (`AAAA-MM`). */
  startMonth: string;
  items: Array<{ name: string; lineTotalCents: number; months: number | null }>;
}

/** O mês seguinte a uma data `AAAA-MM-DD` (`AAAA-MM`). */
export function monthAfter(date: string): string {
  const [year, month] = date.split('-').map(Number) as [number, number];
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return `${String(next.y).padStart(4, '0')}-${String(next.m).padStart(2, '0')}`;
}

/** A mensalidade do orçamento liberado (ou `null`: sem itens mensais ou não liberado). */
export async function monthlyFeeOfReleasedQuote(
  db: DbOrTx,
  quoteId: number,
): Promise<ReleasedMonthlyFee | null> {
  const accepted = await acceptedVersionOf(db, quoteId);
  if (accepted === null || accepted.version.totalMonthlyCents <= 0) {
    return null;
  }
  const items = await db
    .select({
      name: quoteItems.name,
      lineTotalCents: quoteItems.lineTotalCents,
      months: quoteItems.months,
    })
    .from(quoteItems)
    .where(
      and(eq(quoteItems.quoteVersionId, accepted.version.id), eq(quoteItems.billing, 'monthly')),
    )
    .orderBy(asc(quoteItems.id));
  const signed =
    accepted.quote.billingReleasedReason === 'contract_signed'
      ? await signedContractOf(db, quoteId)
      : null;
  const startDate = signed?.version.terms.deadlines.startDate ?? null;
  return {
    totalMonthlyCents: accepted.version.totalMonthlyCents,
    monthlyDueDay: accepted.version.monthlyDueDay,
    startMonth:
      startDate !== null
        ? startDate.slice(0, 7)
        : monthAfter(agencyToday(accepted.acceptance.acceptedAt)),
    items,
  };
}

export interface ActiveCommercialTerms {
  contractUlid: string;
  version: number;
  signedAt: Date | null;
  terms: ContractTerms;
  entitlements: CommercialEntitlements;
}

/**
 * Os termos que valem para o cliente: o último contrato **assinado** dele (os cancelados e os que
 * esperam assinatura não contam) e o escopo contado. `null` sem contrato assinado.
 */
export async function activeCommercialTermsOfClient(
  db: DbOrTx,
  clientId: number,
): Promise<ActiveCommercialTerms | null> {
  const [row] = await db
    .select({ contract: contracts, version: contractVersions })
    .from(contracts)
    .innerJoin(
      contractVersions,
      and(
        eq(contractVersions.contractId, contracts.id),
        eq(contractVersions.status, ContractVersionStatus.Signed),
      ),
    )
    .where(and(eq(contracts.clientId, clientId), eq(contracts.status, ContractStatus.Signed)))
    .orderBy(desc(contracts.signedAt), desc(contracts.id))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  return {
    contractUlid: row.contract.ulid,
    version: row.version.version,
    signedAt: row.contract.signedAt,
    terms: row.version.terms,
    entitlements: entitlementsFromTerms(row.version.terms),
  };
}

/**
 * `activeCommercialTermsOfClient` de vários clientes numa consulta (F4-8/C12: a "Nova galeria"
 * oferece o combinado de cada cliente do seletor). Mesma escolha: por cliente, o contrato assinado
 * mais recente (`signed_at` e depois id, decrescentes). Clientes sem contrato assinado ficam fora.
 * Os ids vêm de quem chamou, já com o escopo de tenant aplicado.
 */
export async function activeCommercialTermsOfClients(
  db: DbOrTx,
  clientIds: readonly number[],
): Promise<Map<number, ActiveCommercialTerms>> {
  const result = new Map<number, ActiveCommercialTerms>();
  if (clientIds.length === 0) {
    return result;
  }
  const rows = await db
    .select({ contract: contracts, version: contractVersions })
    .from(contracts)
    .innerJoin(
      contractVersions,
      and(
        eq(contractVersions.contractId, contracts.id),
        eq(contractVersions.status, ContractVersionStatus.Signed),
      ),
    )
    .where(
      and(
        inArray(contracts.clientId, [...new Set(clientIds)]),
        eq(contracts.status, ContractStatus.Signed),
      ),
    )
    .orderBy(asc(contracts.clientId), desc(contracts.signedAt), desc(contracts.id));
  for (const row of rows) {
    const clientId = row.contract.clientId;
    if (clientId === null || result.has(clientId)) {
      continue;
    }
    result.set(clientId, {
      contractUlid: row.contract.ulid,
      version: row.version.version,
      signedAt: row.contract.signedAt,
      terms: row.version.terms,
      entitlements: entitlementsFromTerms(row.version.terms),
    });
  }
  return result;
}
