import { describe, expect, it } from 'vitest';
import {
  FINANCE_ERASED_CLIENT_LABEL,
  FINANCE_STATUS_FILTERS,
  marginPercentText,
  parseFinanceStatusFilter,
  realizedMonthViews,
} from '@/shared/finance-view';
import {
  competenceCsv,
  entriesCsv,
  entryCsvCells,
  FINANCE_CSV_ENTRIES_HEADER,
  FINANCE_CSV_MOVEMENTS_HEADER,
  type FinanceEntryCsvRow,
  type FinanceMovementCsvRow,
  financeCsvFilename,
  movementCsvCells,
  movementSide,
  movementsCsv,
} from '@/shared/rules/finance-export';
import { CSV_BOM } from '@/shared/rules/metrics';

/**
 * O CSV para o contador (ESPEC-FASES-2-4, H.1 E10 e H.7; passo F4-7), em código puro: BOM, `;`,
 * vírgula decimal, datas `DD/MM/AAAA`, competência `MM/AAAA` e nenhuma fórmula executável (texto
 * que começa com `=`, `+`, `-` ou `@` ganha um apóstrofo na frente).
 */

function movement(overrides: Partial<FinanceMovementCsvRow> = {}): FinanceMovementCsvRow {
  return {
    paidOn: '2027-01-08',
    direction: 'receivable',
    categoryName: 'Produção de fotos',
    categoryKind: 'income',
    description: 'Ensaio de janeiro',
    partyName: 'Clínica Sol',
    code: '2026/1001',
    accountName: 'Itaú PJ',
    method: 'pix',
    principalCents: 150_000,
    chargesCents: 1_234,
    discountCents: 0,
    cashCents: 151_234,
    competence: '2027-01-01',
    invoiceNumber: '123',
    ...overrides,
  };
}

function entry(overrides: Partial<FinanceEntryCsvRow> = {}): FinanceEntryCsvRow {
  return {
    code: '2026/1001',
    direction: 'receivable',
    status: 'open',
    partyName: 'Clínica Sol',
    categoryName: 'Fee mensal',
    categoryKind: 'income',
    description: 'Gestão de redes — jan/2027',
    jobLabel: null,
    competence: '2027-01-01',
    dueOn: '2027-01-10',
    amountCents: 300_000,
    paidCents: 100_000,
    paidOn: null,
    invoiceNumber: null,
    invoiceWaivedReason: null,
    canceledOn: null,
    cancelReason: null,
    notes: null,
    ...overrides,
  };
}

describe('linha de movimento', () => {
  it('datas DD/MM/AAAA, valores com vírgula, competência MM/AAAA, forma e tipo pelo rótulo', () => {
    expect(movementCsvCells(movement())).toEqual([
      '08/01/2027',
      'Entrada',
      'Produção de fotos',
      'Receita',
      'Ensaio de janeiro',
      'Clínica Sol',
      '2026/1001',
      'Itaú PJ',
      'Pix',
      '1500,00',
      '12,34',
      '0,00',
      '1512,34',
      '01/2027',
      '123',
    ]);
  });

  it('a saída também sai com valor positivo; o sentido está na coluna "Entrada ou saída"', () => {
    const cells = movementCsvCells(
      movement({
        direction: 'payable',
        categoryKind: 'expense',
        categoryName: 'Freelancer',
        partyName: 'Fotógrafo parceiro',
        code: null,
        method: 'transfer',
        invoiceNumber: null,
      }),
    );
    expect(cells[1]).toBe('Saída');
    expect(cells[3]).toBe('Despesa');
    expect(cells[6]).toBeNull();
    expect(cells[8]).toBe('Transferência');
    expect(cells[12]).toBe('1512,34');
    expect(cells[14]).toBeNull();
    expect(movementSide('receivable')).toBe('Entrada');
    expect(movementSide('payable')).toBe('Saída');
  });

  it('texto que começa com =, +, - ou @ (e a forma de largura total) ganha apóstrofo', () => {
    const cells = movementCsvCells(
      movement({
        description: '=HYPERLINK("http://x.test","clique")',
        partyName: '@cliente',
        categoryName: '+Categoria',
        accountName: '-Conta',
        invoiceNumber: '＝1+1',
      }),
    );
    expect(cells[4]).toBe('\'=HYPERLINK("http://x.test","clique")');
    expect(cells[5]).toBe("'@cliente");
    expect(cells[2]).toBe("'+Categoria");
    expect(cells[7]).toBe("'-Conta");
    expect(cells[14]).toBe("'＝1+1");
  });
});

