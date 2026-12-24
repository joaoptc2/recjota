import { describe, expect, it } from 'vitest';
import {
  adjustmentPreviewText,
  cardDueText,
  chargeEyebrow,
  competenceLabel,
  dueDayLabel,
  FINANCE_DISPLAY_STATUS_BADGES,
  FINANCE_DISPLAY_STATUS_LABELS,
  FINANCE_EMPTY_STATES,
  FINANCE_PUBLIC_PAGE_TITLE,
  FINANCE_ROUTES,
  FINANCE_TAB_LABELS,
  FINANCE_TABS,
  financeDueRange,
  financeHomeTab,
  financeTabsFor,
  installmentLabel,
  overdueText,
  parseFinanceDueFilter,
  parseFinancePortalTab,
  paymentDetailsText,
  paymentSummaryText,
  pixReceiverPreview,
  portalDueText,
  portalOpenPaymentsText,
  publicDueText,
  recurrencePreviewText,
} from '@/shared/finance-view';
import { FINANCE_DISPLAY_STATUSES } from '@/shared/rules/finance';

/** Formas, endereços e rótulos das telas do financeiro (ESPEC-FASES-2-4, H.7). */

const plain = (text: string) => text.replaceAll('\u00a0', ' ');
const ULID = '01J9Z7Q0K3M5N7P9R1S3T5V7X9';

describe('abas e acesso (H.4 e H.2.3)', () => {
  it('quem tem finance.view vê todas; o gestor só A receber; os outros, nada', () => {
    expect(financeTabsFor({ canViewAll: true, canReceivables: true })).toEqual([...FINANCE_TABS]);
    expect(financeTabsFor({ canViewAll: false, canReceivables: true })).toEqual(['receber']);
    expect(financeTabsFor({ canViewAll: false, canReceivables: false })).toEqual([]);
    expect(financeHomeTab({ canViewAll: true, canReceivables: true })).toBe('resumo');
    expect(financeHomeTab({ canViewAll: false, canReceivables: true })).toBe('receber');
    expect(financeHomeTab({ canViewAll: false, canReceivables: false })).toBeNull();
    expect(FINANCE_TABS.map((tab) => FINANCE_TAB_LABELS[tab])).toEqual([
      'Resumo',
      'A receber',
      'A pagar',
      'Fee mensal',
      'Fluxo',
      'Margem',
      'Notas',
      'Exportar',
      'Configurações',
    ]);
  });
});

describe('filtros', () => {
  it('vencidos, esta semana (até domingo), este mês e todos', () => {
    expect(parseFinanceDueFilter('vencidos')).toBe('vencidos');
    expect(parseFinanceDueFilter('outro')).toBe('todos');
    expect(financeDueRange('vencidos', '2027-01-06')).toEqual({
      dueBefore: '2027-01-06',
      dueFrom: null,
      dueTo: null,
    });
    expect(financeDueRange('semana', '2027-01-06')).toEqual({
      dueBefore: null,
      dueFrom: '2027-01-06',
      dueTo: '2027-01-10',
    });
    expect(financeDueRange('mes', '2027-02-10').dueTo).toBe('2027-02-28');
    expect(financeDueRange('todos', '2027-02-10')).toEqual({
      dueBefore: null,
      dueFrom: null,
      dueTo: null,
    });
    expect(parseFinancePortalTab('pagos')).toBe('pagos');
    expect(parseFinancePortalTab(undefined)).toBe('aberto');
  });
});

