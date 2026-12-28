import 'server-only';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import {
  clientPolicy,
  financeAccountPolicy,
  financeClientProfilePolicy,
  financeEntryPolicy,
  financeInvoicePolicy,
  financeRecurrencePolicy,
  settingPolicy,
} from '@/server/authz/policies';
import { assertCan, can, isAgency } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import {
  financeAccounts,
  financeCategories,
  financeClientProfiles,
  financeEntries,
  financeFiles,
  financeInvoices,
} from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import { FLASH_PARAM, takeFlash } from '@/server/lib/flash';
import { isUlid } from '@/server/lib/ulid';
import {
  type ClientOption,
  findClientByUlid,
  listClientOptions,
} from '@/server/modules/clients/queries';
import {
  FinanceAccountKind,
  FinanceDirection,
  FinanceEntryStatus,
  FinanceFileKind,
} from '@/shared/enums';
import {
  competenceLabel,
  FINANCE_ROUTES,
  type FinanceTab,
  financeTabsFor,
  invoiceTakerDocument,
} from '@/shared/finance-view';
import { panelNoticeText } from '@/shared/panel-notices';
import { agencyToday } from '@/shared/rules/agency-time';
import { FIRST_ACCOUNT_SUGGESTION, formatCalendarDate, monthOf } from '@/shared/rules/finance';
import { humanSize } from '@/shared/rules/media';
import { ensureFinanceDefaultsIfMissing } from './defaults';
import {
  accountBalances,
  clientFinanceCard,
  type FinanceCategoryRow,
  getEntryDetail,
  listFinanceCategories,
} from './queries';
import { readFinanceSettings } from './settings';

/**
 * Leituras das telas do Financeiro no painel (ESPEC-FASES-2-4, H.4 e H.7; passos F4-10 e F4-11)
 * que juntam várias consultas do F4-7: quem vê o quê (abas), os seletores dos formulários
 * (clientes, categorias, contas) e o detalhe do título com o que a tela precisa para registrar,
 * cobrar e mexer na nota. Toda leitura confere a policy; o gestor vê só A receber e recebe 403 no
 * resto (H.2.3).
 */

export interface FinanceAccess {
  /** `finance.view` global (owner e admin): o financeiro inteiro. */
  canViewAll: boolean;
  /** `finance.receivables` (owner, admin, gestor): A receber. */
  canReceivables: boolean;
  /** `finance.manage`: lançar, receber, estornar, notas, fees, contas. */
  canManage: boolean;
  /** Só o owner: chave Pix, alíquota e régua (`settingPolicy.manageFinance`). */
  canManageSettings: boolean;
  tabs: FinanceTab[];
}

export function financeAccess(ctx: RequestContext): FinanceAccess {
  const canViewAll = isAgency(ctx) && can(ctx, financeAccountPolicy, 'viewAny');
  const canReceivables = isAgency(ctx) && can(ctx, financeEntryPolicy, 'viewAnyReceivables');
  return {
    canViewAll,
    canReceivables,
    canManage: isAgency(ctx) && can(ctx, financeEntryPolicy, 'create'),
    canManageSettings: isAgency(ctx) && can(ctx, settingPolicy, 'manageFinance'),
    tabs: financeTabsFor({ canViewAll, canReceivables }),
  };
}

/** O financeiro inteiro (Resumo, A pagar, fees, fluxo, margem, notas, exportar, configurações). */
export function assertWholeFinance(ctx: RequestContext): FinanceAccess {
  const access = financeAccess(ctx);
  if (!access.canViewAll) {
    throw new ForbiddenError();
  }
  return access;
}

/** A área (A receber e o detalhe): `finance.view` ou `finance.receivables`. */
export function assertFinanceArea(ctx: RequestContext): FinanceAccess {
  const access = financeAccess(ctx);
  if (!access.canViewAll && !access.canReceivables) {
    throw new ForbiddenError();
  }
  return access;
}

