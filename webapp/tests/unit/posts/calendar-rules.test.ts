import { describe, expect, it } from 'vitest';
import { calendarHref } from '@/shared/calendar-view';
import {
  addDays,
  addMonthsNoOverflow,
  CALENDAR_MESSAGES,
  type CivilDate,
  calendarPeriod,
  dayAccessibleLabel,
  dayKey,
  dayKeyIn,
  endOfWeek,
  isoWeekday,
  listDayHeading,
  movedScheduledAt,
  moveSuccessMessage,
  parseDayKey,
  periodContainsKey,
  periodDays,
  periodLabel,
  periodQueryRange,
  postCardText,
  shiftAnchor,
  startOfWeek,
  todayIn,
  WEEKDAY_HEADERS,
} from '@/shared/rules/calendar';
import { movePostToDaySchema, parseCalendarQuery } from '@/shared/schemas/calendar';

/**
 * Regras puras do calendário editorial: datas civis, períodos de cada visão,
 * navegação, rótulos em pt-BR, dia de cada post no fuso do cliente (com as
 * viradas de horário de verão) e a nova data do post solto num dia. Os testes
 * rodam com `TZ=America/Manaus`: nada aqui pode depender do fuso da máquina.
 */

const d = (key: string): CivilDate => {
  const date = parseDayKey(key);
  if (date === null) {
    throw new Error(`data inválida no teste: ${key}`);
  }
  return date;
};

describe('datas civis', () => {
  it('parseDayKey aceita só AAAA-MM-DD de uma data que existe, de 1900 a 9998 (POSTS-315)', () => {
    expect(parseDayKey('2026-04-01')).toEqual({ year: 2026, month: 4, day: 1 });
    expect(parseDayKey('2028-02-29')).toEqual({ year: 2028, month: 2, day: 29 });
    for (const invalid of [
      '2026-02-31',
      '2026-02-29',
      '2026-13-01',
      '2026-3-1',
      'next monday',
      '+1 week',
      '2026-03',
      '2026-04-01T10:00',
      '2026-04-01\u0000',
      ' 2026-04-01',
      '1899-12-31',
      '9999-01-01',
      '',
      null,
      undefined,
      20260401,
    ]) {
      expect(parseDayKey(invalid), String(invalid)).toBeNull();
    }
    expect(dayKey(d('2026-04-01'))).toBe('2026-04-01');
  });

  it('semana de segunda a domingo, como o cabeçalho "Seg … Dom" (POSTS-233)', () => {
    expect(WEEKDAY_HEADERS).toEqual(['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']);
    // 01/03/2026 é domingo: a semana dele começou na segunda 23/02.
    expect(isoWeekday(d('2026-03-01'))).toBe(7);
    expect(dayKey(startOfWeek(d('2026-03-01')))).toBe('2026-02-23');
    expect(dayKey(startOfWeek(d('2026-03-02')))).toBe('2026-03-02');
    expect(dayKey(endOfWeek(d('2026-03-02')))).toBe('2026-03-08');
    expect(dayKey(addDays(d('2026-12-31'), 1))).toBe('2027-01-01');
  });

  it('somar meses não transborda: 31/01 + 1 = 28/02 (29/02 no bissexto)', () => {
    expect(dayKey(addMonthsNoOverflow(d('2026-01-31'), 1))).toBe('2026-02-28');
    expect(dayKey(addMonthsNoOverflow(d('2028-01-31'), 1))).toBe('2028-02-29');
    expect(dayKey(addMonthsNoOverflow(d('2026-03-31'), -1))).toBe('2026-02-28');
    expect(dayKey(addMonthsNoOverflow(d('2026-12-15'), 1))).toBe('2027-01-15');
    expect(dayKey(addMonthsNoOverflow(d('2026-01-15'), -1))).toBe('2025-12-15');
    expect(dayKey(addMonthsNoOverflow(d('2026-12-07'), -5))).toBe('2026-07-07');
  });
});

