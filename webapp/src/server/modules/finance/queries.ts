import 'server-only';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  type SQL,
  sql,
} from 'drizzle-orm';
import { clampPage, totalPagesFor } from '@/components/ui/pagination-logic';
import type { RequestContext } from '@/server/authz/context';
import { WebappPermission } from '@/server/authz/permissions';
import {
  clientPolicy,
  financeAccountPolicy,
  financeCategoryPolicy,
  financeEntryPolicy,
  financeInvoicePolicy,
  galleryPolicy,
} from '@/server/authz/policies';
import { agencyManagesFinanceEntry } from '@/server/authz/policies/finance-entry';
import {
  allows,
  assertCan,
  can,
  FORBIDDEN_MESSAGE,
  isAgency,
  isClient,
} from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  clients,
  financeAccounts,
  financeCategories,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
  financeEvents,
  financeFiles,
  financeInvoices,
  financePayments,
  financeRecurrenceAmounts,
  financeRecurrences,
  galleries,
  gallerySubmissions,
  quoteAcceptances,
  quoteInstallments,
  quotes,
  users,
} from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { quoteNumberLabel } from '@/shared/commercial-view';
import {
  FinanceAccountKind,
  FinanceAdjustmentIndex,
  FinanceCategoryKind,
  FinanceCollectionKind,
  FinanceDirection,
  FinanceEntryStatus,
  FinanceEventType,
  FinanceFileKind,
  FinanceInvoiceStatus,
  FinancePaymentMethod,
  FinanceRecurrenceStatus,
  InstallmentDueKind,
  QuoteStatus,
} from '@/shared/enums';
import {
  competenceLabel,
  dueDayLabel,
  FINANCE_DISPLAY_STATUS_LABELS,
  FINANCE_ERASED_CLIENT_LABEL,
  FINANCE_PAGE_SIZE,
  FINANCE_PORTAL_PAID_MONTHS,
  FINANCE_ROUTES,
  type FinanceAccountRow,
  type FinanceClientCard,
  type FinanceClientOption,
  type FinanceDueFilter,
  type FinanceEntryDetailView,
  type FinanceInvoiceListRow,
  type FinancePage,
  type FinancePayableRow,
  type FinancePayablesView,
  type FinancePendingInstallmentRow,
  type FinancePortalInvoiceRow,
  type FinancePortalPaymentCard,
  type FinancePortalPaymentDetail,
  type FinancePortalSummary,
  type FinancePortalTab,
  type FinancePortalView,
  type FinanceReceivableRow,
  type FinanceReceivablesView,
  type FinanceRecurrenceDetailView,
  type FinanceRecurrenceRow,
  type FinanceStatusFilter,
  type FinanceSummaryView,
  type FinanceWithoutInvoiceRow,
  financeDueRange,
  financeGalleryOriginLabel,
  installmentLabel,
  overdueText,
  parseFinanceDueFilter,
  parseFinancePortalTab,
  parseFinanceStatusFilter,
  portalDueText,
  shortCalendarDate,
} from '@/shared/finance-view';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { AGENCY_TIMEZONE, agencyToday } from '@/shared/rules/agency-time';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import {
  addMonthsToCompetence,
  amountFor,
  boletoHost,
  dayInMonthOf,
  displayStatus,
  formatCalendarDate,
  maxDate,
  monthOf,
  nextAdjustmentCompetence,
  weekEndOf,
} from '@/shared/rules/finance';
import { humanSize } from '@/shared/rules/media';
import { assertCents } from '@/shared/rules/money';
import { accountBalancesAt } from './cashflow';
import { entryRecordOf, type FinanceEntryRow, findEntryByUlid } from './records';
import { findRecurrenceByUlid, recurrenceRecordOf } from './recurrences';
import { assertSeesEntry } from './shared';

/**
 * Consultas do financeiro (ESPEC-FASES-2-4, H.5 e H.7; passo F4-7): o Resumo, as listas A receber
 * e A pagar, o detalhe do título, as "Parcelas aguardando data", os "Recebimentos sem nota", as
 * notas, os saldos das contas, os fees, a seção do cliente e o portal "Pagamentos".
 *
 * Alcance (H.4):
 * - **A receber** (lista, detalhe, histórico, seção do cliente): `finance.receivables` e
 *   `tenantScope` no `client_id` — owner e admin veem todos (inclusive o anonimizado pela LGPD), o
 *   gestor só os clientes vinculados. Acesso direto por ULID carrega sem escopo e responde 403 pela
 *   policy.
 * - **Resumo, A pagar, contas, fees, notas, sem nota**: da agência inteira, `finance.view` global
 *   (a regra do `viewAny` das contas); o gestor recebe 403.
 * - **Portal**: só o `client_admin` (`finance.portal`), só o a receber marcado "Mostrar ao cliente
 *   no portal" e nunca o cancelado, nunca a observação interna nem o histórico.
 *
 * Somas em centavos com `coalesce(sum(…), 0)` + `assertCents`; "hoje" sempre o de Recife.
 */

const W = WebappPermission;

/** Linhas de cada lista do Resumo ("Vence até domingo" e "Vencidos"). */
export const SUMMARY_LIST_LIMIT = 10;
/** Títulos na seção Financeiro do cliente. */
export const CLIENT_CARD_ENTRIES = 5;
/** Recebimentos, registros de cobrança e linhas de histórico no detalhe do título. */
export const DETAIL_HISTORY_LIMIT = 100;
/** Títulos gerados mostrados no detalhe do fee. */
export const RECURRENCE_DETAIL_ENTRIES = 24;
/** Fees por página. */
export const RECURRENCES_PAGE_SIZE = 50;

function assertSeesWholeFinance(ctx: RequestContext): void {
  // "Vê o financeiro inteiro" = `finance.view` global na agência: a regra do `viewAny` das contas.
  assertCan(ctx, financeAccountPolicy, 'viewAny');
}

const balanceSql = sql<number>`(${financeEntries.amountCents} - ${financeEntries.paidCents})`;
const sumCents = (expression: SQL) => sql<number>`coalesce(sum(${expression}), 0)`.mapWith(Number);
const countRows = sql<number>`count(*)`.mapWith(Number);

function todayOf(now: Date | undefined): string {
  return agencyToday(now ?? new Date());
}

function page<Row>(
  rows: Row[],
  pageNumber: number,
  total: number,
  unfilteredTotal: number,
  size = FINANCE_PAGE_SIZE,
): FinancePage<Row> {
  return {
    rows,
    page: pageNumber,
    totalPages: totalPagesFor(total, size),
    total,
    unfilteredTotal,
  };
}

/** O nome do lado de lá: o cliente, o favorecido do a pagar, ou "Cliente excluído". */
function partyName(entry: FinanceEntryRow, clientName: string | null | undefined): string {
  return clientName ?? entry.counterpartyName ?? FINANCE_ERASED_CLIENT_LABEL;
}