/** O aviso depois de um redirecionamento: o texto exato guardado, ou a chave fixa. */
export async function financeNotice(
  ctx: RequestContext,
  query: Readonly<Record<string, string | string[] | undefined>>,
): Promise<string | null> {
  const flash = ctx.user === null ? null : await takeFlash(ctx.user.id, query[FLASH_PARAM]);
  if (flash !== null) {
    return flash.message;
  }
  return panelNoticeText(query.aviso);
}

// ---------------------------------------------------------------------------
// Seletores dos formulários

export interface FinanceAccountOption {
  ulid: string;
  name: string;
  kind: FinanceAccountKind;
  kindLabel: string;
  cardClosingDay: number | null;
  cardDueDay: number | null;
}

/** Contas não arquivadas (para lançar e registrar recebimento). */
export async function activeAccountOptions(ctx: RequestContext): Promise<FinanceAccountOption[]> {
  assertCan(ctx, financeAccountPolicy, 'viewAny');
  const rows = await getDb()
    .select()
    .from(financeAccounts)
    .where(isNull(financeAccounts.archivedAt))
    .orderBy(asc(financeAccounts.name), asc(financeAccounts.id));
  return rows.map((row) => ({
    ulid: row.ulid,
    name: row.name,
    kind: row.kind,
    kindLabel: FinanceAccountKind.label(row.kind),
    cardClosingDay: row.cardClosingDay,
    cardDueDay: row.cardDueDay,
  }));
}

export interface NewEntryPage {
  direction: FinanceDirection;
  today: string;
  clients: ClientOption[];
  clientUlid: string | null;
  categories: FinanceCategoryRow[];
  accounts: FinanceAccountOption[];
}

/** `/painel/financeiro/novo?tipo=receber|pagar[&cliente=]`: só quem lança (`finance.manage`). */
export async function loadNewEntryPage(
  ctx: RequestContext,
  query: Readonly<Record<string, string | string[] | undefined>>,
  now: Date = new Date(),
): Promise<NewEntryPage> {
  assertWholeFinance(ctx);
  assertCan(ctx, financeEntryPolicy, 'create');
  const direction = query.tipo === 'pagar' ? FinanceDirection.Payable : FinanceDirection.Receivable;
  await ensureFinanceDefaultsIfMissing(getDb());
  const clientOptions = await listClientOptions(ctx);
  const wanted = typeof query.cliente === 'string' ? query.cliente : null;
  return {
    direction,
    today: agencyToday(now),
    clients: clientOptions,
    clientUlid:
      wanted !== null && clientOptions.some((client) => client.ulid === wanted) ? wanted : null,
    categories: (await listFinanceCategories(ctx)).filter((category) => !category.archived),
    accounts: await activeAccountOptions(ctx),
  };
}

// ---------------------------------------------------------------------------
// Detalhe do título

export interface EntryPageExtras {
  today: string;
  /** Contas para o recebimento (sem cartão: o dinheiro entra no banco ou no caixa). */
  paymentAccounts: FinanceAccountOption[];
  /** Categorias do mesmo tipo de direção (editar). */
  categories: FinanceCategoryRow[];
  editAccounts: FinanceAccountOption[];
  /** O contato de cobrança tem e-mail ou WhatsApp (sem ele, a folha Cobrar avisa). */
  hasChargeContact: boolean;
  hasChargeEmail: boolean;
  boletoUrl: string | null;
  boletoLine: string | null;
  clientVisible: boolean;
  paymentMethod: string | null;
  categoryUlid: string | null;
  accountUlid: string | null;
  anonymized: boolean;
}