describe('períodos de cada visão (POSTS-091, POSTS-095, TELAS-135)', () => {
  it('Mês e Lista: da segunda da semana do dia 1 ao domingo da semana do último dia', () => {
    const period = calendarPeriod('mes', d('2026-03-15'));
    expect(dayKey(period.first)).toBe('2026-02-23');
    expect(dayKey(period.last)).toBe('2026-04-05');
    expect(periodDays(period)).toHaveLength(42);
    expect(calendarPeriod('lista', d('2026-03-15'))).toEqual(period);
    // Mês que começa na segunda e acaba no domingo: só as semanas dele.
    const june = calendarPeriod('mes', d('2026-06-10'));
    expect(dayKey(june.first)).toBe('2026-06-01');
    expect(dayKey(june.last)).toBe('2026-07-05');
  });

  it('Semana: segunda a domingo da semana da âncora', () => {
    const period = calendarPeriod('semana', d('2026-03-04'));
    expect(periodDays(period).map(dayKey)).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
    ]);
  });

  it('Grade: os 6 meses civis que terminam no mês da âncora', () => {
    const period = calendarPeriod('grade', d('2026-12-07'));
    expect(dayKey(period.first)).toBe('2026-07-01');
    expect(dayKey(period.last)).toBe('2026-12-31');
    expect(periodLabel('grade', d('2026-12-07'))).toBe('Julho a dezembro de 2026');
    expect(periodLabel('grade', d('2026-03-31'))).toBe('Outubro de 2025 a março de 2026');
  });

  it('faixa da consulta contém o período em qualquer fuso (de −12 h a +14 h)', () => {
    const period = calendarPeriod('semana', d('2026-03-04'));
    const range = periodQueryRange(period);
    expect(range.start.toISOString()).toBe('2026-03-01T00:00:00.000Z');
    expect(range.end.toISOString()).toBe('2026-03-10T00:00:00.000Z');
    // O primeiro minuto da segunda em Kiritimati (+14) e o último do domingo em Baker (−12).
    expect(range.start.getTime()).toBeLessThanOrEqual(Date.parse('2026-03-01T10:00:00Z'));
    expect(range.end.getTime()).toBeGreaterThan(Date.parse('2026-03-09T11:59:00Z'));
    expect(periodContainsKey(period, '2026-03-02')).toBe(true);
    expect(periodContainsKey(period, '2026-03-08')).toBe(true);
    expect(periodContainsKey(period, '2026-03-09')).toBe(false);
    expect(periodContainsKey(period, '2026-03-01')).toBe(false);
  });
});

describe('navegação (POSTS-090, TELAS-133)', () => {
  it('Semana anda 7 dias; Mês, Lista e Grade, um mês sem transbordo', () => {
    expect(dayKey(shiftAnchor('semana', d('2026-03-04'), 1) as CivilDate)).toBe('2026-03-11');
    expect(dayKey(shiftAnchor('semana', d('2026-03-04'), -1) as CivilDate)).toBe('2026-02-25');
    expect(dayKey(shiftAnchor('mes', d('2026-01-31'), 1) as CivilDate)).toBe('2026-02-28');
    expect(dayKey(shiftAnchor('grade', d('2026-01-31'), -1) as CivilDate)).toBe('2025-12-31');
    // Divergência de POSTS-235: a Lista não pula fevereiro (no Laravel, 31/01 → 03/03).
    expect(dayKey(shiftAnchor('lista', d('2026-01-31'), 1) as CivilDate)).toBe('2026-02-28');
  });

  it('fora da faixa a seta fica sem destino', () => {
    expect(shiftAnchor('mes', d('9998-12-10'), 1)).toBeNull();
    expect(shiftAnchor('semana', d('1900-01-03'), -1)).toBeNull();
  });
});

