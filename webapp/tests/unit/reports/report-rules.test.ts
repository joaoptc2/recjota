import { describe, expect, it } from 'vitest';
import {
  addMonths,
  localDayWindow,
  localMonthWindow,
  previousDayWindow,
  seriesUpTo,
} from '@/shared/rules/metrics';
import {
  humanReportSize,
  isFutureReportMonth,
  isStaleReportRequest,
  parseReportMonth,
  previousReportMonth,
  REPORT_MESSAGES,
  REPORT_POLL,
  reportLongMonthLabel,
  reportMonthLabel,
  reportMonthOptions,
  reportPeriodOf,
  reportPollAfterFailure,
  reportSentNote,
  reportTitleMonth,
  weeklyReach,
} from '@/shared/rules/reports';
import { generateReportSchema } from '@/shared/schemas/reports';

// Regras puras do relatório mensal (METRICAS-008, METRICAS-067, METRICAS-073, METRICAS-077,
// METRICAS-150, METRICAS-163, METRICAS-189, METRICAS-281, METRICAS-298; ARQUITETURA §28).

describe('rótulos do mês', () => {
  it('"Setembro/2026", "Setembro de 2026" e "setembro/2026" (METRICAS-008, METRICAS-142, METRICAS-143)', () => {
    expect(reportMonthLabel('2026-09')).toBe('Setembro/2026');
    expect(reportMonthLabel('2027-03')).toBe('Março/2027');
    expect(reportLongMonthLabel('2026-09')).toBe('Setembro de 2026');
    expect(reportTitleMonth('2026-09')).toBe('setembro/2026');
    expect(reportPeriodOf('2026-02')).toEqual({
      periodStart: '2026-02-01',
      periodEnd: '2026-02-28',
    });
    expect(reportPeriodOf('2028-02').periodEnd).toBe('2028-02-29');
  });
});

describe('tamanho do PDF no retorno (METRICAS-073, METRICAS-079)', () => {
  it('KB arredondado com ponto de milhar abaixo de 1 MiB; MB com uma casa a partir dele; nulo vira "tamanho indisponível"', () => {
    expect(humanReportSize(49_152)).toBe('48 KB');
    expect(humanReportSize(1_023_488)).toBe('1.000 KB');
    expect(humanReportSize(1_048_575)).toBe('1.024 KB');
    expect(humanReportSize(1_048_576)).toBe('1,0 MB');
    expect(humanReportSize(1_258_291)).toBe('1,2 MB');
    expect(humanReportSize(null)).toBe('tamanho indisponível');
    expect(REPORT_MESSAGES.generated('Setembro/2026', humanReportSize(49_152))).toBe(
      'Relatório de Setembro/2026 gerado (48 KB).',
    );
  });
});