/** O detalhe do título com o que a tela precisa para receber, cobrar e editar. */
export async function loadEntryPage(
  ctx: RequestContext,
  entryUlid: string,
  now: Date = new Date(),
) {
  assertFinanceArea(ctx);
  const detail = await getEntryDetail(ctx, entryUlid, now);
  const db = getDb();
  const [row] = await db
    .select({
      boletoUrl: financeEntries.boletoUrl,
      boletoLine: financeEntries.boletoLine,
      clientVisible: financeEntries.clientVisible,
      paymentMethod: financeEntries.paymentMethod,
      anonymizedAt: financeEntries.anonymizedAt,
      clientId: financeEntries.clientId,
    })
    .from(financeEntries)
    .where(eq(financeEntries.ulid, detail.ulid))
    .limit(1);
  const access = financeAccess(ctx);
  const manages = detail.can.update || detail.can.registerPayment || detail.can.manageInvoice;
  const accounts = access.canViewAll && manages ? await activeAccountOptions(ctx) : [];
  const categories =
    access.canViewAll && detail.can.update
      ? (await listFinanceCategories(ctx)).filter((category) => !category.archived)
      : [];
  const contact = await chargeContactOf(row?.clientId ?? null);
  const extras: EntryPageExtras = {
    today: agencyToday(now),
    paymentAccounts: accounts.filter((account) => account.kind !== FinanceAccountKind.Card),
    categories,
    editAccounts: accounts,
    hasChargeContact: contact.email !== null || contact.phone !== null,
    hasChargeEmail: contact.email !== null,
    boletoUrl: row?.boletoUrl ?? null,
    boletoLine: row?.boletoLine ?? null,
    clientVisible: row?.clientVisible ?? false,
    paymentMethod: row?.paymentMethod ?? null,
    categoryUlid: null,
    accountUlid: null,
    anonymized: (row?.anonymizedAt ?? null) !== null,
  };
  if (detail.can.update) {
    const refs = await entryFormRefs(detail.ulid);
    extras.categoryUlid = refs.categoryUlid;
    extras.accountUlid = refs.accountUlid;
  }
  return { detail, extras, access };
}

/** E-mail e WhatsApp de cobrança do cliente (`null` = sem). */
async function chargeContactOf(
  clientId: number | null,
): Promise<{ email: string | null; phone: string | null }> {
  if (clientId === null) {
    return { email: null, phone: null };
  }
  const [profile] = await getDb()
    .select({
      email: financeClientProfiles.contactEmail,
      phone: financeClientProfiles.contactPhone,
    })
    .from(financeClientProfiles)
    .where(eq(financeClientProfiles.clientId, clientId))
    .limit(1);
  const clean = (value: string | null | undefined) =>
    (value ?? '').trim() === '' ? null : (value as string);
  return { email: clean(profile?.email), phone: clean(profile?.phone) };
}

/** A categoria e a conta do título em ULID (o formulário de editar volta com elas). */
async function entryFormRefs(
  entryUlid: string,
): Promise<{ categoryUlid: string | null; accountUlid: string | null }> {
  const [row] = await getDb()
    .select({ categoryUlid: financeCategories.ulid, accountUlid: financeAccounts.ulid })
    .from(financeEntries)
    .innerJoin(financeCategories, eq(financeCategories.id, financeEntries.categoryId))
    .leftJoin(financeAccounts, eq(financeAccounts.id, financeEntries.accountId))
    .where(eq(financeEntries.ulid, entryUlid))
    .limit(1);
  return { categoryUlid: row?.categoryUlid ?? null, accountUlid: row?.accountUlid ?? null };
}

// ---------------------------------------------------------------------------
// Notas: "Registrar nota emitida" para um cliente

export interface InvoiceFormEntry {
  ulid: string;
  code: string | null;
  description: string;
  competenceLabel: string;
  amountCents: number;
  paidOnLabel: string | null;
}

export interface InvoiceFormData {
  client: { ulid: string; name: string; document: string | null };
  entries: InvoiceFormEntry[];
  today: string;
  /** "Dados para copiar" do Emissor Nacional (H.2.2-G). */
  copy: {
    taker: string;
    /**
     * O CNPJ ou CPF do tomador **formatado** quando válido (ESPEC-FASE-5, D-D12): "12.345.678/0001-95".
     * Valor antigo que não fecha como CNPJ nem CPF sai como está gravado (aparado), para a agência
     * conferir; `null` sem documento.
     */
    document: string | null;
    /** "CNPJ" ou "CPF" pelo documento válido; `null` sem documento ou com valor que não fecha. */
    documentLabel: string | null;
    /** "Pessoa jurídica" ou "Pessoa física" pelo documento válido; `null` nos outros casos. */
    personLabel: string | null;
    /** O documento gravado não fecha como CNPJ nem como CPF (só a agência vê esta tela). */
    documentInvalid: boolean;
    amountCents: number;
    description: string;
    competence: string;
  };
}