describe('rótulos em pt-BR (POSTS-092, POSTS-193, TELAS-062)', () => {
  it('período: "01 mar – 07 mar 2026", "Março de 2026"', () => {
    expect(periodLabel('semana', d('2026-03-04'))).toBe('02 mar – 08 mar 2026');
    expect(periodLabel('semana', d('2026-12-31'))).toBe('28 dez – 03 jan 2027');
    expect(periodLabel('semana', d('2026-04-08'))).toBe('06 abr – 12 abr 2026');
    expect(periodLabel('mes', d('2026-03-15'))).toBe('Março de 2026');
    expect(periodLabel('lista', d('2026-04-01'))).toBe('Abril de 2026');
  });

  it('cabeçalho do dia da Lista e nome completo do dia', () => {
    expect(listDayHeading(d('2026-04-01'))).toBe('qua, 01 de abril');
    expect(listDayHeading(d('2026-03-15'))).toBe('dom, 15 de março');
    expect(listDayHeading(d('2026-03-14'))).toBe('sáb, 14 de março');
    expect(dayAccessibleLabel(d('2026-04-01'))).toBe('quarta-feira, 1 de abril de 2026');
  });

  it('texto do cartão: legenda ou tipo, cortado por largura com "..." (POSTS-317)', () => {
    expect(postCardText('Curta', 'Reel', 22)).toBe('Curta');
    expect(postCardText('Chegou a nova linha. Deslize para ver tudo.', 'Reel', 22)).toBe(
      'Chegou a nova linha. D...',
    );
    expect(postCardText(null, 'Carrossel', 22)).toBe('Carrossel');
    // Divergência intencional do `?:` do PHP (POSTS-317): a legenda "0" é uma legenda (no Laravel
    // virava o tipo) e a de só espaços conta como vazia (no Laravel o chip saía em branco).
    expect(postCardText('0', 'Story', 22)).toBe('0');
    expect(postCardText('   ', 'Story', 60)).toBe('Story');
    // Caractere largo conta 2.
    expect(postCardText('日本語のキャプションです。とても長い', 'Reel', 22)).toBe(
      '日本語のキャプションで...',
    );
  });
});

describe('dia de cada post no fuso do cliente (POSTS-088, POSTS-094)', () => {
  it('post das 00:30 UTC de 02/04 cai em 01/04 em Brasília (POSTS-276)', () => {
    expect(dayKeyIn(new Date('2026-04-02T00:30:00Z'), 'America/Sao_Paulo')).toBe('2026-04-01');
    expect(dayKeyIn(new Date('2026-04-02T00:30:00Z'), 'UTC')).toBe('2026-04-02');
    expect(dayKeyIn(new Date('2026-04-02T00:30:00Z'), 'Asia/Tokyo')).toBe('2026-04-02');
  });

  it('virada do horário de verão: o dia de 25 horas e a meia-noite que não existe (Santiago)', () => {
    // 04/04/2026: o relógio volta de 24:00 para 23:00; 23:30 acontece duas vezes, no mesmo dia.
    expect(dayKeyIn(new Date('2026-04-05T02:30:00Z'), 'America/Santiago')).toBe('2026-04-04');
    expect(dayKeyIn(new Date('2026-04-05T03:30:00Z'), 'America/Santiago')).toBe('2026-04-04');
    expect(dayKeyIn(new Date('2026-04-05T04:00:00Z'), 'America/Santiago')).toBe('2026-04-05');
    // 06/09/2026: a meia-noite pula para 01:00; o dia começa às 04:00 UTC.
    expect(dayKeyIn(new Date('2026-09-06T03:59:00Z'), 'America/Santiago')).toBe('2026-09-05');
    expect(dayKeyIn(new Date('2026-09-06T04:00:00Z'), 'America/Santiago')).toBe('2026-09-06');
  });

  it('"hoje" no fuso do calendário, não no da máquina', () => {
    const now = new Date('2026-12-07T02:00:00Z');
    expect(dayKey(todayIn('America/Sao_Paulo', now))).toBe('2026-12-06');
    expect(dayKey(todayIn('UTC', now))).toBe('2026-12-07');
    expect(dayKey(todayIn('Asia/Tokyo', now))).toBe('2026-12-07');
    expect(dayKey(todayIn('America/Manaus', new Date('2026-12-07T04:30:00Z')))).toBe('2026-12-07');
  });
});