function receivableRow(
  ctx: RequestContext,
  entry: FinanceEntryRow,
  client: { ulid: string | null; name: string | null },
  today: string,
): FinanceReceivableRow {
  const status = displayStatus(entry, today);
  const record = entryRecordOf(entry);
  return {
    ulid: entry.ulid,
    code: entry.code,
    clientUlid: client.ulid,
    clientName: partyName(entry, client.name),
    description: entry.description,
    installment: installmentLabel({
      number: entry.installmentNumber,
      count: entry.installmentCount,
    }),
    dueOn: entry.dueOn,
    dueLabel: shortCalendarDate(entry.dueOn),
    overdueLabel: entry.status === FinanceEntryStatus.Open ? overdueText(entry.dueOn, today) : null,
    amountCents: entry.amountCents,
    paidCents: entry.paidCents,
    balanceCents:
      entry.status === FinanceEntryStatus.Open ? entry.amountCents - entry.paidCents : 0,
    displayStatus: status,
    statusLabel: FINANCE_DISPLAY_STATUS_LABELS[status],
    canCollect: can(ctx, financeEntryPolicy, 'collect', record),
    canRegisterPayment: can(ctx, financeEntryPolicy, 'registerPayment', record),
  };
}

/** Recorte do vencimento e da situação (os filtros de vencimento olham só o que está em aberto). */
function listConditions(
  filter: FinanceDueFilter,
  status: FinanceStatusFilter,
  today: string,
): SQL[] {
  const conditions: SQL[] = [];
  if (filter !== 'todos') {
    const range = financeDueRange(filter, today);
    conditions.push(eq(financeEntries.status, FinanceEntryStatus.Open));
    if (range.dueBefore !== null) conditions.push(lt(financeEntries.dueOn, range.dueBefore));
    if (range.dueFrom !== null) conditions.push(gte(financeEntries.dueOn, range.dueFrom));
    if (range.dueTo !== null) conditions.push(lte(financeEntries.dueOn, range.dueTo));
    return conditions;
  }
  if (status === 'abertos') conditions.push(eq(financeEntries.status, FinanceEntryStatus.Open));
  if (status === 'pagos') conditions.push(eq(financeEntries.status, FinanceEntryStatus.Paid));
  if (status === 'cancelados') {
    conditions.push(eq(financeEntries.status, FinanceEntryStatus.Canceled));
  }
  return conditions;
}

function listOrder(filter: FinanceDueFilter, status: FinanceStatusFilter) {
  return filter !== 'todos' || status === 'abertos'
    ? [asc(financeEntries.dueOn), asc(financeEntries.id)]
    : [desc(financeEntries.dueOn), desc(financeEntries.id)];
}

const openBalanceSum = sumCents(
  sql`case when ${financeEntries.status} = 'open' then ${balanceSql} else 0 end`,
);

// ---------------------------------------------------------------------------
// Resumo (H.2.2-A)

async function receivableRowsWhere(
  ctx: RequestContext,
  db: DbOrTx,
  where: SQL | undefined,
  today: string,
  limit: number,
): Promise<FinanceReceivableRow[]> {
  const rows = await db
    .select({ entry: financeEntries, clientUlid: clients.ulid, clientName: clients.name })
    .from(financeEntries)
    .leftJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(where)
    .orderBy(asc(financeEntries.dueOn), asc(financeEntries.id))
    .limit(limit);
  return rows.map((row) =>
    receivableRow(ctx, row.entry, { ulid: row.clientUlid, name: row.clientName }, today),
  );
}

/** A condição dos "Recebimentos sem nota" (a receber pago, sem nota, sem dispensa, com cliente). */
function withoutInvoiceCondition(): SQL {
  return and(
    eq(financeEntries.direction, FinanceDirection.Receivable),
    eq(financeEntries.status, FinanceEntryStatus.Paid),
    isNull(financeEntries.invoiceId),
    isNull(financeEntries.invoiceWaivedReason),
    isNotNull(financeEntries.clientId),
    isNull(financeEntries.anonymizedAt),
  ) as SQL;
}

/**
 * O Resumo do financeiro: a receber até domingo, vencidos (valor e clientes), "Saldo hoje
 * (empresa)" (`null` = "indisponível") e a contagem "Sem nota", com as duas listas.
 */
export async function getFinanceSummary(
  ctx: RequestContext,
  now?: Date,
): Promise<FinanceSummaryView> {
  assertSeesWholeFinance(ctx);
  const db = getDb();
  const today = todayOf(now);
  const weekEnd = weekEndOf(today);
  const openReceivables = and(
    eq(financeEntries.direction, FinanceDirection.Receivable),
    eq(financeEntries.status, FinanceEntryStatus.Open),
    tenantScope(ctx, financeEntries.clientId),
  );
  const weekWhere = and(
    openReceivables,
    gte(financeEntries.dueOn, today),
    lte(financeEntries.dueOn, weekEnd),
  );
  const overdueWhere = and(openReceivables, lt(financeEntries.dueOn, today));
  const [week] = await db
    .select({ cents: sumCents(balanceSql), count: countRows })
    .from(financeEntries)
    .where(weekWhere);
  const [overdue] = await db
    .select({
      cents: sumCents(balanceSql),
      clients: sql<number>`count(distinct ${financeEntries.clientId})`.mapWith(Number),
    })
    .from(financeEntries)
    .where(overdueWhere);
  const [withoutInvoice] = await db
    .select({ count: countRows })
    .from(financeEntries)
    .where(and(withoutInvoiceCondition(), tenantScope(ctx, financeEntries.clientId)));
  const [anyAccount] = await db.select({ count: countRows }).from(financeAccounts);
  const [anyEntry] = await db.select({ count: countRows }).from(financeEntries);
  const { companyBalanceCents } = await accountBalancesAt(db, today);
  return {
    today,
    weekEnd,
    firstRun: (anyAccount?.count ?? 0) === 0 && (anyEntry?.count ?? 0) === 0,
    dueThisWeek: { amountCents: assertCents(week?.cents ?? 0), count: week?.count ?? 0 },
    overdue: {
      amountCents: assertCents(overdue?.cents ?? 0),
      clientCount: overdue?.clients ?? 0,
    },
    companyBalanceCents,
    withoutInvoiceCount: withoutInvoice?.count ?? 0,
    dueThisWeekRows: await receivableRowsWhere(ctx, db, weekWhere, today, SUMMARY_LIST_LIMIT),
    overdueRows: await receivableRowsWhere(ctx, db, overdueWhere, today, SUMMARY_LIST_LIMIT),
  };
}

// ---------------------------------------------------------------------------
// A receber e A pagar (H.7)

export interface FinanceListQuery {
  filtro?: unknown;
  situacao?: unknown;
  cliente?: unknown;
  pagina?: unknown;
}

/**
 * **A receber**: filtros Vencidos / Esta semana / Este mês / Todos, cliente e situação; o gestor
 * só vê os clientes vinculados (`tenantScope`). Cliente do filtro desconhecido ou fora do alcance:
 * lista vazia (nunca outro cliente).
 */