/**
 * O formulário da nota de um cliente (aba Notas, `?cliente=<ulid>`): os títulos pagos dele ainda
 * sem nota e sem dispensa, e os dados para copiar no Emissor Nacional. Só `finance.manage`.
 */
export async function loadInvoiceForm(
  ctx: RequestContext,
  clientUlid: unknown,
  now: Date = new Date(),
): Promise<InvoiceFormData | null> {
  if (
    typeof clientUlid !== 'string' ||
    !isUlid(clientUlid) ||
    !can(ctx, financeInvoicePolicy, 'create')
  ) {
    return null;
  }
  const db = getDb();
  const client = await findClientByUlid(clientUlid, db);
  assertCan(ctx, clientPolicy, 'view', client);
  const rows = await db
    .select()
    .from(financeEntries)
    .where(
      and(
        eq(financeEntries.clientId, client.id),
        eq(financeEntries.direction, FinanceDirection.Receivable),
        eq(financeEntries.status, FinanceEntryStatus.Paid),
        isNull(financeEntries.invoiceId),
        isNull(financeEntries.invoiceWaivedReason),
        tenantScope(ctx, financeEntries.clientId),
      ),
    )
    .orderBy(desc(financeEntries.paidOn), desc(financeEntries.id))
    .limit(60);
  const entries = rows.map((row) => ({
    ulid: row.ulid,
    code: row.code,
    description: row.description,
    competenceLabel: competenceLabel(row.competence),
    amountCents: row.amountCents,
    paidOnLabel: row.paidOn === null ? null : formatCalendarDate(row.paidOn),
  }));
  const first = rows[0];
  const document = client.document ?? null;
  return {
    client: { ulid: client.ulid, name: client.name, document },
    entries,
    today: agencyToday(now),
    copy: {
      taker: client.name,
      ...invoiceTakerDocument(document),
      amountCents: rows.reduce((sum, row) => sum + row.amountCents, 0),
      description: first?.description ?? '',
      competence: competenceLabel(first?.competence ?? monthOf(agencyToday(now))),
    },
  };
}

export interface InvoiceFileRow {
  ulid: string;
  kind: FinanceFileKind;
  kindLabel: string;
  originalName: string;
  sizeLabel: string;
  url: string;
}

