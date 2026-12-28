import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ClientPage from '@/app/painel/clientes/[ulid]/page';
import FinanceSettingsPage from '@/app/painel/financeiro/configuracoes/page';
import ExportPage from '@/app/painel/financeiro/exportar/page';
import FeePage from '@/app/painel/financeiro/fees/[ulid]/page';
import NewFeePage from '@/app/painel/financeiro/fees/novo/page';
import FeesPage from '@/app/painel/financeiro/fees/page';
import CashflowPage from '@/app/painel/financeiro/fluxo/page';
import MarginPage from '@/app/painel/financeiro/margem/page';
import InvoicesPage from '@/app/painel/financeiro/notas/page';
import NewEntryPage from '@/app/painel/financeiro/novo/page';
import PayablesPage from '@/app/painel/financeiro/pagar/page';
import FinanceSummaryPage from '@/app/painel/financeiro/page';
import ReceivablesPage from '@/app/painel/financeiro/receber/page';
import EntryPage, {
  generateMetadata as entryMetadata,
} from '@/app/painel/financeiro/titulos/[ulid]/page';
import DashboardPage from '@/app/painel/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import {
  financeAccounts,
  financeCategories,
  financeEntries,
  financePayments,
  settings,
} from '@/server/db/schema';
import {
  cancelEntryAction,
  createEntryAction,
  registerPaymentAction,
  saveTaxSettingsAction,
  voidPaymentAction,
} from '@/server/modules/finance/form-actions';
import { RoleName } from '@/shared/enums';
import {
  cashflowTaxUnavailable,
  FINANCE_SCREEN_TEXT as T,
  taxRateMissingText,
  taxSummaryText,
} from '@/shared/finance-screens';
import { FINANCE_EMPTY_STATES, FINANCE_MESSAGES } from '@/shared/finance-view';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceClientProfile,
  createFinanceEntry,
  createFinancePayment,
  createFinanceRecurrence,
  financeCategory,
} from '../../helpers/finance';
import { recifeToday, recifeYesterday } from '../../helpers/finance-core';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/painel/financeiro',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined, push: () => undefined }),
}));
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
  revalidatePath: () => undefined,
}));

/**
 * As telas do Financeiro no painel (ESPEC-FASES-2-4, H.4 e H.7; passos F4-10 e F4-11) renderizadas
 * no servidor com o usuário do cookie, contra o banco real: Resumo (primeira abertura e cartões),
 * A receber com "Parcelas aguardando data", A pagar, o detalhe do título (recebimento, estorno,
 * arquivos, nota, cobranças, histórico), o lançamento, fees, fluxo, margem, notas, exportar,
 * configurações, a seção do cliente e o bloco "Financeiro hoje". Autorização por papel (o gestor
 * cai em A receber, só vê os vinculados, não registra recebimento e recebe 403 no resto; o criador
 * não abre) e a operação pelas funções das Server Actions (lançar com o aviso, receber, estornar,
 * cancelar).
 */

type Element = Parameters<typeof renderToStaticMarkup>[0];