export async function listReceivables(
  ctx: RequestContext,
  query: FinanceListQuery = {},
  now?: Date,
): Promise<FinanceReceivablesView> {
  assertCan(ctx, financeEntryPolicy, 'viewAnyReceivables');
  const db = getDb();
  const today = todayOf(now);
  const filter = parseFinanceDueFilter(query.filtro);
  const status = parseFinanceStatusFilter(query.situacao);
  const clientUlid =
    typeof query.cliente === 'string' && isUlid(query.cliente) ? query.cliente : null;
  const scope = and(
    eq(financeEntries.direction, FinanceDirection.Receivable),
    tenantScope(ctx, financeEntries.clientId),
  ) as SQL;
  const where = and(
    scope,
    ...listConditions(filter, status, today),
    clientUlid === null ? undefined : eq(clients.ulid, clientUlid),
  );
  const [counts] = await db
    .select({ total: countRows, balance: openBalanceSum })
    .from(financeEntries)
    .leftJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(where);
  const [unfiltered] = await db.select({ total: countRows }).from(financeEntries).where(scope);
  const total = counts?.total ?? 0;
  const pageNumber = clampPage(query.pagina, totalPagesFor(total, FINANCE_PAGE_SIZE));
  const rows = await db
    .select({ entry: financeEntries, clientUlid: clients.ulid, clientName: clients.name })
    .from(financeEntries)
    .leftJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(where)
    .orderBy(...listOrder(filter, status))
    .limit(FINANCE_PAGE_SIZE)
    .offset((pageNumber - 1) * FINANCE_PAGE_SIZE);
  const options: FinanceClientOption[] = await db
    .select({ ulid: clients.ulid, name: clients.name })
    .from(clients)
    .where(
      and(
        tenantScope(ctx, clients.id),
        sql`exists (select 1 from ${financeEntries} where ${financeEntries.clientId} = ${clients.id} and ${financeEntries.direction} = 'receivable')`,
      ),
    )
    .orderBy(asc(clients.name), asc(clients.id));
  return {
    ...page(
      rows.map((row) =>
        receivableRow(ctx, row.entry, { ulid: row.clientUlid, name: row.clientName }, today),
      ),
      pageNumber,
      total,
      unfiltered?.total ?? 0,
    ),
    today,
    filter,
    status,
    clientUlid,
    clients: options,
    totals: { balanceCents: assertCents(counts?.balance ?? 0), count: total },
    canCreate: can(ctx, financeEntryPolicy, 'create'),
  };
}

/** **A pagar** (só owner e admin): o que a agência deve, com os mesmos filtros. */
export async function listPayables(
  ctx: RequestContext,
  query: FinanceListQuery = {},
  now?: Date,
): Promise<FinancePayablesView> {
  assertCan(ctx, financeEntryPolicy, 'viewAnyPayables');
  const db = getDb();
  const today = todayOf(now);
  const filter = parseFinanceDueFilter(query.filtro);
  const status = parseFinanceStatusFilter(query.situacao);
  const scope = eq(financeEntries.direction, FinanceDirection.Payable);
  const where = and(scope, ...listConditions(filter, status, today));
  const [counts] = await db
    .select({ total: countRows, balance: openBalanceSum })
    .from(financeEntries)
    .where(where);
  const [unfiltered] = await db.select({ total: countRows }).from(financeEntries).where(scope);
  const total = counts?.total ?? 0;
  const pageNumber = clampPage(query.pagina, totalPagesFor(total, FINANCE_PAGE_SIZE));
  const rows = await db
    .select({
      entry: financeEntries,
      clientName: clients.name,
      categoryName: financeCategories.name,
    })
    .from(financeEntries)
    .innerJoin(financeCategories, eq(financeCategories.id, financeEntries.categoryId))
    .leftJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(where)
    .orderBy(...listOrder(filter, status))
    .limit(FINANCE_PAGE_SIZE)
    .offset((pageNumber - 1) * FINANCE_PAGE_SIZE);
  return {
    ...page(
      rows.map((row): FinancePayableRow => {
        const shown = displayStatus(row.entry, today);
        return {
          ulid: row.entry.ulid,
          counterpartyName: row.entry.counterpartyName,
          clientName: row.clientName ?? null,
          categoryName: row.categoryName,
          description: row.entry.description,
          dueOn: row.entry.dueOn,
          dueLabel: shortCalendarDate(row.entry.dueOn),
          amountCents: row.entry.amountCents,
          paidCents: row.entry.paidCents,
          displayStatus: shown,
          statusLabel: FINANCE_DISPLAY_STATUS_LABELS[shown],
        };
      }),
      pageNumber,
      total,
      unfiltered?.total ?? 0,
    ),
    today,
    filter,
    status,
    totals: { balanceCents: assertCents(counts?.balance ?? 0), count: total },
    canCreate: can(ctx, financeEntryPolicy, 'create'),
  };
}

// ---------------------------------------------------------------------------
// Detalhe do título

function atLabel(date: Date): string {
  return formatDateTimeIn(date, AGENCY_TIMEZONE);
}

/**
 * A galeria de origem do título das extras (G.5): título e rodada da escolha; o link só para quem
 * vê a galeria (`galleryPolicy.view`). Galeria apagada ou de outro cliente: sem origem.
 */
async function entryGalleryOrigin(
  ctx: RequestContext,
  entry: FinanceEntryRow,
  db: DbOrTx,
): Promise<FinanceEntryDetailView['galleryOrigin']> {
  if (entry.galleryId === null) {
    return null;
  }
  const [gallery] = await db
    .select({
      ulid: galleries.ulid,
      title: galleries.title,
      clientId: galleries.clientId,
      status: galleries.status,
      containsPatients: galleries.containsPatients,
    })
    .from(galleries)
    .where(eq(galleries.id, entry.galleryId))
    .limit(1);
  if (gallery === undefined || gallery.clientId !== entry.clientId) {
    return null;
  }
  const [submission] =
    entry.gallerySubmissionId === null
      ? [undefined]
      : await db
          .select({ round: gallerySubmissions.round })
          .from(gallerySubmissions)
          .where(
            and(
              eq(gallerySubmissions.id, entry.gallerySubmissionId),
              eq(gallerySubmissions.galleryId, entry.galleryId),
            ),
          )
          .limit(1);
  return {
    label: financeGalleryOriginLabel(gallery.title, submission?.round ?? null),
    href: can(ctx, galleryPolicy, 'view', gallery) ? GALLERY_ROUTES.show(gallery.ulid) : null,
  };
}

/**
 * Detalhe do título para a agência (`/painel/financeiro/titulos/[ulid]`): valores, recebimentos,
 * arquivos, nota, cobranças e histórico (`finance_events`). Carrega sem escopo: quem não vê → 403
 * (o usuário do cliente também: o portal tem a sua consulta); ULID malformado ou inexistente → 404.
 */