/** Arquivos (PDF e XML) das notas da página, por nota. */
export async function invoiceFilesOf(
  ctx: RequestContext,
  invoiceUlids: readonly string[],
): Promise<Map<string, InvoiceFileRow[]>> {
  const out = new Map<string, InvoiceFileRow[]>();
  if (invoiceUlids.length === 0 || !can(ctx, financeInvoicePolicy, 'viewAny')) {
    return out;
  }
  const rows = await getDb()
    .select({ file: financeFiles, invoiceUlid: financeInvoices.ulid })
    .from(financeFiles)
    .innerJoin(financeInvoices, eq(financeInvoices.id, financeFiles.invoiceId))
    .orderBy(desc(financeFiles.createdAt), desc(financeFiles.id));
  for (const row of rows) {
    if (!invoiceUlids.includes(row.invoiceUlid)) continue;
    const list = out.get(row.invoiceUlid) ?? [];
    list.push({
      ulid: row.file.ulid,
      kind: row.file.kind,
      kindLabel: FinanceFileKind.label(row.file.kind),
      originalName: row.file.originalName,
      sizeLabel: humanSize(row.file.sizeBytes),
      url: FINANCE_ROUTES.file(row.file.ulid),
    });
    out.set(row.invoiceUlid, list);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fee mensal e configurações

export interface NewFeePage {
  today: string;
  clients: ClientOption[];
  clientUlid: string | null;
  categories: FinanceCategoryRow[];
  accounts: FinanceAccountOption[];
}

/** `/painel/financeiro/fees/novo[?cliente=]`: só quem cria fee (`finance.manage`). */
export async function loadNewFeePage(
  ctx: RequestContext,
  query: Readonly<Record<string, string | string[] | undefined>>,
  now: Date = new Date(),
): Promise<NewFeePage> {
  assertWholeFinance(ctx);
  assertCan(ctx, financeRecurrencePolicy, 'create');
  await ensureFinanceDefaultsIfMissing(getDb());
  const clientOptions = await listClientOptions(ctx);
  const wanted = typeof query.cliente === 'string' ? query.cliente : null;
  return {
    today: agencyToday(now),
    clients: clientOptions,
    clientUlid:
      wanted !== null && clientOptions.some((client) => client.ulid === wanted) ? wanted : null,
    categories: (await listFinanceCategories(ctx)).filter(
      (category) => !category.archived && category.kind === 'income',
    ),
    accounts: (await activeAccountOptions(ctx)).filter(
      (account) => account.kind !== FinanceAccountKind.Card,
    ),
  };
}

/**
 * Os valores que vêm preenchidos em "Cadastrar conta" (ESPEC-FASE-5, D-D10): a conta PJ do Sicoob,
 * só enquanto a base não tem **nenhuma** conta (nem arquivada). Nada de agência ou número.
 */
export interface FirstAccountDefaults {
  name: string;
  kind: FinanceAccountKind;
  bankName: string;
}

/** Configurações → Financeiro: contas, categorias, Pix, imposto e régua. */
export async function loadFinanceSettingsPage(ctx: RequestContext) {
  const access = assertWholeFinance(ctx);
  if (access.canManage) {
    await ensureFinanceDefaultsIfMissing(getDb());
  }
  const [balances, categories, settings] = await Promise.all([
    accountBalances(ctx),
    listFinanceCategories(ctx),
    readFinanceSettings(ctx),
  ]);
  const raw = await getDb()
    .select()
    .from(financeAccounts)
    .orderBy(asc(financeAccounts.name), asc(financeAccounts.id));
  const firstAccountDefaults: FirstAccountDefaults | null =
    access.canManage && raw.length === 0 ? { ...FIRST_ACCOUNT_SUGGESTION } : null;
  return { access, balances, categories, settings, accountsRaw: raw, firstAccountDefaults };
}

// ---------------------------------------------------------------------------
// Seção Financeiro da página do cliente

export interface ClientFinanceSectionData {
  card: NonNullable<Awaited<ReturnType<typeof clientFinanceCard>>>;
  profile: {
    name: string;
    email: string;
    phone: string;
    remindersEnabled: boolean;
    receiptEmailEnabled: boolean;
  };
  /** O contato de cobrança: `finance.receivables` no cliente (o gestor vinculado também edita). */
  canEditContact: boolean;
}

/**
 * A seção **Financeiro** em `/painel/clientes/[ulid]` (H.7): "A receber deste cliente", os fees,
 * os títulos e o contato de cobrança. `null` para quem não vê o a receber do cliente (a seção some).
 */
export async function loadClientFinanceSection(
  ctx: RequestContext,
  clientUlid: string,
): Promise<ClientFinanceSectionData | null> {
  const card = await clientFinanceCard(ctx, clientUlid);
  if (card === null) {
    return null;
  }
  const client = await findClientByUlid(clientUlid);
  const [profile] = await getDb()
    .select()
    .from(financeClientProfiles)
    .where(eq(financeClientProfiles.clientId, client.id))
    .limit(1);
  return {
    card,
    profile: {
      name: profile?.contactName ?? '',
      email: profile?.contactEmail ?? '',
      phone: profile?.contactPhone ?? '',
      remindersEnabled: profile?.remindersEnabled ?? true,
      receiptEmailEnabled: profile?.receiptEmailEnabled ?? false,
    },
    canEditContact: can(ctx, financeClientProfilePolicy, 'update', { clientId: client.id }),
  };
}