describe('mês do PDF: um só critério, o calendário do cliente (METRICAS-067, METRICAS-189, METRICAS-298)', () => {
  it('as 12 opções começam no mês corrente do fuso do cliente', () => {
    // 01/10 01:00 UTC: em São Paulo ainda é 30/09; em Lisboa já é 01/10.
    const now = new Date('2026-10-01T01:00:00Z');
    const saoPaulo = reportMonthOptions(now, 'America/Sao_Paulo');
    expect(saoPaulo).toHaveLength(12);
    expect(saoPaulo[0]).toEqual({ value: '2026-09', label: 'Setembro/2026' });
    expect(saoPaulo[11]).toEqual({ value: '2025-10', label: 'Outubro/2025' });
    expect(reportMonthOptions(now, 'Europe/Lisbon')[0]?.value).toBe('2026-10');
  });

  it('a recusa de mês futuro usa o mesmo mês das opções: o que o seletor oferece, o servidor aceita', () => {
    const lastLocalEvening = new Date('2026-10-01T01:00:00Z');
    expect(isFutureReportMonth('2026-10', lastLocalEvening, 'America/Sao_Paulo')).toBe(true);
    expect(isFutureReportMonth('2026-09', lastLocalEvening, 'America/Sao_Paulo')).toBe(false);
    // Lisboa nas primeiras horas do dia 1 local, antes das 00:00 UTC: o mês novo é aceito.
    const lisbonEarly = new Date('2026-09-30T23:30:00Z');
    expect(isFutureReportMonth('2026-10', lisbonEarly, 'Europe/Lisbon')).toBe(false);
    for (const now of [lastLocalEvening, lisbonEarly]) {
      for (const zone of ['America/Sao_Paulo', 'Europe/Lisbon']) {
        for (const option of reportMonthOptions(now, zone)) {
          expect(isFutureReportMonth(option.value, now, zone)).toBe(false);
        }
      }
    }
  });

  it('o envio do dia 1 pega o mês anterior ao mês UTC (METRICAS-163)', () => {
    expect(previousReportMonth(new Date('2026-10-01T09:00:00Z'))).toBe('2026-09');
    expect(previousReportMonth(new Date('2027-01-01T09:00:00Z'))).toBe('2026-12');
  });

  it('o mês do calendário do cliente: dias 1 ao último e posts pelas bordas locais (METRICAS-191)', () => {
    const window = localMonthWindow('2026-09', 'America/Sao_Paulo');
    expect(window.fromDay).toBe('2026-09-01');
    expect(window.toDay).toBe('2026-09-30');
    expect(window.from.toISOString()).toBe('2026-09-01T03:00:00.000Z');
    expect(window.to.toISOString()).toBe('2026-10-01T02:59:59.999Z');
    const previous = previousDayWindow(window, 'America/Sao_Paulo');
    // Mesma quantidade de dias antes (METRICAS-261): setembro (30) compara com 02/08–31/08.
    expect([previous.fromDay, previous.toDay]).toEqual(['2026-08-02', '2026-08-31']);
    expect(previous.from.toISOString()).toBe('2026-08-02T03:00:00.000Z');
    expect(localDayWindow('2026-09-01', '2026-09-01', 'UTC').to.toISOString()).toBe(
      '2026-09-01T23:59:59.999Z',
    );
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
  });

  it('série cortada no dia de hoje do cliente (portal, METRICAS-185)', () => {
    const points = [{ date: '2026-09-21' }, { date: '2026-09-22' }, { date: '2026-09-23' }];
    expect(seriesUpTo(points, '2026-09-22').map((point) => point.date)).toEqual([
      '2026-09-21',
      '2026-09-22',
    ]);
  });

  it('o mês do formulário: AAAA-MM com mês 01–12 e ano de 2000 a 2100; o resto recebe a mensagem em pt-BR (METRICAS-076, METRICAS-188)', () => {
    expect(parseReportMonth('2026-09')).toBe('2026-09');
    for (const bad of ['2026-13', '2026-9', '1999-12', '2101-01', '2026-09-01', '', 'x']) {
      expect(parseReportMonth(bad), bad).toBeNull();
    }
    const ulid = '01J0000000000000000000000A';
    expect(generateReportSchema.safeParse({ clientUlid: ulid, month: '2026-09' }).success).toBe(
      true,
    );
    const missing = generateReportSchema.safeParse({ clientUlid: ulid, month: '' });
    expect(missing.error?.issues[0]?.message).toBe(REPORT_MESSAGES.monthRequired);
    const malformed = generateReportSchema.safeParse({ clientUlid: ulid, month: '2026-13' });
    expect(malformed.error?.issues[0]?.message).toBe(REPORT_MESSAGES.monthInvalid);
  });
});