export async function getEntryDetail(
  ctx: RequestContext,
  entryUlid: string,
  now?: Date,
): Promise<FinanceEntryDetailView> {
  const db = getDb();
  const entry = await findEntryByUlid(entryUlid, db);
  assertSeesEntry(ctx, entry);
  const today = todayOf(now);
  const record = entryRecordOf(entry);
  const [category] = await db
    .select({ name: financeCategories.name })
    .from(financeCategories)
    .where(eq(financeCategories.id, entry.categoryId))
    .limit(1);
  const [account] =
    entry.accountId === null
      ? [undefined]
      : await db
          .select({ name: financeAccounts.name })
          .from(financeAccounts)
          .where(eq(financeAccounts.id, entry.accountId))
          .limit(1);
  const [client] =
    entry.clientId === null
      ? [undefined]
      : await db
          .select({ ulid: clients.ulid, name: clients.name })
          .from(clients)
          .where(eq(clients.id, entry.clientId))
          .limit(1);
  const [invoice] =
    entry.invoiceId === null
      ? [undefined]
      : await db
          .select({ number: financeInvoices.number, status: financeInvoices.status })
          .from(financeInvoices)
          .where(eq(financeInvoices.id, entry.invoiceId))
          .limit(1);
  const payments = await db
    .select({
      payment: financePayments,
      accountName: financeAccounts.name,
      recordedByName: users.name,
    })
    .from(financePayments)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financePayments.accountId))
    .leftJoin(users, eq(users.id, financePayments.recordedBy))
    .where(eq(financePayments.entryId, entry.id))
    .orderBy(desc(financePayments.paidOn), desc(financePayments.id))
    .limit(DETAIL_HISTORY_LIMIT);
  const files = await db
    .select()
    .from(financeFiles)
    .where(eq(financeFiles.entryId, entry.id))
    .orderBy(desc(financeFiles.createdAt), desc(financeFiles.id));
  const collections = await db
    .select({ event: financeCollectionEvents, actorName: users.name })
    .from(financeCollectionEvents)
    .leftJoin(users, eq(users.id, financeCollectionEvents.actorId))
    .where(eq(financeCollectionEvents.entryId, entry.id))
    .orderBy(desc(financeCollectionEvents.createdAt), desc(financeCollectionEvents.id))
    .limit(DETAIL_HISTORY_LIMIT);
  const events = await db
    .select()
    .from(financeEvents)
    .where(eq(financeEvents.entityUlid, entry.ulid))
    .orderBy(desc(financeEvents.createdAt), desc(financeEvents.id))
    .limit(DETAIL_HISTORY_LIMIT);
  const galleryOrigin = await entryGalleryOrigin(ctx, entry, db);
  const shown = displayStatus(entry, today);
  const manages = agencyManagesFinanceEntry(ctx, record);
  // A conta é do caixa da agência: o gestor (sem `finance.view`) vê o título do cliente vinculado,
  // mas não as contas, como na lista e no saldo (F415-05).
  const seesAccounts = financeAccountPolicy.viewAny(ctx);
  return {
    ulid: entry.ulid,
    direction: entry.direction,
    status: entry.status,
    displayStatus: shown,
    statusLabel: FINANCE_DISPLAY_STATUS_LABELS[shown],
    code: entry.code,
    clientUlid: client?.ulid ?? null,
    clientName:
      entry.direction === FinanceDirection.Receivable
        ? partyName(entry, client?.name)
        : (client?.name ?? null),
    counterpartyName: entry.counterpartyName,
    categoryName: category?.name ?? '',
    accountName: seesAccounts ? (account?.name ?? null) : null,
    description: entry.description,
    notes: entry.notes,
    jobLabel: entry.jobLabel,
    competence: entry.competence,
    competenceLabel: competenceLabel(entry.competence),
    dueOn: entry.dueOn,
    amountCents: entry.amountCents,
    paidCents: entry.paidCents,
    balanceCents:
      entry.status === FinanceEntryStatus.Open ? entry.amountCents - entry.paidCents : 0,
    installment: installmentLabel({
      number: entry.installmentNumber,
      count: entry.installmentCount,
    }),
    lockVersion: entry.lockVersion,
    invoiceNumber:
      invoice !== undefined && invoice.status === FinanceInvoiceStatus.Issued
        ? invoice.number
        : null,
    invoiceWaivedReason: entry.invoiceWaivedReason,
    remindersPaused: entry.remindersPaused,
    remindersSnoozedUntil: entry.remindersSnoozedUntil,
    payments: payments.map((row) => ({
      ulid: row.payment.ulid,
      paidOn: row.payment.paidOn,
      cashCents: row.payment.cashCents,
      principalCents: row.payment.principalCents,
      chargesCents: row.payment.chargesCents,
      discountCents: row.payment.discountCents,
      method: row.payment.method,
      methodLabel: FinancePaymentMethod.label(row.payment.method),
      accountName: seesAccounts ? row.accountName : null,
      recordedByName: row.recordedByName ?? null,
      voided: row.payment.voidedAt !== null,
      voidReason: row.payment.voidReason,
    })),
    files: files.map((file) => ({
      ulid: file.ulid,
      kind: file.kind,
      kindLabel: FinanceFileKind.label(file.kind),
      originalName: file.originalName,
      sizeLabel: humanSize(file.sizeBytes),
      visibleToClient: file.visibleToClient,
      url: FINANCE_ROUTES.file(file.ulid),
    })),
    collections: collections.map((row) => ({
      kind: row.event.kind,
      kindLabel: FinanceCollectionKind.label(row.event.kind),
      atLabel: atLabel(row.event.createdAt),
      actorName: row.actorName ?? null,
      message: row.event.message,
    })),
    galleryOrigin,
    events: events.map((event) => ({
      event: event.event,
      eventLabel: FinanceEventType.label(event.event),
      atLabel: atLabel(event.createdAt),
      actorLabel: event.actorLabel,
      reason: event.reason,
    })),
    can: {
      update: can(ctx, financeEntryPolicy, 'update', record),
      cancel: can(ctx, financeEntryPolicy, 'cancel', record),
      reopen: can(ctx, financeEntryPolicy, 'reopen', record),
      registerPayment: can(ctx, financeEntryPolicy, 'registerPayment', record),
      voidPayment: manages,
      manageInvoice: can(ctx, financeEntryPolicy, 'manageInvoice', record),
      collect: can(ctx, financeEntryPolicy, 'collect', record),
      recordContact: can(ctx, financeEntryPolicy, 'recordContact', record),
      manageFiles: manages,
    },
  };
}

// ---------------------------------------------------------------------------
// Parcelas aguardando data, sem nota e notas

/**
 * "Parcelas aguardando data" (A receber, F4-8): parcela "na entrega" da versão aceita de um
 * orçamento com a cobrança liberada e com cliente, ainda sem título. O gestor vê as dos clientes
 * vinculados; **Definir vencimento** é de quem tem `finance.manage`.
 */