describe('linha de título', () => {
  it('saldo em aberto só no em aberto; cancelado e pago com saldo zero', () => {
    expect(entryCsvCells(entry())).toEqual([
      '2026/1001',
      'A receber',
      'Em aberto',
      'Clínica Sol',
      'Fee mensal',
      'Receita',
      'Gestão de redes — jan/2027',
      null,
      '01/2027',
      '10/01/2027',
      '3000,00',
      '1000,00',
      '2000,00',
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    const canceled = entryCsvCells(
      entry({
        status: 'canceled',
        canceledOn: '2027-01-15',
        cancelReason: 'Cliente desistiu',
        notes: '-observação interna',
      }),
    );
    expect(canceled[2]).toBe('Cancelado');
    expect(canceled[12]).toBe('0,00');
    expect(canceled[16]).toBe('15/01/2027');
    expect(canceled[17]).toBe('Cliente desistiu');
    expect(canceled[18]).toBe("'-observação interna");
    const paid = entryCsvCells(
      entry({
        status: 'paid',
        paidCents: 300_000,
        paidOn: '2027-01-09',
        invoiceWaivedReason: '=Isento',
      }),
    );
    expect(paid[12]).toBe('0,00');
    expect(paid[13]).toBe('09/01/2027');
    expect(paid[15]).toBe("'=Isento");
  });

  it('a pagar sem código nem favorecido: células vazias, nunca "null"', () => {
    const cells = entryCsvCells(
      entry({ code: null, direction: 'payable', partyName: null, categoryKind: 'expense' }),
    );
    expect(cells[0]).toBeNull();
    expect(cells[1]).toBe('A pagar');
    expect(cells[3]).toBeNull();
    expect(cells[5]).toBe('Despesa');
  });
});

describe('arquivo inteiro', () => {
  it('BOM, cabeçalho, `;` e uma linha por movimento; campo com espaço entre aspas', () => {
    const csv = movementsCsv([movement({ description: '=1+1' })]);
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    const lines = csv.slice(CSV_BOM.length).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      FINANCE_CSV_MOVEMENTS_HEADER.map((cell) => (/[ ;"]/.test(cell) ? `"${cell}"` : cell)).join(
        ';',
      ),
    );
    expect(lines[1]).toBe(
      '08/01/2027;Entrada;"Produção de fotos";Receita;\'=1+1;"Clínica Sol";2026/1001;"Itaú PJ";Pix;1500,00;12,34;0,00;1512,34;01/2027;123',
    );
    expect(lines[2]).toBe('');
  });

  it('sem linhas: só o cabeçalho (nunca um arquivo vazio)', () => {
    expect(movementsCsv([])).toBe(
      `${CSV_BOM}${FINANCE_CSV_MOVEMENTS_HEADER.map((c) => (/[ ;"]/.test(c) ? `"${c}"` : c)).join(';')}\n`,
    );
    const entries = entriesCsv([]).slice(CSV_BOM.length).split('\n');
    expect(entries[0]?.split(';')).toHaveLength(FINANCE_CSV_ENTRIES_HEADER.length);
  });

  it('quebra de linha e aspas dentro da observação ficam entre aspas, sem quebrar a linha', () => {
    const csv = entriesCsv([entry({ notes: 'linha 1\nlinha "2"' })]);
    expect(csv).toContain('"linha 1\nlinha ""2"""');
  });

  it('competência e nome do arquivo', () => {
    expect(competenceCsv('2027-03-01')).toBe('03/2027');
    expect(financeCsvFilename('movimentos', '2027-01-01', '2027-01-31')).toBe(
      'financeiro-movimentos-2027-01-01-a-2027-01-31.csv',
    );
    expect(financeCsvFilename('titulos', '2026-01-01', '2026-12-31')).toBe(
      'financeiro-titulos-2026-01-01-a-2026-12-31.csv',
    );
  });
});

describe('formas das telas (F4-7)', () => {
  it('situação do filtro: desconhecida ou ausente → "Em aberto"', () => {
    expect(FINANCE_STATUS_FILTERS).toEqual(['abertos', 'pagos', 'cancelados', 'todos']);
    expect(parseFinanceStatusFilter(undefined)).toBe('abertos');
    expect(parseFinanceStatusFilter('qualquer')).toBe('abertos');
    expect(parseFinanceStatusFilter(['pagos'])).toBe('abertos');
    expect(parseFinanceStatusFilter('cancelados')).toBe('cancelados');
  });

  it('margem em porcentagem, negativa inclusive', () => {
    expect(marginPercentText(2345)).toBe('23,45%');
    expect(marginPercentText(-400)).toBe('-4%');
    expect(marginPercentText(0)).toBe('0%');
  });

  it('rótulo do mês do realizado e o nome do cliente excluído', () => {
    const [month] = realizedMonthViews([
      {
        month: '2027-01-01',
        incomeCents: 1,
        refundCents: 0,
        expenseCents: 0,
        taxCents: 0,
        drawCents: 0,
        contributionCents: 0,
        resultCents: 1,
      },
    ]);
    expect(month?.label).toBe('jan/2027');
    expect(FINANCE_ERASED_CLIENT_LABEL).toBe('Cliente excluído');
  });
});
