import { describe, expect, it } from 'vitest';
import {
  DASHBOARD_MESSAGES,
  dashboardCaption,
  dashboardErrorExcerpt,
  myTaskDueLabel,
  problemTone,
  stuckDeadlineLine,
  stuckMetaLine,
  tokenExpiryLabel,
} from '@/shared/rules/dashboard';
import { isInMonthOf, monthWindowAround } from '@/shared/rules/datetime';

/** Regras puras do painel inicial da agência (passo D3). */

const SP = 'America/Sao_Paulo';
const NOW = new Date('2026-03-10T15:00:00.000Z');

describe('textos do painel inicial', () => {
  it('legenda em 60 e erro em 90 com "..." (Str::limit, TELAS-377, CLIENTES-284); vazio vira "Sem legenda" e "Erro não registrado"', () => {
    expect(dashboardCaption('a'.repeat(60))).toBe('a'.repeat(60));
    expect(dashboardCaption(`${'a'.repeat(59)} b`)).toBe(`${'a'.repeat(59)}...`);
    expect(dashboardCaption(null)).toBe('Sem legenda');
    expect(dashboardCaption('  \n ')).toBe('Sem legenda');
    expect(dashboardCaption('0')).toBe('0');
    expect(dashboardErrorExcerpt('e'.repeat(91))).toBe(`${'e'.repeat(90)}...`);
    expect(dashboardErrorExcerpt(null)).toBe('Erro não registrado');
    expect(dashboardErrorExcerpt('')).toBe('Erro não registrado');
  });

  it('linha de "Travado com o cliente": "sem conta" e "sem data" (TELAS-113, TELAS-382)', () => {
    expect(stuckMetaLine('Acme', '@acme', '12/03/2026 18:30')).toBe(
      'Acme · @acme · 12/03/2026 18:30',
    );
    expect(stuckMetaLine('Acme', null, null)).toBe('Acme · sem conta · sem data');
  });

  it('prazo de decisão: a responder, vencido, sem prazo e sem pedido aberto (CLIENTES-292, APROVACAO-285)', () => {
    expect(stuckDeadlineLine({ dueAt: new Date('2026-03-11T15:00:00.000Z') }, SP, NOW)).toEqual({
      text: 'responder até 11/03/2026 12:00',
      overdue: false,
    });
    expect(stuckDeadlineLine({ dueAt: new Date('2026-03-10T14:59:00.000Z') }, SP, NOW)).toEqual({
      text: 'prazo vencido em 10/03/2026 11:59',
      overdue: true,
    });
    expect(stuckDeadlineLine({ dueAt: null }, SP, NOW)).toEqual({
      text: 'sem prazo de decisão',
      overdue: false,
    });
    expect(stuckDeadlineLine(null, SP, NOW)).toEqual({
      text: DASHBOARD_MESSAGES.stuckNoRequest,
      overdue: false,
    });
  });

  it('sem pedido aberto para quem não envia para aprovação: avisar um gestor, não "reenviar" (B-18)', () => {
    expect(stuckDeadlineLine(null, SP, NOW, false)).toEqual({
      text: 'sem pedido aberto: avise um gestor para reenviar o link',
      overdue: false,
    });
    expect(stuckDeadlineLine(null, SP, NOW, true).text).toBe(
      'sem pedido aberto: reenvie o link pela fila de aprovação',
    );
    // Com pedido aberto, o papel não muda o prazo.
    expect(stuckDeadlineLine({ dueAt: null }, SP, NOW, false).text).toBe('sem prazo de decisão');
  });

  it('validade do token e prazo da tarefa no fuso do cliente; "atrasada" em texto; tom dos indicadores', () => {
    expect(tokenExpiryLabel(new Date('2026-03-17T02:00:00.000Z'), SP)).toBe('expira 16/03/2026');
    expect(tokenExpiryLabel(new Date('2026-03-17T02:00:00.000Z'), 'Asia/Tokyo')).toBe(
      'expira 17/03/2026',
    );
    expect(myTaskDueLabel(null, SP, false)).toBe('sem prazo');
    expect(myTaskDueLabel(new Date('2026-03-09T12:00:00.000Z'), SP, true)).toBe(
      'atrasada · 09/03/2026',
    );
    expect(myTaskDueLabel(new Date('2026-03-12T12:00:00.000Z'), SP, false)).toBe('12/03/2026');
    expect(problemTone(0)).toBe('good');
    expect(problemTone(3)).toBe('alert');
  });

  it('mês corrente em qualquer fuso: a faixa cobre −12 h a +14 h e cada data é conferida no fuso do cliente (TELAS-224)', () => {
    const now = new Date('2026-04-01T02:00:00.000Z');
    const window = monthWindowAround(now);
    expect(window.start.toISOString()).toBe('2026-03-01T00:00:00.000Z');
    expect(window.end.toISOString()).toBe('2026-06-01T00:00:00.000Z');
    expect(isInMonthOf(new Date('2026-03-31T20:00:00.000Z'), now, SP)).toBe(true);
    // Em Tóquio (UTC+9), 31/03 16:00 UTC já é 01/04: conta em abril, como o "agora" de lá.
    expect(isInMonthOf(new Date('2026-03-31T16:00:00.000Z'), now, 'Asia/Tokyo')).toBe(true);
    expect(isInMonthOf(new Date('2026-03-20T12:00:00.000Z'), now, 'Asia/Tokyo')).toBe(false);
  });
});