export async function listPendingQuoteInstallments(
  ctx: RequestContext,
): Promise<FinancePendingInstallmentRow[]> {
  assertCan(ctx, financeEntryPolicy, 'viewAnyReceivables');
  const rows = await getDb()
    .select({
      installment: quoteInstallments,
      quoteUlid: quotes.ulid,
      numberYear: quotes.numberYear,
      numberSeq: quotes.numberSeq,
      clientId: clients.id,
      clientUlid: clients.ulid,
      clientName: clients.name,
    })
    .from(quoteInstallments)
    .innerJoin(
      quoteAcceptances,
      eq(quoteAcceptances.quoteVersionId, quoteInstallments.quoteVersionId),
    )
    .innerJoin(quotes, eq(quotes.id, quoteAcceptances.quoteId))
    .innerJoin(clients, eq(clients.id, quotes.clientId))
    .where(
      and(
        eq(quoteInstallments.dueKind, InstallmentDueKind.OnDelivery),
        isNotNull(quotes.billingReleasedAt),
        ne(quotes.status, QuoteStatus.Canceled),
        isNull(clients.deletedAt),
        tenantScope(ctx, quotes.clientId),
        sql`not exists (select 1 from ${financeEntries} where ${financeEntries.quoteInstallmentId} = ${quoteInstallments.id})`,
      ),
    )
    .orderBy(asc(clients.name), asc(quotes.id), asc(quoteInstallments.seq));
  return rows.map((row) => ({
    installmentUlid: row.installment.ulid,
    quoteUlid: row.quoteUlid,
    quoteNumberLabel: quoteNumberLabel(row.numberYear, row.numberSeq),
    clientUlid: row.clientUlid,
    clientName: row.clientName,
    label: row.installment.label,
    milestoneLabel: row.installment.milestoneLabel,
    amountCents: row.installment.amountCents,
    canSetDueDate: isAgency(ctx) && allows(ctx, W.FinanceManage, row.clientId),
  }));
}

/** "Recebimentos sem nota" (aba Notas): os mais recentes primeiro. */
export async function listWithoutInvoice(
  ctx: RequestContext,
  query: { pagina?: unknown } = {},
): Promise<FinancePage<FinanceWithoutInvoiceRow>> {
  assertSeesWholeFinance(ctx);
  const db = getDb();
  const where = and(withoutInvoiceCondition(), tenantScope(ctx, financeEntries.clientId));
  const [counts] = await db.select({ total: countRows }).from(financeEntries).where(where);
  const total = counts?.total ?? 0;
  const pageNumber = clampPage(query.pagina, totalPagesFor(total, FINANCE_PAGE_SIZE));
  const rows = await db
    .select({ entry: financeEntries, clientUlid: clients.ulid, clientName: clients.name })
    .from(financeEntries)
    .innerJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(where)
    .orderBy(desc(financeEntries.paidOn), desc(financeEntries.id))
    .limit(FINANCE_PAGE_SIZE)
    .offset((pageNumber - 1) * FINANCE_PAGE_SIZE);
  return page(
    rows.map((row) => ({
      ulid: row.entry.ulid,
      code: row.entry.code,
      clientUlid: row.clientUlid,
      clientName: row.clientName,
      description: row.entry.description,
      competenceLabel: competenceLabel(row.entry.competence),
      paidOn: row.entry.paidOn,
      paidOnLabel: row.entry.paidOn === null ? null : formatCalendarDate(row.entry.paidOn),
      amountCents: row.entry.amountCents,
    })),
    pageNumber,
    total,
    total,
  );
}

/** Notas registradas (aba Notas), as mais recentes primeiro, com quantos títulos cada uma cobre. */
export async function listInvoices(
  ctx: RequestContext,
  query: { pagina?: unknown } = {},
): Promise<FinancePage<FinanceInvoiceListRow>> {
  assertSeesWholeFinance(ctx);
  assertCan(ctx, financeInvoicePolicy, 'viewAny');
  const db = getDb();
  const [counts] = await db.select({ total: countRows }).from(financeInvoices);
  const total = counts?.total ?? 0;
  const pageNumber = clampPage(query.pagina, totalPagesFor(total, FINANCE_PAGE_SIZE));
  const rows = await db
    .select({
      invoice: financeInvoices,
      clientName: clients.name,
      entryCount:
        sql<number>`(select count(*) from ${financeEntries} where ${financeEntries.invoiceId} = ${financeInvoices.id})`.mapWith(
          Number,
        ),
    })
    .from(financeInvoices)
    .leftJoin(clients, eq(clients.id, financeInvoices.clientId))
    .orderBy(desc(financeInvoices.issuedOn), desc(financeInvoices.id))
    .limit(FINANCE_PAGE_SIZE)
    .offset((pageNumber - 1) * FINANCE_PAGE_SIZE);
  return page(
    rows.map((row) => ({
      ulid: row.invoice.ulid,
      number: row.invoice.number,
      clientName: row.clientName ?? FINANCE_ERASED_CLIENT_LABEL,
      issuedOn: row.invoice.issuedOn,
      issuedOnLabel: formatCalendarDate(row.invoice.issuedOn),
      amountCents: row.invoice.amountCents,
      status: row.invoice.status,
      statusLabel: FinanceInvoiceStatus.label(row.invoice.status),
      entryCount: row.entryCount,
      visibleToClient: row.invoice.visibleToClient,
    })),
    pageNumber,
    total,
    total,
  );
}

// ---------------------------------------------------------------------------
// Contas, categorias e fees

/** Contas com o saldo de hoje (`null` = "indisponível") e o "Saldo hoje (empresa)". */
export async function accountBalances(
  ctx: RequestContext,
  now?: Date,
): Promise<{ accounts: FinanceAccountRow[]; companyBalanceCents: number | null }> {
  assertSeesWholeFinance(ctx);
  const { accounts, companyBalanceCents } = await accountBalancesAt(getDb(), todayOf(now));
  return {
    companyBalanceCents,
    accounts: accounts
      .map((account) => ({
        ulid: account.ulid,
        name: account.name,
        kind: account.kind,
        kindLabel: FinanceAccountKind.label(account.kind),
        isBusiness: account.isBusiness,
        balanceCents: account.balanceCents,
        archived: account.archived,
        lockVersion: account.lockVersion,
      }))
      .sort((a, b) => Number(a.archived) - Number(b.archived)),
  };
}

export interface FinanceCategoryRow {
  ulid: string;
  name: string;
  kind: FinanceCategoryKind;
  kindLabel: string;
  isSystem: boolean;
  archived: boolean;
}

/** Categorias (Configurações → Categorias e os seletores dos formulários), por tipo e nome. */
export async function listFinanceCategories(ctx: RequestContext): Promise<FinanceCategoryRow[]> {
  assertCan(ctx, financeCategoryPolicy, 'viewAny');
  const rows = await getDb()
    .select()
    .from(financeCategories)
    .orderBy(
      asc(financeCategories.kind),
      asc(financeCategories.sortOrder),
      asc(financeCategories.name),
    );
  return rows.map((row) => ({
    ulid: row.ulid,
    name: row.name,
    kind: row.kind,
    kindLabel: FinanceCategoryKind.label(row.kind),
    isSystem: row.systemKey !== null,
    archived: row.archivedAt !== null,
  }));
}

type RecurrenceDbRow = typeof financeRecurrences.$inferSelect;

