import { describe, expect, it } from 'vitest';
import { PostStatus } from '@/shared/enums';
import { CLIENT_HIDDEN_STATUSES } from '@/shared/rules/approval-queue';
import {
  clientStatusClasses,
  clientStatusLabel,
  parsePortalMonth,
  portalAwaitingLine,
  portalCalendarDate,
  portalCalendarHref,
  portalMonthKey,
  portalNothingPendingLine,
  shiftPortalMonth,
} from '@/shared/rules/portal-calendar';

/** Calendário do portal (Fase 1, ARQUITETURA §34): as regras puras. */
describe('calendário do portal: mês na URL', () => {
  it('aceita AAAA-MM dentro da faixa e devolve o dia 1; recusa o resto', () => {
    expect(parsePortalMonth('2026-03')).toEqual({ year: 2026, month: 3, day: 1 });
    expect(parsePortalMonth('1900-01')).toEqual({ year: 1900, month: 1, day: 1 });
    for (const bad of [
      '2026-13',
      '2026-00',
      '2026-3',
      '2026-03-01',
      '1899-12',
      '9999-01',
      'março',
      '',
      undefined,
      null,
      202603,
    ]) {
      expect(parsePortalMonth(bad)).toBeNull();
    }
  });

  it('link do mês e de hoje; setas andam um mês e somem fora da faixa', () => {
    expect(portalMonthKey({ year: 2026, month: 3, day: 1 })).toBe('2026-03');
    expect(portalCalendarHref(null)).toBe('/portal/calendario');
    expect(portalCalendarHref({ year: 2026, month: 3, day: 1 })).toBe(
      '/portal/calendario?mes=2026-03',
    );
    expect(shiftPortalMonth({ year: 2026, month: 12, day: 1 }, 1)).toEqual({
      year: 2027,
      month: 1,
      day: 1,
    });
    expect(shiftPortalMonth({ year: 2026, month: 1, day: 1 }, -1)).toEqual({
      year: 2025,
      month: 12,
      day: 1,
    });
    expect(shiftPortalMonth({ year: 1900, month: 1, day: 1 }, -1)).toBeNull();
    expect(shiftPortalMonth({ year: 9998, month: 12, day: 1 }, 1)).toBeNull();
  });
});

describe('calendário do portal: situação no vocabulário do cliente', () => {
  it('rótulos do cliente com as cores do PostStatus', () => {
    expect(clientStatusLabel(PostStatus.AwaitingClient)).toBe('Aguardando você');
    expect(clientStatusLabel(PostStatus.ChangesRequested)).toBe('Ajustes pedidos');
    expect(clientStatusLabel(PostStatus.Approved)).toBe('Aprovado');
    expect(clientStatusLabel(PostStatus.Scheduled)).toBe('Agendado');
    expect(clientStatusLabel(PostStatus.Published)).toBe('Publicado');
    expect(clientStatusLabel(PostStatus.Rejected)).toBe('Reprovado');
    // A falha de publicação é coisa da equipe: para o cliente, o post espera outra data.
    expect(clientStatusLabel(PostStatus.Failed)).toBe('Aguardando nova data');
    for (const status of PostStatus.values) {
      expect(clientStatusClasses(status)).toBe(PostStatus.badgeClasses(status));
      expect(clientStatusLabel(status)).not.toMatch(/cliente|instagram|token|erro/i);
    }
  });

  it('o portal continua escondendo rascunho e revisão interna', () => {
    expect([...CLIENT_HIDDEN_STATUSES].sort()).toEqual(
      [PostStatus.Draft, PostStatus.InReview].sort(),
    );
  });
});

describe('calendário do portal: dia do post', () => {
  const scheduledAt = new Date('2026-03-10T15:00:00Z');
  const publishedAt = new Date('2026-03-12T18:30:00Z');

  it('publicado cai no dia em que foi ao ar; sem essa data, na planejada', () => {
    expect(portalCalendarDate({ status: PostStatus.Published, scheduledAt, publishedAt })).toBe(
      publishedAt,
    );
    expect(
      portalCalendarDate({ status: PostStatus.Published, scheduledAt, publishedAt: null }),
    ).toBe(scheduledAt);
  });

  it('os outros caem na data planejada; sem data, ficam fora do mês', () => {
    expect(portalCalendarDate({ status: PostStatus.Scheduled, scheduledAt, publishedAt })).toBe(
      scheduledAt,
    );
    expect(
      portalCalendarDate({
        status: PostStatus.AwaitingClient,
        scheduledAt: null,
        publishedAt: null,
      }),
    ).toBeNull();
  });
});

describe('calendário do portal: contador do topo', () => {
  it('"N posts aguardando sua aprovação" para quem decide; sem "sua" para o visualizador; nada com zero', () => {
    expect(portalAwaitingLine(3, true)).toBe('3 posts aguardando sua aprovação');
    expect(portalAwaitingLine(1, true)).toBe('1 post aguardando sua aprovação');
    expect(portalAwaitingLine(2, false)).toBe('2 posts aguardando aprovação');
    expect(portalAwaitingLine(0, true)).toBeNull();
  });

  it('sem nada pendente, diz quando é o próximo post planejado', () => {
    expect(portalNothingPendingLine('15/01/2027')).toBe(
      'Nada pendente. Próximo post previsto para 15/01/2027.',
    );
    expect(portalNothingPendingLine(null)).toBe('Nada pendente.');
  });
});