describe('nova data do post solto num dia (POSTS-097, POSTS-231)', () => {
  const NOW = new Date('2026-04-01T15:00:00Z');

  it('mantém a hora local: 10/04 18:00 em Brasília solto em 17/04 → 17/04 21:00 UTC (POSTS-277)', () => {
    const moved = movedScheduledAt(
      new Date('2026-04-10T21:00:00Z'),
      d('2026-04-17'),
      'America/Sao_Paulo',
      NOW,
    );
    expect(moved?.toISOString()).toBe('2026-04-17T21:00:00.000Z');
  });

  it('no mesmo dia nada muda, nem um valor com segundos (POSTS-339)', () => {
    const current = new Date('2026-04-10T21:00:42.123Z');
    expect(movedScheduledAt(current, d('2026-04-10'), 'America/Sao_Paulo', NOW)).toBe(current);
  });

  it('sem data, a hora de agora no fuso do cliente', () => {
    // 15:00 UTC = 12:00 em Brasília.
    const moved = movedScheduledAt(null, d('2026-04-20'), 'America/Sao_Paulo', NOW);
    expect(moved?.toISOString()).toBe('2026-04-20T15:00:00.000Z');
  });

  it('virada do horário de verão (Nova York): a hora local continua a mesma, o UTC muda', () => {
    // 07/03 10:00 EST (15:00 UTC) solto em 08/03, já no horário de verão: 10:00 EDT = 14:00 UTC.
    expect(
      movedScheduledAt(
        new Date('2026-03-07T15:00:00Z'),
        d('2026-03-08'),
        'America/New_York',
        NOW,
      )?.toISOString(),
    ).toBe('2026-03-08T14:00:00.000Z');
    // 02:30 não existe em 08/03: avança pelo salto, como no composer (03:30 EDT = 07:30 UTC).
    expect(
      movedScheduledAt(
        new Date('2026-03-01T07:30:00Z'),
        d('2026-03-08'),
        'America/New_York',
        NOW,
      )?.toISOString(),
    ).toBe('2026-03-08T07:30:00.000Z');
  });

  it('segunda ocorrência do horário repetido: no mesmo dia fica; em outro dia vira 01:30 de lá', () => {
    // 01/11/2026 06:30 UTC = 01:30 EST (a segunda vez que o relógio marca 01:30).
    const second = new Date('2026-11-01T06:30:00Z');
    expect(movedScheduledAt(second, d('2026-11-01'), 'America/New_York', NOW)).toBe(second);
    expect(movedScheduledAt(second, d('2026-11-02'), 'America/New_York', NOW)?.toISOString()).toBe(
      '2026-11-02T06:30:00.000Z',
    );
    // E o post de 31/10 01:30 EDT solto em 01/11 fica na primeira ocorrência (05:30 UTC).
    expect(
      movedScheduledAt(
        new Date('2026-10-31T05:30:00Z'),
        d('2026-11-01'),
        'America/New_York',
        NOW,
      )?.toISOString(),
    ).toBe('2026-11-01T05:30:00.000Z');
  });

  it('meia-noite que não existe (Santiago, 06/09/2026): 00:30 vira 01:30', () => {
    // 05/09 00:30 −04 = 04:30 UTC; em 06/09 o relógio pula de 00:00 para 01:00 (−03).
    expect(
      movedScheduledAt(
        new Date('2026-09-05T04:30:00Z'),
        d('2026-09-06'),
        'America/Santiago',
        NOW,
      )?.toISOString(),
    ).toBe('2026-09-06T04:30:00.000Z');
  });

  it('retorno: "“legenda até 30” foi para dd/mm/aaaa HH:MM." no fuso do cliente (POSTS-098)', () => {
    const at = new Date('2026-04-17T21:00:00Z');
    expect(moveSuccessMessage('Bastidores', at, 'America/Sao_Paulo', NOW)).toBe(
      '“Bastidores” foi para 17/04/2026 18:00.',
    );
    expect(
      moveSuccessMessage(
        'Chegou a nova linha. Deslize para ver tudo.',
        at,
        'America/Sao_Paulo',
        NOW,
      ),
    ).toBe('“Chegou a nova linha. Deslize p...” foi para 17/04/2026 18:00.');
    expect(moveSuccessMessage(null, at, 'America/Sao_Paulo', NOW)).toBe(
      '“Sem legenda” foi para 17/04/2026 18:00.',
    );
    expect(moveSuccessMessage('  ', at, 'UTC', NOW)).toBe(
      '“Sem legenda” foi para 17/04/2026 21:00.',
    );
    // A legenda "0" sai como está (no Laravel o `?:` a trocava por "Sem legenda").
    expect(moveSuccessMessage('0', at, 'UTC', NOW)).toBe('“0” foi para 17/04/2026 21:00.');
  });

  it('data no passado é aceita, e o retorno diz o que acontece (POSTS-230)', () => {
    const past = new Date('2026-03-20T21:00:00Z');
    expect(moveSuccessMessage('Bastidores', past, 'America/Sao_Paulo', NOW)).toBe(
      `“Bastidores” foi para 20/03/2026 18:00. ${CALENDAR_MESSAGES.pastDate}`,
    );
  });
});