async function amountsOf(db: DbOrTx, ids: number[]) {
  if (ids.length === 0) {
    return [];
  }
  return db
    .select()
    .from(financeRecurrenceAmounts)
    .where(inArray(financeRecurrenceAmounts.recurrenceId, ids))
    .orderBy(asc(financeRecurrenceAmounts.validFrom), asc(financeRecurrenceAmounts.id));
}

function nextAdjustmentOf(recurrence: RecurrenceDbRow, today: string): string | null {
  if (
    recurrence.status === FinanceRecurrenceStatus.Ended ||
    recurrence.adjustmentIndex === FinanceAdjustmentIndex.None ||
    recurrence.adjustmentMonth === null
  ) {
    return null;
  }
  const competence = nextAdjustmentCompetence({
    adjustmentMonth: recurrence.adjustmentMonth,
    startsOn: recurrence.startsOn,
    today,
  });
  return recurrence.endsOn !== null && competence > recurrence.endsOn ? null : competence;
}

function recurrenceRow(
  recurrence: RecurrenceDbRow,
  client: { ulid: string; name: string },
  amounts: ReadonlyArray<{ validFrom: string; amountCents: number }>,
  today: string,
): FinanceRecurrenceRow {
  const at = maxDate(monthOf(today), recurrence.startsOn);
  const adjustment = nextAdjustmentOf(recurrence, today);
  return {
    ulid: recurrence.ulid,
    clientUlid: client.ulid,
    clientName: client.name,
    description: recurrence.description,
    status: recurrence.status,
    statusLabel: FinanceRecurrenceStatus.label(recurrence.status),
    currentAmountCents: amountFor(amounts, at),
    dueDayLabel: dueDayLabel(recurrence.dueDay, recurrence.dueMonthOffset),
    nextCompetenceLabel:
      recurrence.status === FinanceRecurrenceStatus.Ended
        ? null
        : competenceLabel(recurrence.nextCompetence),
    adjustmentLabel: adjustment === null ? null : `Reajuste em ${competenceLabel(adjustment)}`,
  };
}

async function recurrenceRowsWhere(
  db: DbOrTx,
  where: SQL | undefined,
  today: string,
  limit: number,
  offset = 0,
): Promise<FinanceRecurrenceRow[]> {
  const rows = await db
    .select({ recurrence: financeRecurrences, clientUlid: clients.ulid, clientName: clients.name })
    .from(financeRecurrences)
    .innerJoin(clients, eq(clients.id, financeRecurrences.clientId))
    .where(where)
    .orderBy(
      sql`case ${financeRecurrences.status} when 'active' then 0 when 'paused' then 1 else 2 end`,
      asc(clients.name),
      asc(financeRecurrences.id),
    )
    .limit(limit)
    .offset(offset);
  const amounts = await amountsOf(
    db,
    rows.map((row) => row.recurrence.id),
  );
  return rows.map((row) =>
    recurrenceRow(
      row.recurrence,
      { ulid: row.clientUlid, name: row.clientName },
      amounts.filter((amount) => amount.recurrenceId === row.recurrence.id),
      today,
    ),
  );
}

/** **Fee mensal** (só owner e admin): ativos, pausados e encerrados, por cliente. */
export async function listRecurrences(
  ctx: RequestContext,
  query: { pagina?: unknown } = {},
  now?: Date,
): Promise<FinancePage<FinanceRecurrenceRow>> {
  assertSeesWholeFinance(ctx);
  const db = getDb();
  const where = tenantScope(ctx, financeRecurrences.clientId);
  const [counts] = await db.select({ total: countRows }).from(financeRecurrences).where(where);
  const total = counts?.total ?? 0;
  const pageNumber = clampPage(query.pagina, totalPagesFor(total, RECURRENCES_PAGE_SIZE));
  const rows = await recurrenceRowsWhere(
    db,
    where,
    todayOf(now),
    RECURRENCES_PAGE_SIZE,
    (pageNumber - 1) * RECURRENCES_PAGE_SIZE,
  );
  return page(rows, pageNumber, total, total, RECURRENCES_PAGE_SIZE);
}

/** Detalhe do fee (`/painel/financeiro/fees/[ulid]`, só owner e admin): valores e títulos gerados. */
export async function getRecurrenceDetail(
  ctx: RequestContext,
  recurrenceUlid: string,
  now?: Date,
): Promise<FinanceRecurrenceDetailView> {
  const db = getDb();
  const recurrence = await findRecurrenceByUlid(recurrenceUlid, db);
  assertSeesWholeFinance(ctx);
  const record = recurrenceRecordOf(recurrence);
  const today = todayOf(now);
  const [client] = await db
    .select({ ulid: clients.ulid, name: clients.name })
    .from(clients)
    .where(eq(clients.id, recurrence.clientId))
    .limit(1);
  const amounts = await amountsOf(db, [recurrence.id]);
  const entries = await db
    .select({ entry: financeEntries })
    .from(financeEntries)
    .where(eq(financeEntries.recurrenceId, recurrence.id))
    .orderBy(desc(financeEntries.competence), desc(financeEntries.id))
    .limit(RECURRENCE_DETAIL_ENTRIES);
  const owner = { ulid: client?.ulid ?? null, name: client?.name ?? null };
  return {
    row: recurrenceRow(
      recurrence,
      { ulid: owner.ulid ?? '', name: owner.name ?? '' },
      amounts,
      today,
    ),
    startsOn: recurrence.startsOn,
    endsOn: recurrence.endsOn,
    monthsAhead: recurrence.monthsAhead,
    dueDay: recurrence.dueDay,
    dueMonthOffset: recurrence.dueMonthOffset,
    adjustmentMonth: recurrence.adjustmentMonth,
    nextAdjustment: nextAdjustmentOf(recurrence, today),
    lockVersion: recurrence.lockVersion,
    amounts: amounts.map((amount) => ({
      validFrom: amount.validFrom,
      validFromLabel: `a partir de ${competenceLabel(amount.validFrom)}`,
      amountCents: amount.amountCents,
      reason: amount.reason,
    })),
    entries: entries.map((row) => receivableRow(ctx, row.entry, owner, today)),
    canManage: isAgency(ctx) && allows(ctx, W.FinanceManage, record.clientId),
  };
}

// ---------------------------------------------------------------------------
// Seção Financeiro do cliente

/**
 * "A receber deste cliente" na página do cliente (H.7): totais em aberto e vencidos, próximo
 * vencimento, fees, os títulos mais urgentes e o contato de cobrança. `null` para quem não vê o a
 * receber (a seção some, sem erro); cliente fora do alcance → 403 pela policy do cliente.
 */