describe('endereços (H.7)', () => {
  it('painel, API, portal e link público', () => {
    expect(FINANCE_ROUTES.summary).toBe('/painel/financeiro');
    expect(FINANCE_ROUTES.receivables()).toBe('/painel/financeiro/receber');
    expect(FINANCE_ROUTES.receivables({ filtro: 'vencidos', cliente: ULID, pagina: 2 })).toBe(
      `/painel/financeiro/receber?filtro=vencidos&cliente=${ULID}&pagina=2`,
    );
    expect(FINANCE_ROUTES.payables({ filtro: 'todos', pagina: 1 })).toBe(
      '/painel/financeiro/pagar',
    );
    expect(FINANCE_ROUTES.newEntry('receivable', ULID)).toBe(
      `/painel/financeiro/novo?tipo=receber&cliente=${ULID}`,
    );
    expect(FINANCE_ROUTES.newEntry('payable')).toBe('/painel/financeiro/novo?tipo=pagar');
    expect(FINANCE_ROUTES.entry(ULID)).toBe(`/painel/financeiro/titulos/${ULID}`);
    expect(FINANCE_ROUTES.exportCsv({ de: '2027-01-01', ate: '2027-01-31', tipo: 'titulos' })).toBe(
      '/api/financeiro/exportar?de=2027-01-01&ate=2027-01-31&tipo=titulos',
    );
    expect(FINANCE_ROUTES.upload('finance_entry', ULID, 'receipt')).toBe(
      `/api/anexos/enviar?alvo=finance_entry&id=${ULID}&tipo=receipt`,
    );
    expect(FINANCE_ROUTES.portalList()).toBe('/portal/pagamentos');
    expect(FINANCE_ROUTES.portalList('notas')).toBe('/portal/pagamentos?aba=notas');
    expect(FINANCE_ROUTES.portalFile(ULID, ULID)).toBe(
      `/portal/pagamentos/${ULID}/arquivo/${ULID}`,
    );
    expect(FINANCE_ROUTES.pay('abc123')).toBe('/pagar/abc123');
    expect(FINANCE_ROUTES.payFile('abc123', ULID)).toBe(`/pagar/abc123/arquivo/${ULID}`);
    expect(FINANCE_PUBLIC_PAGE_TITLE).toBe('Cobrança — RecJota');
  });
});