describe('estado na URL (POSTS-087, TELAS-056)', () => {
  const ULID_A = '01JQ2X5Z7Y8W9V0T1S2R3Q4P5N';

  it('padrões: Mês, hoje, todos os status e tipos, sem conta nem campanha', () => {
    expect(parseCalendarQuery({})).toEqual({
      view: 'mes',
      anchor: null,
      status: 'todos',
      type: 'todos',
      accountId: null,
      campaignId: null,
    });
  });

  it('valores válidos, inclusive repetidos (vale o primeiro)', () => {
    expect(
      parseCalendarQuery({
        view: ['semana', 'grade'],
        anchor: '2026-03-04',
        status: 'published',
        type: 'reel',
        accountId: ULID_A,
        campaignId: ULID_A,
      }),
    ).toEqual({
      view: 'semana',
      anchor: { year: 2026, month: 3, day: 4 },
      status: 'published',
      type: 'reel',
      accountId: ULID_A,
      campaignId: ULID_A,
    });
  });

  it('o que não vale vira o padrão, sem erro (POSTS-315, TELAS-133)', () => {
    expect(
      parseCalendarQuery({
        view: 'dia',
        anchor: 'next monday',
        status: 'publicado\u0000',
        type: 'video',
        accountId: '12',
        campaignId: `${ULID_A}\u0000`,
      }),
    ).toEqual({
      view: 'mes',
      anchor: null,
      status: 'todos',
      type: 'todos',
      accountId: null,
      campaignId: null,
    });
  });

  it('o endereço deixa os padrões de fora', () => {
    expect(calendarHref()).toBe('/painel/calendario');
    expect(
      calendarHref({
        cliente: ULID_A,
        view: 'mes',
        anchor: d('2026-03-04'),
        status: 'todos',
        type: 'reel',
        accountId: null,
      }),
    ).toBe(`/painel/calendario?cliente=${ULID_A}&anchor=2026-03-04&type=reel`);
    expect(calendarHref({ view: 'grade', campaignId: ULID_A })).toBe(
      `/painel/calendario?view=grade&campaignId=${ULID_A}`,
    );
  });
});

describe('entrada do "mover para o dia"', () => {
  it('dia AAAA-MM-DD que existe; o resto é recusado com a mensagem', () => {
    expect(movePostToDaySchema.parse({ postUlid: 'x', day: '2026-04-17' }).day).toEqual({
      year: 2026,
      month: 4,
      day: 17,
    });
    for (const day of ['2026-02-31', '17/04/2026', '2026-04-17\u0000', '', 20260417, null]) {
      const result = movePostToDaySchema.safeParse({ postUlid: 'x', day });
      expect(result.success, String(day)).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(CALENDAR_MESSAGES.invalidDay);
    }
    expect(movePostToDaySchema.safeParse({ postUlid: 12, day: '2026-04-17' }).success).toBe(false);
  });
});