export async function clientFinanceCard(
  ctx: RequestContext,
  clientUlid: string,
  now?: Date,
): Promise<FinanceClientCard | null> {
  if (!isAgency(ctx) || !can(ctx, financeEntryPolicy, 'viewAnyReceivables')) {
    return null;
  }
  const db = getDb();
  const client = await findClientByUlid(clientUlid, db);
  assertCan(ctx, clientPolicy, 'view', client);
  if (!allows(ctx, W.FinanceReceivables, client.id)) {
    return null;
  }
  const today = todayOf(now);
  const open = and(
    eq(financeEntries.direction, FinanceDirection.Receivable),
    eq(financeEntries.status, FinanceEntryStatus.Open),
    eq(financeEntries.clientId, client.id),
  );
  const [openTotals] = await db
    .select({ cents: sumCents(balanceSql), count: countRows })
    .from(financeEntries)
    .where(open);
  const [overdueTotals] = await db
    .select({ cents: sumCents(balanceSql), count: countRows })
    .from(financeEntries)
    .where(and(open, lt(financeEntries.dueOn, today)));
  const [next] = await db
    .select({ dueOn: financeEntries.dueOn, balance: balanceSql.mapWith(Number) })
    .from(financeEntries)
    .where(and(open, gte(financeEntries.dueOn, today)))
    .orderBy(asc(financeEntries.dueOn), asc(financeEntries.id))
    .limit(1);
  const entryRows = await db
    .select({ entry: financeEntries })
    .from(financeEntries)
    .where(
      and(
        eq(financeEntries.direction, FinanceDirection.Receivable),
        eq(financeEntries.clientId, client.id),
      ),
    )
    .orderBy(
      sql`case when ${financeEntries.status} = 'open' then 0 else 1 end`,
      sql`case when ${financeEntries.status} = 'open' then ${financeEntries.dueOn} end asc`,
      desc(financeEntries.dueOn),
      desc(financeEntries.id),
    )
    .limit(CLIENT_CARD_ENTRIES);
  const [profile] = await db
    .select()
    .from(financeClientProfiles)
    .where(eq(financeClientProfiles.clientId, client.id))
    .limit(1);
  const owner = { ulid: client.ulid, name: client.name };
  return {
    clientUlid: client.ulid,
    open: { amountCents: assertCents(openTotals?.cents ?? 0), count: openTotals?.count ?? 0 },
    overdue: {
      amountCents: assertCents(overdueTotals?.cents ?? 0),
      count: overdueTotals?.count ?? 0,
    },
    nextDue:
      next === undefined
        ? null
        : {
            dueOn: next.dueOn,
            dueLabel: formatCalendarDate(next.dueOn),
            balanceCents: next.balance,
          },
    recurrences: await recurrenceRowsWhere(
      db,
      and(
        eq(financeRecurrences.clientId, client.id),
        ne(financeRecurrences.status, FinanceRecurrenceStatus.Ended),
      ),
      today,
      RECURRENCES_PAGE_SIZE,
    ),
    entries: entryRows.map((row) => receivableRow(ctx, row.entry, owner, today)),
    contact:
      profile === undefined
        ? null
        : {
            name: profile.contactName,
            email: profile.contactEmail,
            phone: profile.contactPhone,
          },
    hasChargeContact:
      profile !== undefined &&
      ((profile.contactEmail ?? '').trim() !== '' || (profile.contactPhone ?? '').trim() !== ''),
    canManage: allows(ctx, W.FinanceManage, client.id),
  };
}

// ---------------------------------------------------------------------------
// Portal "Pagamentos" (só client_admin)

function assertPortal(ctx: RequestContext): void {
  if (!isClient(ctx)) {
    throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'viewAny' } });
  }
  assertCan(ctx, financeEntryPolicy, 'viewAny');
}

/** O que o portal vê: a receber do próprio cliente, marcado para o portal, nunca o cancelado. */
function portalScope(ctx: RequestContext): SQL {
  return and(
    eq(financeEntries.direction, FinanceDirection.Receivable),
    tenantScope(ctx, financeEntries.clientId),
    eq(financeEntries.clientVisible, true),
    ne(financeEntries.status, FinanceEntryStatus.Canceled),
  ) as SQL;
}

/** Desde quando os pagos aparecem no portal (12 meses atrás, no mesmo dia). */
function portalPaidSince(today: string): string {
  return dayInMonthOf(
    addMonthsToCompetence(monthOf(today), -FINANCE_PORTAL_PAID_MONTHS),
    Number(today.slice(8, 10)),
  );
}

/** O PDF visível da nota de cada título (rota do portal), quando a nota é visível ao cliente. */
async function portalInvoicePdfs(
  db: DbOrTx,
  entries: ReadonlyArray<{ ulid: string; invoiceId: number | null }>,
): Promise<Map<number, string>> {
  const invoiceIds = [
    ...new Set(entries.map((entry) => entry.invoiceId).filter((id): id is number => id !== null)),
  ];
  if (invoiceIds.length === 0) {
    return new Map();
  }
  const files = await db
    .select({ invoiceId: financeFiles.invoiceId, fileUlid: financeFiles.ulid })
    .from(financeFiles)
    .innerJoin(financeInvoices, eq(financeInvoices.id, financeFiles.invoiceId))
    .where(
      and(
        inArray(financeFiles.invoiceId, invoiceIds),
        eq(financeFiles.kind, FinanceFileKind.InvoicePdf),
        eq(financeFiles.visibleToClient, true),
        eq(financeInvoices.status, FinanceInvoiceStatus.Issued),
        eq(financeInvoices.visibleToClient, true),
      ),
    )
    .orderBy(desc(financeFiles.createdAt), desc(financeFiles.id));
  const byInvoice = new Map<number, string>();
  for (const file of files) {
    if (file.invoiceId !== null && !byInvoice.has(file.invoiceId)) {
      byInvoice.set(file.invoiceId, file.fileUlid);
    }
  }
  return byInvoice;
}

function portalCard(
  entry: FinanceEntryRow,
  today: string,
  invoicePdfs: Map<number, string>,
): FinancePortalPaymentCard {
  const shown = displayStatus(entry, today);
  const fileUlid = entry.invoiceId === null ? undefined : invoicePdfs.get(entry.invoiceId);
  return {
    ulid: entry.ulid,
    description: entry.description,
    amountCents: entry.amountCents,
    balanceCents:
      entry.status === FinanceEntryStatus.Open ? entry.amountCents - entry.paidCents : 0,
    dueText: portalDueText(entry.dueOn, today),
    displayStatus: shown,
    statusLabel: FINANCE_DISPLAY_STATUS_LABELS[shown],
    paidOnLabel:
      entry.status === FinanceEntryStatus.Paid && entry.paidOn !== null
        ? formatCalendarDate(entry.paidOn)
        : null,
    invoicePdfUrl: fileUlid === undefined ? null : FINANCE_ROUTES.portalFile(entry.ulid, fileUlid),
  };
}

/** Cartão "Você tem N pagamento(s) em aberto" do "Seu painel". */
export async function portalPaymentsSummary(ctx: RequestContext): Promise<FinancePortalSummary> {
  assertPortal(ctx);
  const [row] = await getDb()
    .select({ count: countRows, cents: sumCents(balanceSql) })
    .from(financeEntries)
    .where(and(portalScope(ctx), eq(financeEntries.status, FinanceEntryStatus.Open)));
  return { openCount: row?.count ?? 0, openCents: assertCents(row?.cents ?? 0) };
}

