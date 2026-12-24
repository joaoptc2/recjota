import { describe, expect, it } from 'vitest';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import {
  CHARGE_MESSAGES,
  chargeLinkState,
  chargeLinkStateMessage,
  FINANCE_REMINDERS_PATTERN,
  FINANCE_REMINDERS_SCHEDULER_ID,
  pauseUntilProblem,
  payerWhatsAppText,
  payerWhatsAppUrl,
  reminderDueWindow,
} from '@/shared/rules/finance-charge';

/**
 * Regras puras da cobrança (ESPEC-FASES-2-4, H.2.5, H.7 e H.8; passo F4-6): o estado da página do
 * link, a janela de vencimentos da régua, o "Falar no WhatsApp" de quem paga e a pausa.
 */

const valid = { clientArchived: false, revoked: false, expired: false };

describe('estado do link de cobrança', () => {
  it('cliente arquivado, revogado ou vencido → indisponível, mesmo se o título foi pago', () => {
    for (const flags of [
      { ...valid, clientArchived: true },
      { ...valid, revoked: true },
      { ...valid, expired: true },
    ]) {
      expect(chargeLinkState({ ...flags, status: 'paid' })).toBe('unavailable');
      expect(chargeLinkState({ ...flags, status: 'open' })).toBe('unavailable');
      expect(chargeLinkState({ ...flags, status: 'canceled' })).toBe('unavailable');
    }
  });

  it('link válido: cancelado, pago ou em aberto pela situação do título', () => {
    expect(chargeLinkState({ ...valid, status: 'canceled' })).toBe('canceled');
    expect(chargeLinkState({ ...valid, status: 'paid' })).toBe('paid');
    expect(chargeLinkState({ ...valid, status: 'open' })).toBe('open');
  });

  it('textos: pago leva a data; cancelado e indisponível dizem o que fazer; em aberto, nada', () => {
    expect(chargeLinkStateMessage('paid', '2027-01-08')).toBe('Pago em 08/01/2027. Obrigado!');
    expect(chargeLinkStateMessage('paid', null)).toBe(CHARGE_MESSAGES.paidWithoutDate);
    expect(chargeLinkStateMessage('canceled', null)).toBe(FINANCE_MESSAGES.linkCanceled);
    expect(chargeLinkStateMessage('unavailable', null)).toBe(FINANCE_MESSAGES.linkUnavailable);
    expect(chargeLinkStateMessage('open', null)).toBeNull();
  });
});

describe('janela da régua', () => {
  it('todos os dias ligados: do vencimento de 12 dias atrás ao de daqui a 3 dias', () => {
    expect(reminderDueWindow('2027-01-15', [-3, 0, 3, 10])).toEqual({
      from: '2027-01-03',
      to: '2027-01-18',
    });
  });

  it('só os dias depois: a janela não olha vencimentos futuros', () => {
    expect(reminderDueWindow('2027-01-15', [3, 10])).toEqual({
      from: '2027-01-03',
      to: '2027-01-12',
    });
  });

  it('só "no dia": hoje e os 2 dias de atraso aceito', () => {
    expect(reminderDueWindow('2027-03-01', [0])).toEqual({ from: '2027-02-27', to: '2027-03-01' });
  });

  it('sem dias ligados (ou só desconhecidos) → null', () => {
    expect(reminderDueWindow('2027-01-15', [])).toBeNull();
    expect(reminderDueWindow('2027-01-15', [7])).toBeNull();
  });

  it('o agendador: lembrar-cobrancas às 12:10 UTC (09:10 em Recife)', () => {
    expect(FINANCE_REMINDERS_SCHEDULER_ID).toBe('lembrar-cobrancas');
    expect(FINANCE_REMINDERS_PATTERN).toBe('10 12 * * *');
  });
});

describe('"Falar no WhatsApp" de quem paga', () => {
  it('só o código da cobrança: nada de valor, Pix ou link', () => {
    expect(payerWhatsAppText('2026/0123')).toBe('Olá! Estou falando sobre a cobrança 2026/0123.');
    const url = new URL(payerWhatsAppUrl('5581994123340', '2026/0123'));
    expect(url.origin + url.pathname).toBe('https://wa.me/5581994123340');
    expect(url.searchParams.get('text')).toBe('Olá! Estou falando sobre a cobrança 2026/0123.');
  });
});

describe('pausa dos lembretes', () => {
  it('data no passado é recusada; hoje, futuro e sem prazo valem', () => {
    expect(pauseUntilProblem('2027-01-14', '2027-01-15')).toBe(CHARGE_MESSAGES.pauseInPast);
    expect(pauseUntilProblem('2027-01-15', '2027-01-15')).toBeNull();
    expect(pauseUntilProblem('2027-02-01', '2027-01-15')).toBeNull();
    expect(pauseUntilProblem(null, '2027-01-15')).toBeNull();
  });

  it('textos da pausa e dos links desativados', () => {
    expect(CHARGE_MESSAGES.remindersPaused(null)).toContain('até você retomar');
    expect(CHARGE_MESSAGES.remindersPaused('2027-02-01')).toBe(
      'Lembretes pausados até 01/02/2027. Eles voltam sozinhos no dia seguinte.',
    );
    expect(CHARGE_MESSAGES.linksRevoked(0)).toBe('Nenhum link de cobrança estava valendo.');
    expect(CHARGE_MESSAGES.linksRevoked(1)).toMatch(/^1 link de cobrança foi desativado\./);
    expect(CHARGE_MESSAGES.linksRevoked(3)).toMatch(/^3 links de cobrança foram desativados\./);
  });
});