async function markup(element: Promise<unknown>): Promise<string> {
  return renderToStaticMarkup((await element) as Element)
    .replaceAll('<!-- -->', '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

async function httpError(promise: Promise<unknown>): Promise<number | null> {
  try {
    await promise;
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_HTTP_ERROR_FALLBACK;')) {
      return Number(digest.split(';')[1]);
    }
    throw error;
  }
  return null;
}

type Q = Record<string, string>;
const query = (q: Q = {}) => Promise.resolve(q);
const page = (Component: (props: { searchParams: Promise<Q> }) => Promise<unknown>, q: Q = {}) =>
  Component({ searchParams: query(q) });
const entry = (ulid: string, q: Q = {}) =>
  EntryPage({ params: Promise.resolve({ ulid }), searchParams: query(q) });

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

const MISSING_ULID = '01JZZZZZZZZZZZZZZZZZZZZZZZ';

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('telas do Financeiro', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('owner, primeira abertura: "Seu financeiro começa aqui.", categorias-modelo criadas e saldo "indisponível"', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    expect(await getDb().select().from(financeCategories)).toHaveLength(0);
    const html = await markup(page(FinanceSummaryPage));
    expect(html).toContain(FINANCE_EMPTY_STATES.firstRunTitle);
    expect(html).toContain(T.registerAccount);
    expect(html).toContain(T.configurePix);
    expect(html).toContain('indisponível');
    expect(html).toContain(T.informBalances);
    // Abas (Exportar e Configurações no fim) e a aba atual marcada.
    for (const label of [
      'Resumo',
      'A receber',
      'A pagar',
      'Fee mensal',
      'Fluxo',
      'Margem',
      'Notas',
      'Exportar',
      'Configurações',
    ]) {
      expect(html).toContain(`>${label}</a>`);
    }
    expect(html).toMatch(/aria-current="page"[^>]*>Resumo</);
    expect((await getDb().select().from(financeCategories)).length).toBeGreaterThan(5);
  });

  it('owner que começa por Configurações › Financeiro (conta já cadastrada, Resumo sem "primeira abertura"): configurações, Novo fee mensal e Novo a receber trazem as categorias-modelo; o gestor não grava nada (achado do e2e F4-13)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Clínica Fee' });
    await createFinanceAccount({ name: 'Banco PJ' });
    expect(await getDb().select().from(financeCategories)).toHaveLength(0);

    // O gestor abre A receber e não cria nada (ele não lança).
    const manager = await createUser({ role: RoleName.Gestor });
    await signIn(manager.id);
    await markup(page(ReceivablesPage));
    expect(await getDb().select().from(financeCategories)).toHaveLength(0);

    await signIn(owner.id);
    const settings = await markup(page(FinanceSettingsPage));
    expect(settings).toContain('Fee mensal');
    expect(settings).toContain('Produção de fotos');
    const created = (await getDb().select().from(financeCategories)).length;
    expect(created).toBeGreaterThan(5);

    const fee = await markup(page(NewFeePage, { cliente: client.ulid }));
    expect(fee).toContain('data-testid="fee-form"');
    expect(fee).toMatch(/<option value="[0-9A-Z]{26}"[^>]*>Fee mensal<\/option>/);

    const receivable = await markup(page(NewEntryPage, { tipo: 'receber' }));
    expect(receivable).not.toContain(T.noCategoriesYet);
    expect(receivable).toContain('Produção de fotos');

    // Idempotente: abrir de novo não cria outra leva; um modelo arquivado conta como existente.
    await getDb()
      .update(financeCategories)
      .set({ archivedAt: new Date() })
      .where(eq(financeCategories.systemKey, 'producao_foto'));
    await markup(page(FinanceSummaryPage));
    await markup(page(NewFeePage));
    expect(await getDb().select().from(financeCategories)).toHaveLength(created);
  });

  it('owner: Resumo com vencidos (REC RED com texto), A receber com Cobrar e Registrar recebimento, parcelas aguardando data vazias', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Padaria Sol' });
    await createFinanceEntry({
      clientId: client.id,
      dueOn: recifeYesterday(),
      description: 'Fee de dezembro',
    });
    await signIn(owner.id);

    const summary = await markup(page(FinanceSummaryPage));
    expect(summary).not.toContain(FINANCE_EMPTY_STATES.firstRunTitle);
    expect(summary).toContain('Padaria Sol');
    expect(summary).toContain('Fee de dezembro');
    expect(summary).toContain('venceu ontem');
    expect(summary).toContain('text-brand-700');
    expect(summary).toContain('1 cliente');

    const receivables = await markup(page(ReceivablesPage));
    expect(receivables).toContain('Padaria Sol');
    expect(receivables).toContain(T.collect);
    expect(receivables).toContain(T.registerReceipt);
    expect(receivables).toContain(T.pendingTitle);
    expect(receivables).toContain(FINANCE_EMPTY_STATES.pendingInstallments);
    expect(receivables).toContain(T.newReceivable);

    const filtered = await markup(page(ReceivablesPage, { situacao: 'pagos' }));
    expect(filtered).toContain(T.filteredEmpty);
  });

  it('owner: A pagar vazio diz o próximo passo; novo a receber e a pagar abrem o formulário com as categorias da direção', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await createClient({ name: 'Clínica Mar' });
    await signIn(owner.id);
    await financeCategory('producao_foto');
    await financeCategory('freelancer');

    const payables = await markup(page(PayablesPage));
    expect(payables).toContain(FINANCE_EMPTY_STATES.payables);
    expect(payables).toContain(T.newPayable);

    const receivable = await markup(page(NewEntryPage, { tipo: 'receber' }));
    expect(receivable).toContain('data-testid="entry-form"');
    expect(receivable).toContain('Clínica Mar');
    expect(receivable).toContain(T.clientVisibleField);
    expect(receivable).toContain('Criar lançamento');
    expect(receivable).toContain('noValidate');

    const payable = await markup(page(NewEntryPage, { tipo: 'pagar' }));
    expect(payable).toContain(T.payableClientHint);
    expect(payable).not.toContain(T.clientVisibleField);
  });

  it('owner: detalhe do título com recebimento, estorno, arquivos, nota, cobranças, edição e histórico; inexistente → 404', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Estúdio Mar' });
    await createFinanceClientProfile({ clientId: client.id, contactEmail: 'fin@mar.test' });
    const account = await createFinanceAccount({ name: 'Itaú PJ' });
    const row = await createFinanceEntry({ clientId: client.id });
    await signIn(owner.id);

    const html = await markup(entry(row.ulid));
    expect(html).toContain('Gestão de redes — jan/2027');
    expect(html).toContain('data-testid="payment-form"');
    expect(html).toContain('Itaú PJ');
    expect(html).toContain('name="idempotencyKey"');
    expect(html).toContain('R$&nbsp;1.500,00'.replace('&nbsp;', '\u00a0'));
    expect(html).toContain(T.noPayments);
    expect(html).toContain(T.noFiles);
    expect(html).toContain(T.upload);
    expect(html).toContain(T.invoiceNone);
    expect(html).toContain(T.waiveInvoice);
    expect(html).toContain(T.collect);
    expect(html).toContain(T.cancelEntry);
    expect(html).toContain(T.editTitle);
    expect(html).toContain(T.historyTitle);
    expect(account.ulid).toBeTruthy();

    expect(await httpError(entry(MISSING_ULID))).toBe(404);
    const meta = await entryMetadata({ params: Promise.resolve({ ulid: row.ulid }) });
    expect(meta.title).toBe(`Financeiro · ${row.code}`);
  });

  it('gestor: Financeiro abre em A receber, só os vinculados, cobra mas não registra; o resto → 403', async () => {
    const mine = await createClient({ name: 'Cliente do Gestor' });
    const other = await createClient({ name: 'Cliente de Outro' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
    const myEntry = await createFinanceEntry({ clientId: mine.id, description: 'Fee do gestor' });
    const otherEntry = await createFinanceEntry({ clientId: other.id, description: 'Fee alheio' });
    await signIn(gestor.id);

    await expectRedirect(page(FinanceSummaryPage), '/painel/financeiro/receber');
    const list = await markup(page(ReceivablesPage));
    expect(list).toContain('Fee do gestor');
    expect(list).not.toContain('Fee alheio');
    expect(list).toContain(T.collect);
    expect(list).not.toContain(T.registerReceipt);
    expect(list).not.toContain(T.newReceivable);
    // Sem abas: o gestor só vê A receber.
    expect(list).not.toContain('data-testid="finance-tabs"');

    const detail = await markup(entry(myEntry.ulid));
    expect(detail).toContain(FINANCE_MESSAGES.managerCannotRegister);
    expect(detail).not.toContain('data-testid="payment-form"');
    expect(detail).toContain(T.collect);
    expect(await httpError(entry(otherEntry.ulid))).toBe(403);

    for (const Component of [
      PayablesPage,
      FeesPage,
      CashflowPage,
      MarginPage,
      InvoicesPage,
      FinanceSettingsPage,
    ]) {
      expect(await httpError(page(Component))).toBe(403);
    }
    expect(await httpError(ExportPage())).toBe(403);
    expect(await httpError(page(NewEntryPage, { tipo: 'receber' }))).toBe(403);
  });

  it('criador: nenhuma tela do Financeiro abre (403)', async () => {
    const criador = await createUser({ role: RoleName.Criador });
    await signIn(criador.id);
    expect(await httpError(page(FinanceSummaryPage))).toBe(403);
    expect(await httpError(page(ReceivablesPage))).toBe(403);
  });

  it('fees, fluxo, margem, notas, exportar e configurações (owner e admin)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    const client = await createClient({ name: 'Clínica Sorriso' });
    const { recurrence: fee } = await createFinanceRecurrence({ clientId: client.id });
    const paid = await createFinanceEntry({
      clientId: client.id,
      status: 'paid',
      paidCents: 150_000,
      paidOn: recifeYesterday(),
    });
    await signIn(owner.id);

    const fees = await markup(page(FeesPage));
    expect(fees).toContain('Clínica Sorriso');
    expect(fees).toContain(T.newFee);
    const feeHtml = await markup(
      FeePage({ params: Promise.resolve({ ulid: fee.ulid }), searchParams: query() }),
    );
    expect(feeHtml).toContain(T.feeAmounts);
    expect(feeHtml).toContain(T.end);
    const newFee = await markup(page(NewFeePage, { cliente: client.ulid }));
    expect(newFee).toContain('data-testid="fee-form"');
    expect(newFee).toContain(T.feeCreate);

    const cashflow = await markup(page(CashflowPage));
    expect(cashflow).toContain(T.realizedTitle);
    expect(cashflow).toContain(FINANCE_EMPTY_STATES.cashflowNoBalance);
    expect(cashflow).toContain(T.simulationTitle);

    const margin = await markup(page(MarginPage));
    expect(margin).toContain(T.marginTitle);

    const invoices = await markup(page(InvoicesPage, { cliente: client.ulid }));
    expect(invoices).toContain(T.withoutInvoiceTitle);
    expect(invoices).toContain(paid.code as string);
    expect(invoices).toContain(T.openEmissor);
    expect(invoices).toContain('data-testid="invoice-form"');
    expect(invoices).toContain(T.noInvoicesYet);

    const exportHtml = await markup(ExportPage());
    expect(exportHtml).toContain('action="/api/financeiro/exportar"');

    const settings = await markup(page(FinanceSettingsPage));
    expect(settings).toContain(T.accountsEmpty);
    expect(settings).toContain('data-testid="pix-form"');
    expect(settings).toContain('data-testid="tax-form"');

    await signIn(admin.id);
    const adminSettings = await markup(page(FinanceSettingsPage));
    expect(adminSettings).not.toContain('data-testid="pix-form"');
    expect(adminSettings).toContain(T.pixOnlyOwner);
    expect(adminSettings).toContain('data-testid="account-form"');
  });

  it('seção Financeiro do cliente e bloco "Financeiro hoje" no painel (só finance.view)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Padaria Sol' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await createFinanceEntry({
      clientId: client.id,
      dueOn: recifeToday(),
      description: 'Vence hoje',
    });
    await createFinanceEntry({
      clientId: client.id,
      dueOn: recifeYesterday(),
      description: 'Já venceu',
    });
    await signIn(owner.id);

    const clientHtml = await markup(
      ClientPage({ params: Promise.resolve({ ulid: client.ulid }), searchParams: query() }),
    );
    expect(clientHtml).toContain('data-testid="client-finance"');
    expect(clientHtml).toContain(T.clientCardTitle);
    expect(clientHtml).toContain(T.newFee);
    expect(clientHtml).toContain(FINANCE_MESSAGES.noChargeContact);
    expect(clientHtml).toContain('data-testid="charge-profile-form"');

    const dashboard = await markup(DashboardPage());
    expect(dashboard).toContain(T.dashboardTitle);
    expect(dashboard).toContain(`${T.dashboardDueToday} (1)`);
    expect(dashboard).toContain(`${T.dashboardOverdue} (1)`);
    expect(dashboard).not.toContain('Atrasados (1)');

    await signIn(gestor.id);
    const gestorDashboard = await markup(DashboardPage());
    expect(gestorDashboard).not.toContain(T.dashboardTitle);
    const gestorClient = await markup(
      ClientPage({ params: Promise.resolve({ ulid: client.ulid }), searchParams: query() }),
    );
    expect(gestorClient).toContain('data-testid="client-finance"');
    expect(gestorClient).not.toContain(T.newFee);
  });

  it('operação pelas Server Actions: lançar (aviso exato no retorno), receber (idempotente), estornar e cancelar', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Clínica Mar' });
    const account = await createFinanceAccount({ name: 'Itaú PJ' });
    const category = await financeCategory('producao_foto');
    await signIn(owner.id);

    const created = await createEntryAction(
      form({
        direction: 'receivable',
        clientUlid: client.ulid,
        categoryUlid: category.ulid,
        description: 'Ensaio de fotos',
        amount: '1.200,00',
        competence: recifeToday().slice(0, 7),
        firstDueOn: recifeToday(),
        installments: '3',
        downPaymentPercent: '',
        interval: 'monthly',
        clientVisible: 'on',
      }),
    );
    expect(created.ok).toBe(true);
    expect(created.ok && created.message).toBe('3 parcelas criadas.');
    const redirectTo = created.ok ? (created.redirectTo ?? '') : '';
    expect(redirectTo).toMatch(/^\/painel\/financeiro\/receber\?retorno=/);
    const retorno = new URL(redirectTo, 'http://x').searchParams.get('retorno') ?? '';
    const listHtml = await markup(page(ReceivablesPage, { retorno }));
    expect(listHtml).toContain('3 parcelas criadas.');
    expect(listHtml).toContain('Parcela 1 de 3');

    const [first] = await getDb()
      .select()
      .from(financeEntries)
      .where(eq(financeEntries.installmentNumber, 1));
    if (first === undefined) throw new Error('parcela não criada');
    const key = randomUUID();
    const values = {
      idempotencyKey: key,
      expectedPaidCents: '0',
      cash: '400,00',
      paidOn: recifeToday(),
      accountUlid: account.ulid,
      method: 'pix',
    };
    const paid = await registerPaymentAction(first.ulid, form(values));
    expect(paid.ok && paid.message).toBe(FINANCE_MESSAGES.paymentRecorded(40_000));
    const again = await registerPaymentAction(first.ulid, form(values));
    expect(again.ok && again.message).toBe(FINANCE_MESSAGES.alreadyRecorded);
    expect(await getDb().select().from(financePayments)).toHaveLength(1);

    const shown = await markup(entry(first.ulid));
    expect(shown).toContain(T.void);
    const paymentUlid = paid.ok ? (paid.data?.paymentUlid ?? '') : '';
    const blank = await voidPaymentAction(paymentUlid, form({ reason: '' }));
    expect(blank.ok).toBe(false);
    expect(!blank.ok && blank.errors.reason?.[0]).toBe(FINANCE_MESSAGES.reasonRequired);
    const voided = await voidPaymentAction(paymentUlid, form({ reason: 'Registrado por engano' }));
    expect(voided.ok).toBe(true);
    const [reopened] = await getDb()
      .select()
      .from(financeEntries)
      .where(eq(financeEntries.id, first.id));
    expect(reopened?.status).toBe('open');

    const canceled = await cancelEntryAction(
      first.ulid,
      reopened?.lockVersion ?? 0,
      form({ reason: 'Cliente desistiu do ensaio' }),
    );
    expect(canceled.ok).toBe(true);
    const detail = await markup(entry(first.ulid));
    expect(detail).toContain(T.reopenEntry);
    expect(detail).not.toContain('data-testid="payment-form"');
  });
});