describe('semanas do PDF (METRICAS-150)', () => {
  it('blocos de 7 dias a partir do dia 1; alcance só dos dias com dado; seguidores = último não nulo do bloco', () => {
    const daily = Array.from({ length: 30 }, (_, index) => ({
      date: `2026-09-${String(index + 1).padStart(2, '0')}`,
      reach: index < 7 ? null : index + 1,
      followers: index === 13 ? null : 1000 + index,
    }));
    const weeks = weeklyReach(daily);
    expect(weeks.map((week) => week.label)).toEqual([
      '01/09 a 07/09',
      '08/09 a 14/09',
      '15/09 a 21/09',
      '22/09 a 28/09',
      '29/09 a 30/09',
    ]);
    expect(weeks[0]?.reach).toBeNull();
    expect(weeks[1]?.reach).toBe(8 + 9 + 10 + 11 + 12 + 13 + 14);
    expect(weeks[1]?.followersEnd).toBe(1012);
    expect(weeks[4]).toEqual({ label: '29/09 a 30/09', reach: 59, followersEnd: 1029 });
  });
});

describe('lista', () => {
  it('"enviado por e-mail" só quando o PDF atual é o enviado; regerado depois do envio, diz isso (METRICAS-138, METRICAS-281)', () => {
    const generated = new Date('2026-10-01T09:00:00Z');
    expect(reportSentNote(null, generated)).toBe('');
    expect(reportSentNote(new Date('2026-10-01T09:00:05Z'), generated)).toBe(
      ' · enviado por e-mail',
    );
    expect(reportSentNote(new Date('2026-10-01T09:00:05Z'), new Date('2026-10-05T12:00:00Z'))).toBe(
      ' · regerado depois do envio por e-mail',
    );
  });

  it('pedido pendente velho é dado como interrompido: 30 min na fila ou 5 min começado sem terminar', () => {
    const now = new Date('2026-10-01T10:00:00Z');
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    expect(isStaleReportRequest({ createdAt: ago(29), startedAt: null }, now)).toBe(false);
    expect(isStaleReportRequest({ createdAt: ago(31), startedAt: null }, now)).toBe(true);
    expect(isStaleReportRequest({ createdAt: ago(31), startedAt: ago(4) }, now)).toBe(false);
    expect(isStaleReportRequest({ createdAt: ago(10), startedAt: ago(6) }, now)).toBe(true);
  });
});

describe('conferência da lista durante a geração', () => {
  it('sessão expirada (401) e cliente fora do alcance (403/404) param na hora com o que fazer; falha de rede segue, mais devagar depois de 3, e para depois de 20 seguidas', () => {
    expect(reportPollAfterFailure(401, 1)).toEqual({
      stop: true,
      notice: REPORT_MESSAGES.listSessionExpired,
    });
    for (const status of [403, 404]) {
      expect(reportPollAfterFailure(status, 1)).toEqual({
        stop: true,
        notice: REPORT_MESSAGES.listUnavailable,
      });
    }
    // Sem resposta (rede, JSON inválido) ou erro do servidor: tenta de novo.
    expect(reportPollAfterFailure(null, 1)).toEqual({
      stop: false,
      delayMs: REPORT_POLL.intervalMs,
      notice: null,
    });
    expect(reportPollAfterFailure(502, 2)).toEqual({
      stop: false,
      delayMs: REPORT_POLL.intervalMs,
      notice: null,
    });
    expect(reportPollAfterFailure(null, 3)).toEqual({
      stop: false,
      delayMs: REPORT_POLL.backoffMs,
      notice: REPORT_MESSAGES.listUpdateLost,
    });
    expect(reportPollAfterFailure(500, 19)).toEqual({
      stop: false,
      delayMs: REPORT_POLL.backoffMs,
      notice: null,
    });
    expect(reportPollAfterFailure(null, REPORT_POLL.maxFailures)).toEqual({
      stop: true,
      notice: REPORT_MESSAGES.listUpdateStopped,
    });
    // Todo aviso diz o que aconteceu e o que fazer.
    for (const text of [
      REPORT_MESSAGES.listSessionExpired,
      REPORT_MESSAGES.listUnavailable,
      REPORT_MESSAGES.listUpdateStopped,
    ]) {
      expect(text).toMatch(/Recarregue|Entre de novo/);
    }
  });
});