describe('rótulos', () => {
  it('competência "jan/2027" e o rótulo da cobrança', () => {
    expect(competenceLabel('2027-01-01')).toBe('jan/2027');
    expect(competenceLabel('2027-03-15')).toBe('mar/2027');
    expect(competenceLabel('2027-12-01')).toBe('dez/2027');
    expect(chargeEyebrow('2026/0123')).toBe('COBRANÇA 2026/0123');
  });

  it('vencimento no portal, na página do link e na lista (o dia do vencimento não é atraso)', () => {
    expect(portalDueText('2027-01-10', '2027-01-07')).toBe('Vence em 3 dias (10/01)');
    expect(portalDueText('2027-01-10', '2027-01-09')).toBe('Vence amanhã (10/01)');
    expect(portalDueText('2027-01-10', '2027-01-10')).toBe('Vence hoje (10/01)');
    expect(portalDueText('2027-01-10', '2027-01-11')).toBe('Venceu ontem (10/01)');
    expect(portalDueText('2027-01-02', '2027-01-07')).toBe('Venceu há 5 dias (02/01)');
    expect(publicDueText('2027-01-10', '2027-01-10')).toBe('Vence em 10/01/2027');
    expect(publicDueText('2027-01-10', '2027-01-15')).toBe('Venceu em 10/01/2027 (há 5 dias)');
    expect(overdueText('2027-01-10', '2027-01-10')).toBeNull();
    expect(overdueText('2027-01-10', '2027-01-11')).toBe('ontem');
  });

  it('prévia do fee (H.2.2-B)', () => {
    expect(
      recurrencePreviewText(
        [
          { competence: '2027-01-01', dueOn: '2027-01-10' },
          { competence: '2027-02-01', dueOn: '2027-02-10' },
        ],
        2,
      ),
    ).toBe(
      'Vão ser criadas agora: jan/2027 (vence 10/01/2027) e fev/2027 (vence 10/02/2027). As próximas saem sozinhas todo mês, 2 meses antes.',
    );
    expect(
      recurrencePreviewText(
        [
          { competence: '2027-01-01', dueOn: '2027-01-10' },
          { competence: '2027-02-01', dueOn: '2027-02-10' },
          { competence: '2027-03-01', dueOn: '2027-03-10' },
        ],
        1,
      ),
    ).toContain('jan/2027 (vence 10/01/2027), fev/2027 (vence 10/02/2027) e mar/2027');
    expect(recurrencePreviewText([{ competence: '2027-01-01', dueOn: '2027-01-10' }], 0)).toBe(
      'Vai ser criada agora: jan/2027 (vence 10/01/2027). As próximas saem sozinhas todo mês, no próprio mês.',
    );
    expect(recurrencePreviewText([], 2)).toBe(
      'Nenhuma parcela sai agora. As próximas saem sozinhas todo mês, 2 meses antes.',
    );
  });

  it('reajuste, recebimento, cartão, Pix, parcela e dia do fee', () => {
    expect(plain(adjustmentPreviewText(300_000, 313_860))).toBe('R$ 3.000,00 → R$ 3.138,60');
    expect(plain(paymentSummaryText(100_000, 0))).toBe('Abate R$ 1.000,00 · o título fica PAGO.');
    expect(plain(paymentSummaryText(50_000, 100_000))).toBe(
      'Abate R$ 500,00 · faltam R$ 1.000,00.',
    );
    expect(cardDueText('2027-01-10')).toBe('Vence com a fatura do cartão em 10/01/2027.');
    const payment = {
      accountName: 'Itaú PJ',
      chargesCents: 1_200,
      discountCents: 0,
      recordedByName: 'Marina',
      voidReason: 'Valor errado',
    };
    expect(plain(paymentDetailsText(payment))).toBe(
      'Itaú PJ · juros R$ 12,00 · Marina · estorno: Valor errado',
    );
    // O gestor não vê a conta (F415-05): a linha começa no que sobra, sem "·" solto.
    expect(plain(paymentDetailsText({ ...payment, accountName: null, discountCents: 500 }))).toBe(
      'juros R$ 12,00 · desconto R$ 5,00 · Marina · estorno: Valor errado',
    );
    expect(
      paymentDetailsText({
        accountName: null,
        chargesCents: 0,
        discountCents: 0,
        recordedByName: null,
        voidReason: null,
      }),
    ).toBe('');
    expect(pixReceiverPreview('RECJOTA COMUNICACAO LTDA', 'RECIFE')).toBe(
      'No app do banco do cliente vai aparecer: RECJOTA COMUNICACAO LTDA · RECIFE.',
    );
    expect(installmentLabel({ number: 2, count: 3 })).toBe('Parcela 2 de 3');
    expect(installmentLabel({ number: 1, count: 3, isDownPayment: true })).toBe('Sinal (1 de 3)');
    expect(installmentLabel({ number: 1, count: 1 })).toBeNull();
    expect(installmentLabel({ number: null, count: null })).toBeNull();
    expect(dueDayLabel(10, 0)).toBe('Vence todo dia 10');
    expect(dueDayLabel(31, 0)).toBe('Vence no último dia do mês');
    expect(dueDayLabel(10, 1)).toBe('Vence todo dia 10 do mês seguinte');
    expect(portalOpenPaymentsText(1)).toBe('Você tem 1 pagamento em aberto');
    expect(portalOpenPaymentsText(3)).toBe('Você tem 3 pagamentos em aberto');
  });

  it('toda situação mostrada tem texto e selo; vencido usa o REC RED do tema', () => {
    for (const status of FINANCE_DISPLAY_STATUSES) {
      expect(FINANCE_DISPLAY_STATUS_LABELS[status].length).toBeGreaterThan(2);
      expect(FINANCE_DISPLAY_STATUS_BADGES[status]).toMatch(/text-/);
    }
    expect(FINANCE_DISPLAY_STATUS_BADGES.overdue).toContain('text-brand-700');
    expect(FINANCE_DISPLAY_STATUS_BADGES.overdue_partial).toBe(
      FINANCE_DISPLAY_STATUS_BADGES.overdue,
    );
  });

  it('estados vazios dizem o próximo passo (H.7)', () => {
    expect(FINANCE_EMPTY_STATES.receivables).toBe(
      'Nenhum título em aberto. Crie um fee mensal ou um lançamento a receber.',
    );
    expect(FINANCE_EMPTY_STATES.payables).toBe(
      'Nada a pagar por aqui. Lance as despesas do mês para ver o fluxo de caixa.',
    );
    expect(FINANCE_EMPTY_STATES.cashflowNoBalance).toBe(
      'O fluxo de caixa precisa do saldo de cada conta numa data. Informe em Configurações → Contas.',
    );
    expect(FINANCE_EMPTY_STATES.portalOpen).toBe(
      'Nada em aberto. Quando a RecJota lançar uma cobrança, ela aparece aqui com o Pix pronto.',
    );
  });
});
