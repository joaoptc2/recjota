import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as exportRoute } from '@/app/api/financeiro/exportar/route';
import { ForbiddenError, ValidationError } from '@/server/lib/errors';
import { CLI_FINANCE_EXPORT_USAGE, type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { exportFinanceCsv } from '@/server/modules/finance/export';
import { EXPORT_ERROR_TEXT } from '@/server/modules/finance/export-request';
import { RoleName } from '@/shared/enums';
import { FINANCE_ROUTES } from '@/shared/finance-view';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import {
  FINANCE_CSV_ENTRIES_HEADER,
  FINANCE_CSV_MOVEMENTS_HEADER,
} from '@/shared/rules/finance-export';
import { CSV_BOM } from '@/shared/rules/metrics';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceEntry,
  createFinanceInvoice,
  createFinancePayment,
} from '../../helpers/finance';
import { expectRejects } from '../../helpers/finance-core';
import { captureLogger } from '../../helpers/log-capture';
import { signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * CSV para o contador (ESPEC-FASES-2-4, H.1 E10, H.7 e H.8; passo F4-7): movimentos pela data do
 * crédito e títulos pela competência; BOM, `;`, vírgula decimal, datas DD/MM/AAAA e nenhuma
 * fórmula executável. Da agência inteira (owner e admin); o gestor recebe 403. Pela rota
 * `/api/financeiro/exportar` e pela CLI `finance:export`.
 */

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

const JANUARY = { de: '2027-01-01', ate: '2027-01-31' } as const;

function lines(content: string): string[] {
  expect(content.startsWith(CSV_BOM)).toBe(true);
  return content.slice(CSV_BOM.length).split('\n').slice(0, -1);
}

function header(columns: readonly string[]): string {
  return columns.map((cell) => (/[ ;"]/.test(cell) ? `"${cell}"` : cell)).join(';');
}

/**
 * Janeiro: um recebimento do cliente "=Clínica" (descrição com fórmula) com nota emitida, um
 * pagamento ao favorecido "@fornecedor", um recebimento estornado (fora) e um de dezembro (fora).
 * Títulos: os dois de janeiro, um cancelado com observação, um de fevereiro (fora) e o de
 * dezembro (fora).
 */
async function scenario() {
  const client = await createClient({ name: '=Clínica' });
  const account = await createFinanceAccount({ name: 'Itaú PJ' });
  const invoice = await createFinanceInvoice({ clientId: client.id, number: '777' });
  const received = await createFinanceEntry({
    clientId: client.id,
    description: '=SOMA(A1:A9)',
    amountCents: 150_000,
    invoiceId: invoice.id,
  });
  await createFinancePayment({
    entry: received,
    account,
    principalCents: 150_000,
    columns: { paidOn: '2027-01-05', chargesCents: 1_234, cashCents: 151_234 },
  });
  const bill = await createFinanceEntry({
    direction: 'payable',
    counterpartyName: '@fornecedor',
    description: 'Diária do fotógrafo',
    amountCents: 80_000,
  });
  await createFinancePayment({
    entry: bill,
    account,
    columns: { paidOn: '2027-01-06', method: 'transfer' },
  });
  const voided = await createFinanceEntry({ clientId: client.id, amountCents: 50_000 });
  await createFinancePayment({
    entry: voided,
    account,
    settle: false,
    columns: { paidOn: '2027-01-07', voidedAt: new Date(), voidReason: 'Lançado em dobro' },
  });
  const december = await createFinanceEntry({
    clientId: client.id,
    competence: '2026-12-01',
    dueOn: '2026-12-10',
  });
  await createFinancePayment({ entry: december, account, columns: { paidOn: '2026-12-10' } });
  await createFinanceEntry({
    clientId: client.id,
    description: 'Cancelado',
    status: 'canceled',
    canceledAt: new Date('2027-01-15T02:30:00.000Z'),
    cancelReason: '+desistiu',
    notes: 'linha 1\nlinha 2',
  });
  await createFinanceEntry({ clientId: client.id, competence: '2027-02-01', dueOn: '2027-02-10' });
  return { client, invoice };
}

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

describe('movimentos (regime de caixa)', () => {
  it('BOM, cabeçalho, `;`, vírgula decimal, datas DD/MM/AAAA; fórmula neutralizada; estornado e fora do período ficam fora', async () => {
    await scenario();
    const file = await exportFinanceCsv(await owner(), { ...JANUARY, tipo: 'movimentos' });
    expect(file.kind).toBe('movimentos');
    expect(file.filename).toBe('financeiro-movimentos-2027-01-01-a-2027-01-31.csv');
    expect(file.rows).toBe(2);
    const [head, first, second, ...rest] = lines(file.content);
    expect(head).toBe(header(FINANCE_CSV_MOVEMENTS_HEADER));
    expect(rest).toEqual([]);
    expect(first).toBe(
      `05/01/2027;Entrada;"Produção de fotos";Receita;'=SOMA(A1:A9);'=Clínica;${first?.split(';')[6]};"Itaú PJ";Pix;1500,00;12,34;0,00;1512,34;01/2027;777`,
    );
    expect(first?.split(';')[6]).toMatch(/^2026\/\d+$/);
    expect(second).toBe(
      `06/01/2027;Saída;Freelancer;Despesa;"Diária do fotógrafo";'@fornecedor;;"Itaú PJ";Transferência;800,00;0,00;0,00;800,00;01/2027;`,
    );
  });

  it('nota cancelada não aparece como número de nota', async () => {
    const { invoice } = await scenario();
    const { getDb } = await import('@/server/db/client');
    const { financeInvoices } = await import('@/server/db/schema');
    const { eq } = await import('drizzle-orm');
    await getDb()
      .update(financeInvoices)
      .set({ status: 'canceled', canceledAt: new Date(), cancelReason: 'Valor errado' })
      .where(eq(financeInvoices.id, invoice.id));
    const file = await exportFinanceCsv(await owner(), { ...JANUARY, tipo: 'movimentos' });
    expect(lines(file.content)[1]?.endsWith(';01/2027;')).toBe(true);
  });

  it('período sem movimento: só o cabeçalho', async () => {
    const file = await exportFinanceCsv(await owner(), { ...JANUARY, tipo: 'movimentos' });
    expect(file.rows).toBe(0);
    expect(lines(file.content)).toEqual([header(FINANCE_CSV_MOVEMENTS_HEADER)]);
  });
});

describe('títulos (pela competência)', () => {
  it('cancelados inclusive, com a data do cancelamento em Recife e a observação entre aspas', async () => {
    await scenario();
    const file = await exportFinanceCsv(await owner(), { ...JANUARY, tipo: 'titulos' });
    expect(file.kind).toBe('titulos');
    expect(file.filename).toBe('financeiro-titulos-2027-01-01-a-2027-01-31.csv');
    // Janeiro: recebido, pago, estornado (em aberto) e cancelado; fevereiro e dezembro fora.
    expect(file.rows).toBe(4);
    const content = file.content;
    expect(lines(content)[0]).toBe(header(FINANCE_CSV_ENTRIES_HEADER));
    expect(content).toContain(';"A receber";Cancelado;');
    // 15/01 02:30 UTC = 14/01 23:30 em Recife.
    expect(content).toContain(';14/01/2027;\'+desistiu;"linha 1\nlinha 2"\n');
    expect(content).toContain("'=SOMA(A1:A9)");
    expect(content).toContain(';"A pagar";Pago;\'@fornecedor;Freelancer;');
    expect(content).not.toContain('02/2027');
    expect(content).not.toContain('12/2026');
  });
});

describe('entrada e acesso', () => {
  it('período inválido, maior que 5 anos ou tipo desconhecido: 422 com o texto do período', async () => {
    const ctx = await owner();
    const inverted = await expectRejects(
      exportFinanceCsv(ctx, { de: '2027-02-01', ate: '2027-01-01', tipo: 'movimentos' }),
      ValidationError,
    );
    expect(inverted.fieldErrors.de).toEqual([FINANCE_MESSAGES.exportRange]);
    await expectRejects(
      exportFinanceCsv(ctx, { de: '2020-01-01', ate: '2026-01-02', tipo: 'titulos' }),
      ValidationError,
    );
    await expectRejects(exportFinanceCsv(ctx, { ...JANUARY, tipo: 'planilha' }), ValidationError);
    // 30/02 não existe: erro do campo (antes, a conta do período lançava e virava 500).
    const impossible = await expectRejects(
      exportFinanceCsv(ctx, { de: '2027-02-30', ate: '2027-03-01', tipo: 'titulos' }),
      ValidationError,
    );
    expect(impossible.fieldErrors.de).toEqual([FINANCE_MESSAGES.invalidDate]);
  });

  it('gestor (mesmo vinculado), criador e cliente: 403; admin exporta', async () => {
    const { client } = await scenario();
    for (const role of [RoleName.Gestor, RoleName.Criador, RoleName.ClientAdmin]) {
      const ctx = await contextFor(await createUser({ role, clients: [client] }));
      await expectRejects(
        exportFinanceCsv(ctx, { ...JANUARY, tipo: 'movimentos' }),
        ForbiddenError,
      );
    }
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    expect((await exportFinanceCsv(admin, { ...JANUARY, tipo: 'movimentos' })).rows).toBe(2);
  });
});

describe('rota /api/financeiro/exportar', () => {
  const url = (query: string) => new Request(`http://localhost/api/financeiro/exportar?${query}`);

  it('owner: CSV para baixar, sem cache, com o nome do arquivo', async () => {
    await scenario();
    const person = await createUser({ role: RoleName.Owner });
    await signIn(person.id);
    const response = await exportRoute(url('de=2027-01-01&ate=2027-01-31&tipo=movimentos'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=UTF-8');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-disposition')).toContain(
      'financeiro-movimentos-2027-01-01-a-2027-01-31.csv',
    );
    const body = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
    expect(body.startsWith(CSV_BOM)).toBe(true);
    expect(body).toContain("'=SOMA(A1:A9)");
  });

  it('sem sessão: vai para o login e volta para cá depois', async () => {
    const response = await exportRoute(url('de=2027-01-01&ate=2027-01-31&tipo=titulos'));
    expect(response.status).toBe(302);
    const location = response.headers.get('location') ?? '';
    expect(location.startsWith('/entrar')).toBe(true);
    expect(decodeURIComponent(location)).toContain(
      '/api/financeiro/exportar?de=2027-01-01&ate=2027-01-31&tipo=titulos',
    );
  });

  it('usuário do cliente vai para o portal (nunca vê tela técnica)', async () => {
    const client = await createClient();
    const person = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(person.id);
    const response = await exportRoute(url('de=2027-01-01&ate=2027-01-31&tipo=titulos'));
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/portal');
  });

  it('gestor: página 403 própria; período inválido: página 422 com o que fazer e o botão de volta', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const denied = await exportRoute(url('de=2027-01-01&ate=2027-01-31&tipo=titulos'));
    expect(denied.status).toBe(403);
    expect(denied.headers.get('content-type')).toContain('text/html');
    expect(await denied.text()).toContain('Você não tem acesso a isto');

    resetFakeRequest();
    const person = await createUser({ role: RoleName.Owner });
    await signIn(person.id);
    const invalid = await exportRoute(url('de=2027-02-01&ate=2027-01-01&tipo=titulos'));
    expect(invalid.status).toBe(422);
    const html = await invalid.text();
    expect(html).toContain(EXPORT_ERROR_TEXT.invalidHeading);
    expect(html).toContain(FINANCE_MESSAGES.exportRange);
    expect(html).toContain(EXPORT_ERROR_TEXT.backLabel);
    expect(html).toContain(`href="${FINANCE_ROUTES.export}"`);
    const missing = await exportRoute(url(''));
    expect(missing.status).toBe(422);
  });
});

describe('CLI finance:export', () => {
  function cli() {
    const out: string[] = [];
    const err: string[] = [];
    const log = captureLogger();
    return {
      out,
      err,
      run: (...argv: string[]) =>
        runCli(
          argv,
          { out: (t) => out.push(t), err: (t) => err.push(t), ask: null } satisfies CliIo,
          { now: () => new Date('2027-02-01T12:00:00.000Z'), logger: log.logger },
        ),
    };
  }

  it('o CSV vai para a saída (o mesmo da tela) e o resumo para o stderr', async () => {
    await scenario();
    const run = cli();
    const code = await run.run(
      'finance:export',
      '--de=2027-01-01',
      '--ate=2027-01-31',
      '--tipo=movimentos',
    );
    expect(code).toBe(EXIT.ok);
    const expected = (await exportFinanceCsv(await owner(), { ...JANUARY, tipo: 'movimentos' }))
      .content;
    expect(`${run.out.join('\n')}\n`).toBe(expected);
    expect(run.err).toEqual([
      'CSV de movimentos de 2027-01-01 a 2027-01-31: 2 linha(s), sem contar o cabeçalho.',
    ]);
  });

  it('títulos pela competência', async () => {
    await scenario();
    const run = cli();
    expect(
      await run.run('finance:export', '--de=2027-01-01', '--ate=2027-01-31', '--tipo=titulos'),
    ).toBe(EXIT.ok);
    expect(run.err[0]).toContain('CSV de títulos');
    expect(run.out.join('\n')).toContain(';Cancelado;');
  });

  it('sem período, período invertido ou tipo errado: uso no stderr, código 2, nada na saída', async () => {
    for (const argv of [
      ['finance:export'],
      ['finance:export', '--de=2027-02-01', '--ate=2027-01-01', '--tipo=titulos'],
      ['finance:export', '--de=2027-01-01', '--ate=2027-01-31', '--tipo=planilha'],
    ]) {
      const run = cli();
      expect(await run.run(...argv)).toBe(EXIT.usage);
      expect(run.out).toEqual([]);
      expect(run.err).toEqual([CLI_FINANCE_EXPORT_USAGE]);
    }
  });
});