/**
 * Simples Nacional e Sicoob nas telas (ESPEC-FASE-5, D-D6 a D-D10 e D-D12; decisão 8 do dono):
 * Configurações › Imposto com o regime (Simples por padrão), a alíquota em branco dizendo o próximo
 * passo e o resumo só de leitura do admin; o fluxo dizendo que a provisão do DAS está indisponível
 * (com "Informar a alíquota" para o owner e o recado para o admin) ou mostrando "DAS de …"; a
 * primeira conta já com o Sicoob (só com a base sem nenhuma conta, nem arquivada); o CNPJ formatado
 * em "Dados para copiar"; a Server Action do imposto recusando o admin (403).
 */
describe('Simples Nacional e Sicoob (Fase 5)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  async function setTax(value: Record<string, unknown>) {
    await getDb().insert(settings).values({ key: 'finance.tax', value, clientId: null });
  }

  function provisionsOf(html: string): string {
    const start = html.indexOf('data-testid="cashflow-tax-provisions"');
    return start < 0 ? '' : html.slice(start, html.indexOf('</ul>', start));
  }

  /** Conta da empresa com o saldo de ontem (a projeção sai) e um recebimento de hoje (base do DAS). */
  async function cashflowScenario() {
    const account = await createFinanceAccount({
      name: 'Conta PJ',
      openingBalanceCents: 1_000_000,
      openingBalanceOn: recifeYesterday(),
    });
    const client = await createClient({ name: 'Clínica Base' });
    const entry = await createFinanceEntry({ clientId: client.id, amountCents: 500_000 });
    await createFinancePayment({ entry, account, columns: { paidOn: recifeToday() } });
  }

  it('primeira conta: "Cadastrar conta" já vem com o Sicoob (nome e banco), sem agência nem número', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const html = await markup(page(FinanceSettingsPage));
    expect(html).toContain(T.accountsEmpty);
    expect(html).toContain(T.firstAccountHint);
    expect(html).toMatch(/name="name"[^>]*value="Sicoob PJ"/);
    expect(html).toMatch(/name="bankName"[^>]*value="Sicoob"/);
    expect(html).toMatch(/<option value="bank" selected="">Conta bancária<\/option>/);
    const accountForm = html.slice(
      html.indexOf('data-testid="account-form"'),
      html.indexOf('data-testid="settings-categories"'),
    );
    expect(accountForm).not.toMatch(/ag[eê]ncia|n[uú]mero da conta/i);
  });

  it('com qualquer conta (mesmo arquivada) não há sugestão, e a conta que existe não muda', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const archived = await createFinanceAccount({
      name: 'Banco Antigo',
      bankName: null,
      archivedAt: new Date(),
    });
    await signIn(owner.id);
    const html = await markup(page(FinanceSettingsPage));
    expect(html).not.toContain(T.firstAccountHint);
    expect(html).not.toContain('value="Sicoob PJ"');
    const [row] = await getDb()
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.id, archived.id));
    expect(row).toMatchObject({ name: 'Banco Antigo', bankName: null });
    expect(await getDb().select().from(financeAccounts)).toHaveLength(1);
  });

  it('Imposto (owner): "Regime tributário" com Simples escolhido, alíquota em branco com o próximo passo', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const html = await markup(page(FinanceSettingsPage));
    expect(html).toContain('data-testid="tax-form"');
    expect(html).toContain(T.taxRegimeField);
    expect(html).toMatch(/<option value="simples_nacional" selected="">Simples Nacional<\/option>/);
    expect(html).toContain('<option value="outro">Outro regime</option>');
    expect(html).toContain(taxRateMissingText('simples_nacional'));
    expect(html).toContain('O DAS vence no dia');
    expect(html).toContain('Anexo III ou no V, conforme o Fator R');
    expect(html).toMatch(/name="effectiveRate"[^>]*value=""/);

    await setTax({ effectiveRateBps: 1234, dasDueDay: 20, regime: 'outro' });
    const other = await markup(page(FinanceSettingsPage));
    expect(other).toMatch(/<option value="outro" selected="">Outro regime<\/option>/);
    expect(other).toContain('O imposto vence no dia');
    expect(other).toMatch(/name="effectiveRate"[^>]*value="12,34"/);
    expect(other).not.toContain('data-testid="tax-rate-missing"');
  });

  it('Imposto (admin): só leitura com regime, "não informada" e o dia; nada de formulário', async () => {
    const admin = await createUser({ role: RoleName.Admin });
    await signIn(admin.id);
    const html = await markup(page(FinanceSettingsPage));
    expect(html).not.toContain('data-testid="tax-form"');
    expect(html).toContain(
      taxSummaryText({ regime: 'simples_nacional', effectiveRateBps: null, dasDueDay: 20 }),
    );
    expect(html).toContain(T.taxOnlyOwner);
  });

  it('Fluxo sem alíquota: provisão do DAS indisponível; o owner tem "Informar a alíquota", o admin o recado', async () => {
    await cashflowScenario();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const html = await markup(page(CashflowPage, { horizonte: '60' }));
    expect(html).toContain(cashflowTaxUnavailable('simples_nacional'));
    expect(html).toContain('href="/painel/financeiro/configuracoes#imposto"');
    expect(html).toContain(T.informTaxRate);
    expect(html).not.toContain('data-testid="cashflow-tax-provisions"');
    expect(html).not.toMatch(/DAS de /);

    const admin = await createUser({ role: RoleName.Admin });
    await signIn(admin.id);
    const adminHtml = await markup(page(CashflowPage, { horizonte: '60' }));
    expect(adminHtml).toContain(cashflowTaxUnavailable('simples_nacional'));
    expect(adminHtml).toContain(T.taxAskOwner);
    expect(adminHtml).not.toContain(T.informTaxRate);
  });

  it('Fluxo com alíquota: "DAS de …" no Simples, "Imposto de …" em outro regime; sem o aviso', async () => {
    await cashflowScenario();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    await setTax({ effectiveRateBps: 600, dasDueDay: 20, regime: 'simples_nacional' });
    const html = await markup(page(CashflowPage, { horizonte: '60' }));
    expect(html).not.toContain('data-testid="cashflow-tax-unavailable"');
    expect(html).toContain('data-testid="cashflow-tax-provisions"');
    // 6% sobre o recebimento de R$ 5.000,00 de hoje: R$ 300,00 no mês seguinte.
    expect(provisionsOf(html)).toMatch(
      /DAS de [a-z]{3}\/\d{4} em \d{2}\/\d{2}\/\d{4}(<!-- -->)?: <span[^>]*>R\$\s300,00<\/span>/,
    );
    expect(html).toMatch(/· DAS R\$\s300,00/);

    await getDb()
      .update(settings)
      .set({ value: { effectiveRateBps: 600, dasDueDay: 20, regime: 'outro' } });
    const other = await markup(page(CashflowPage, { horizonte: '60' }));
    expect(provisionsOf(other)).toMatch(
      /Imposto de [a-z]{3}\/\d{4} em \d{2}\/\d{2}\/\d{4}(<!-- -->)?: <span/,
    );
    expect(other).toMatch(/· Imposto R\$\s300,00/);
    expect(other).not.toMatch(/DAS de /);
  });

  it('"Dados para copiar" da nota: CNPJ formatado; valor antigo que não fecha sai como está', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const valid = await createClient({ name: 'Clínica CNPJ', document: '11222333000181' });
    await createFinanceEntry({
      clientId: valid.id,
      status: 'paid',
      paidCents: 150_000,
      paidOn: recifeYesterday(),
    });
    const legacy = await createClient({ name: 'Clínica Antiga', document: 'abc-123' });
    await createFinanceEntry({
      clientId: legacy.id,
      status: 'paid',
      paidCents: 150_000,
      paidOn: recifeYesterday(),
    });
    const person = await createClient({ name: 'Dra. Ana', document: '52998224725' });
    await createFinanceEntry({
      clientId: person.id,
      status: 'paid',
      paidCents: 150_000,
      paidOn: recifeYesterday(),
    });
    await signIn(owner.id);
    const copyBlock = (html: string) => {
      const start = html.indexOf(T.copyData);
      expect(start).toBeGreaterThan(-1);
      return html.slice(start, html.indexOf('</details>', start));
    };
    const html = copyBlock(await markup(page(InvoicesPage, { cliente: valid.ulid })));
    expect(html).toContain('11.222.333/0001-81');
    expect(html).not.toContain('11222333000181');
    // Rótulo e tipo de pessoa pelo documento (D-D12, ligado na tela de notas pela integração da onda 3a).
    expect(html).toContain('>CNPJ</span>');
    expect(html).not.toContain(T.copyDocumentFallbackLabel);
    expect(html).toContain(T.copyPersonKind);
    expect(html).toContain('Pessoa jurídica');
    expect(html).not.toContain(T.copyDocumentInvalid);

    const personHtml = copyBlock(await markup(page(InvoicesPage, { cliente: person.ulid })));
    expect(personHtml).toContain('529.982.247-25');
    expect(personHtml).toContain('>CPF</span>');
    expect(personHtml).toContain('Pessoa física');
    expect(personHtml).not.toContain(T.copyDocumentInvalid);

    const legacyHtml = copyBlock(await markup(page(InvoicesPage, { cliente: legacy.ulid })));
    expect(legacyHtml).toContain('abc-123');
    // Valor antigo que não fecha: rótulo genérico, sem tipo de pessoa e com o aviso do que fazer.
    expect(legacyHtml).toContain(`>${T.copyDocumentFallbackLabel}</span>`);
    expect(legacyHtml).not.toContain(T.copyPersonKind);
    expect(legacyHtml).toContain(T.copyDocumentInvalid);
  });

  it('Server Action do imposto: o admin recebe 403 e nada é salvo; o owner salva com a mensagem certa', async () => {
    const admin = await createUser({ role: RoleName.Admin });
    await signIn(admin.id);
    const denied = await saveTaxSettingsAction(
      form({ regime: 'outro', effectiveRate: '', dasDueDay: '20' }),
    );
    expect(denied.ok).toBe(false);
    expect(!denied.ok && denied.status).toBe(403);
    expect(await getDb().select().from(settings)).toEqual([]);

    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const saved = await saveTaxSettingsAction(
      form({ regime: 'simples_nacional', effectiveRate: '', dasDueDay: '20' }),
    );
    expect(saved.ok && saved.message).toBe(FINANCE_CORE_MESSAGES.taxSavedWithoutRate('DAS'));
    const forged = await saveTaxSettingsAction(form({ regime: 'mei', effectiveRate: '6' }));
    expect(forged.ok).toBe(false);
    expect(!forged.ok && forged.status).toBe(422);
    expect(!forged.ok && forged.errors.regime?.[0]).toBe(FINANCE_MESSAGES.invalidChoice);
  });
});