/**
 * `/portal/pagamentos`: **Em aberto** (pelo vencimento), **Pagos** (12 meses, o mais recente
 * primeiro) e **Notas fiscais** (emitidas e visíveis ao cliente), com a contagem de cada aba.
 */
export async function portalPayments(
  ctx: RequestContext,
  query: { aba?: unknown } = {},
  now?: Date,
): Promise<FinancePortalView> {
  assertPortal(ctx);
  const db = getDb();
  const today = todayOf(now);
  const tab: FinancePortalTab = parseFinancePortalTab(query.aba);
  const openWhere = and(portalScope(ctx), eq(financeEntries.status, FinanceEntryStatus.Open));
  const paidWhere = and(
    portalScope(ctx),
    eq(financeEntries.status, FinanceEntryStatus.Paid),
    gte(financeEntries.paidOn, portalPaidSince(today)),
  );
  const invoicesWhere = and(
    tenantScope(ctx, financeInvoices.clientId),
    eq(financeInvoices.status, FinanceInvoiceStatus.Issued),
    eq(financeInvoices.visibleToClient, true),
  );
  const [openCount] = await db.select({ count: countRows }).from(financeEntries).where(openWhere);
  const [paidCount] = await db.select({ count: countRows }).from(financeEntries).where(paidWhere);
  const [invoiceCount] = await db
    .select({ count: countRows })
    .from(financeInvoices)
    .where(invoicesWhere);
  const counts = {
    aberto: openCount?.count ?? 0,
    pagos: paidCount?.count ?? 0,
    notas: invoiceCount?.count ?? 0,
  };
  if (tab === 'notas') {
    const invoices = await db
      .select()
      .from(financeInvoices)
      .where(invoicesWhere)
      .orderBy(desc(financeInvoices.issuedOn), desc(financeInvoices.id));
    return { tab, counts, payments: [], invoices: await portalInvoiceRows(ctx, db, invoices) };
  }
  const entries = await db
    .select()
    .from(financeEntries)
    .where(tab === 'aberto' ? openWhere : paidWhere)
    .orderBy(
      ...(tab === 'aberto'
        ? [asc(financeEntries.dueOn), asc(financeEntries.id)]
        : [desc(financeEntries.paidOn), desc(financeEntries.id)]),
    );
  const pdfs = await portalInvoicePdfs(db, entries);
  return {
    tab,
    counts,
    payments: entries.map((entry) => portalCard(entry, today, pdfs)),
    invoices: [],
  };
}

async function portalInvoiceRows(
  ctx: RequestContext,
  db: DbOrTx,
  invoices: Array<typeof financeInvoices.$inferSelect>,
): Promise<FinancePortalInvoiceRow[]> {
  if (invoices.length === 0) {
    return [];
  }
  const ids = invoices.map((invoice) => invoice.id);
  // O PDF sai pela rota do portal de um título coberto e visível (a rota confere o vínculo).
  const covered = await db
    .select({ invoiceId: financeEntries.invoiceId, ulid: financeEntries.ulid })
    .from(financeEntries)
    .where(and(portalScope(ctx), inArray(financeEntries.invoiceId, ids)))
    .orderBy(asc(financeEntries.id));
  const entryOf = new Map<number, string>();
  for (const row of covered) {
    if (row.invoiceId !== null && !entryOf.has(row.invoiceId)) {
      entryOf.set(row.invoiceId, row.ulid);
    }
  }
  const pdfs = await portalInvoicePdfs(
    db,
    ids.map((id) => ({ ulid: entryOf.get(id) ?? '', invoiceId: id })),
  );
  return invoices.map((invoice) => {
    const entryUlid = entryOf.get(invoice.id);
    const fileUlid = pdfs.get(invoice.id);
    return {
      ulid: invoice.ulid,
      number: invoice.number,
      issuedOnLabel: formatCalendarDate(invoice.issuedOn),
      amountCents: invoice.amountCents,
      pdfUrl:
        entryUlid === undefined || fileUlid === undefined
          ? null
          : FINANCE_ROUTES.portalFile(entryUlid, fileUlid),
    };
  });
}

/**
 * `/portal/pagamentos/[ulid]`: o título do próprio cliente (carregado sem escopo; de outro cliente,
 * oculto do portal ou cancelado → 403). Sem observação interna, sem histórico, sem valores de
 * recebimentos parciais detalhados: só o saldo. O bloco do Pix é montado pela cobrança (F4-6).
 */
export async function portalPaymentDetail(
  ctx: RequestContext,
  entryUlid: string,
  now?: Date,
): Promise<FinancePortalPaymentDetail> {
  const db = getDb();
  const entry = await findEntryByUlid(entryUlid, db);
  if (!isClient(ctx)) {
    throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'view' } });
  }
  const record = entryRecordOf(entry);
  assertCan(ctx, financeEntryPolicy, 'view', record);
  const today = todayOf(now);
  const pdfs = await portalInvoicePdfs(db, [entry]);
  const files = await db
    .select()
    .from(financeFiles)
    .where(and(eq(financeFiles.entryId, entry.id), eq(financeFiles.visibleToClient, true)))
    .orderBy(desc(financeFiles.createdAt), desc(financeFiles.id));
  const [invoice] =
    entry.invoiceId === null
      ? [undefined]
      : await db
          .select()
          .from(financeInvoices)
          .where(
            and(
              eq(financeInvoices.id, entry.invoiceId),
              eq(financeInvoices.status, FinanceInvoiceStatus.Issued),
              eq(financeInvoices.visibleToClient, true),
            ),
          )
          .limit(1);
  const card = portalCard(entry, today, pdfs);
  const open = entry.status === FinanceEntryStatus.Open;
  const boletoFile = files.find((file) => file.kind === FinanceFileKind.Boleto);
  const hasBoleto =
    open && (entry.boletoUrl !== null || entry.boletoLine !== null || boletoFile !== undefined);
  return {
    card,
    code: entry.code,
    competenceLabel: competenceLabel(entry.competence),
    installment: installmentLabel({
      number: entry.installmentNumber,
      count: entry.installmentCount,
    }),
    boleto: hasBoleto
      ? {
          url: entry.boletoUrl,
          host: entry.boletoUrl === null ? null : boletoHost(entry.boletoUrl),
          line: entry.boletoLine,
          fileUrl:
            boletoFile === undefined
              ? null
              : FINANCE_ROUTES.portalFile(entry.ulid, boletoFile.ulid),
        }
      : null,
    files: files.map((file) => ({
      ulid: file.ulid,
      kindLabel: FinanceFileKind.label(file.kind),
      url: FINANCE_ROUTES.portalFile(entry.ulid, file.ulid),
    })),
    invoice:
      invoice === undefined
        ? null
        : {
            number: invoice.number,
            issuedOnLabel: formatCalendarDate(invoice.issuedOn),
            pdfUrl: card.invoicePdfUrl,
          },
    canPay: can(ctx, financeEntryPolicy, 'payInPortal', record),
  };
}
