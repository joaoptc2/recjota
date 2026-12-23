import { describe, expect, it } from 'vitest';
import {
  createEntryLabel,
  entriesCountText,
  FINANCE_SCREEN_ROUTES,
  financeTabHref,
  weekCardLabel,
} from '@/shared/finance-screens';
import { FINANCE_TABS } from '@/shared/finance-view';

/** Endereços e rótulos das telas do Financeiro (ESPEC-FASES-2-4, H.7; passos F4-10 e F4-11). */
describe('telas do Financeiro: endereços e rótulos', () => {
  it('cada aba tem endereço próprio, todos sob /painel/financeiro', () => {
    const hrefs = FINANCE_TABS.map(financeTabHref);
    expect(new Set(hrefs).size).toBe(FINANCE_TABS.length);
    expect(financeTabHref('resumo')).toBe('/painel/financeiro');
    expect(financeTabHref('receber')).toBe('/painel/financeiro/receber');
    expect(financeTabHref('configuracoes')).toBe('/painel/financeiro/configuracoes');
    for (const href of hrefs) expect(href.startsWith('/painel/financeiro')).toBe(true);
  });

  it('A receber leva a situação (o padrão "Em aberto" fica fora) e o cliente', () => {
    expect(FINANCE_SCREEN_ROUTES.receivables()).toBe('/painel/financeiro/receber');
    expect(FINANCE_SCREEN_ROUTES.receivables({ situacao: 'abertos' })).toBe(
      '/painel/financeiro/receber',
    );
    expect(
      FINANCE_SCREEN_ROUTES.receivables({ situacao: 'pagos', cliente: '01JABC', pagina: 2 }),
    ).toBe('/painel/financeiro/receber?situacao=pagos&cliente=01JABC&pagina=2');
    expect(FINANCE_SCREEN_ROUTES.payables({ filtro: 'vencidos' })).toBe(
      '/painel/financeiro/pagar?filtro=vencidos',
    );
  });

  it('novo fee com o cliente, seção do cliente com a âncora, fluxo com a simulação e margem por período', () => {
    expect(FINANCE_SCREEN_ROUTES.feeNew()).toBe('/painel/financeiro/fees/novo');
    expect(FINANCE_SCREEN_ROUTES.feeNew('01JABC')).toBe(
      '/painel/financeiro/fees/novo?cliente=01JABC',
    );
    expect(FINANCE_SCREEN_ROUTES.clientFinance('01JABC')).toBe(
      '/painel/clientes/01JABC#financeiro',
    );
    expect(FINANCE_SCREEN_ROUTES.cashflow({})).toBe('/painel/financeiro/fluxo');
    expect(
      FINANCE_SCREEN_ROUTES.cashflow({
        horizonte: 60,
        vencidos: true,
        cliente: '01JABC',
        atraso: 15,
      }),
    ).toBe('/painel/financeiro/fluxo?horizonte=60&vencidos=1&cliente=01JABC&atraso=15');
    expect(FINANCE_SCREEN_ROUTES.margin('mes')).toBe('/painel/financeiro/margem');
    expect(FINANCE_SCREEN_ROUTES.margin('12meses')).toBe(
      '/painel/financeiro/margem?periodo=12meses',
    );
  });

  it('rótulos: "Criar 3 parcelas" / "Criar lançamento", contagens e o domingo da semana', () => {
    expect(createEntryLabel(1)).toBe('Criar lançamento');
    expect(createEntryLabel(3)).toBe('Criar 3 parcelas');
    expect(entriesCountText(1)).toBe('1 título');
    expect(entriesCountText(3)).toBe('3 títulos');
    expect(weekCardLabel('2027-01-17')).toBe('A receber até domingo (17/01)');
  });
});
