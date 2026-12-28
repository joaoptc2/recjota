import { describe, expect, it } from 'vitest';
import { BriefStatus, CalendarEventType } from '@/shared/enums';
import { BRIEF_ROUTES, CAMPAIGN_ROUTES, EVENT_ROUTES } from '@/shared/planning-view';
import {
  AGENCY_BRIEF_STATUSES,
  BRIEF_FILTER_STATUSES,
  BRIEF_MESSAGES,
  briefStatusMessage,
  briefUnchangedMessage,
  parseBriefFilter,
} from '@/shared/rules/briefs';
import {
  EVENT_MESSAGES,
  eventFormTimes,
  eventTimeLabel,
  eventTimes,
  eventWhenLabel,
} from '@/shared/rules/calendar-events';
import {
  CAMPAIGN_DEFAULT_COLOR,
  CAMPAIGN_MESSAGES,
  campaignDayInput,
  campaignEndUtc,
  campaignPeriodLabel,
  campaignPhase,
  campaignPostsLabel,
  campaignStartUtc,
} from '@/shared/rules/campaigns';
import { briefFormSchema, briefStatusSchema } from '@/shared/schemas/briefs';
import { calendarEventFormSchema } from '@/shared/schemas/calendar-events';
import { campaignFormSchema } from '@/shared/schemas/campaigns';

/**
 * Regras puras de campanhas, briefings e eventos do calendário (telas do
 * webapp; no Laravel havia só tabelas, models, enums e policies). Os testes
 * rodam com `TZ=America/Manaus`: nada depende do fuso da máquina, e `now` é
 * sempre passado.
 */

const SP = 'America/Sao_Paulo';
const NY = 'America/New_York';
const at = (iso: string) => new Date(iso);

describe('campanhas (POSTS-110 a POSTS-112)', () => {
  it('início às 00:00 e fim às 23:59 do dia no fuso do cliente, em UTC', () => {
    expect(campaignStartUtc('2026-03-01', SP)).toEqual(at('2026-03-01T03:00:00Z'));
    expect(campaignEndUtc('2026-03-31', SP)).toEqual(at('2026-04-01T02:59:00Z'));
    expect(campaignStartUtc('2026-03-31', 'Asia/Tokyo')).toEqual(at('2026-03-30T15:00:00Z'));
    expect(campaignStartUtc('2026-02-31', SP)).toBeNull();
    // O dia de volta para o campo `type="date"`, no fuso do cliente.
    expect(campaignDayInput(at('2026-04-01T02:59:00Z'), SP)).toBe('2026-03-31');
    expect(campaignDayInput(null, SP)).toBe('');
  });

  it('situação: sem datas, encerrada, programada ou em andamento', () => {
    const now = at('2026-03-15T12:00:00Z');
    expect(campaignPhase(null, null, now)).toBe('undated');
    expect(campaignPhase(at('2026-02-01T03:00:00Z'), at('2026-03-01T02:59:00Z'), now)).toBe(
      'ended',
    );
    expect(campaignPhase(at('2026-04-01T03:00:00Z'), null, now)).toBe('upcoming');
    expect(campaignPhase(at('2026-03-01T03:00:00Z'), at('2026-04-01T02:59:00Z'), now)).toBe(
      'running',
    );
    expect(campaignPhase(null, at('2026-04-01T02:59:00Z'), now)).toBe('running');
  });

  it('período e contagem de posts em texto', () => {
    const start = at('2026-03-01T03:00:00Z');
    const end = at('2026-04-01T02:59:00Z');
    expect(campaignPeriodLabel(start, end, SP)).toBe('01/03/2026 a 31/03/2026');
    expect(campaignPeriodLabel(start, null, SP)).toBe('A partir de 01/03/2026');
    expect(campaignPeriodLabel(null, end, SP)).toBe('Até 31/03/2026');
    expect(campaignPeriodLabel(null, null, SP)).toBe('Sem período definido');
    expect(campaignPostsLabel(0)).toBe('Nenhum post ainda');
    expect(campaignPostsLabel(1)).toBe('1 post');
    expect(campaignPostsLabel(7)).toBe('7 posts');
  });

  it('formulário: nome obrigatório, cor padrão #6366F1 em maiúsculas, fim depois do início', () => {
    const ok = campaignFormSchema.parse({ name: '  Black Friday ', color: '#abcdef' });
    expect(ok).toMatchObject({ name: 'Black Friday', color: '#ABCDEF', objective: null });
    expect(campaignFormSchema.parse({ name: 'x', color: '' }).color).toBe(CAMPAIGN_DEFAULT_COLOR);
    expect(campaignFormSchema.safeParse({ name: '\u0000' }).error?.issues[0]?.message).toBe(
      CAMPAIGN_MESSAGES.nameRequired,
    );
    expect(
      campaignFormSchema.safeParse({ name: 'x', color: 'roxo' }).error?.issues[0]?.message,
    ).toBe(CAMPAIGN_MESSAGES.color);
    expect(
      campaignFormSchema.safeParse({ name: 'x', startsOn: '2026-02-30' }).error?.issues[0]?.message,
    ).toBe(CAMPAIGN_MESSAGES.date);
    const inverted = campaignFormSchema.safeParse({
      name: 'x',
      startsOn: '2026-03-10',
      endsOn: '2026-03-09',
    });
    expect(inverted.error?.issues[0]).toMatchObject({
      path: ['endsOn'],
      message: CAMPAIGN_MESSAGES.endBeforeStart,
    });
    expect(
      campaignFormSchema.parse({ name: 'x', startsOn: '2026-03-10', endsOn: '2026-03-10' }),
    ).toMatchObject({ startsOn: '2026-03-10', endsOn: '2026-03-10' });
    expect(
      campaignFormSchema.safeParse({ name: 'x', objective: 'o'.repeat(256) }).error?.issues[0]
        ?.message,
    ).toBe(CAMPAIGN_MESSAGES.objectiveTooLong);
  });

  it('endereços', () => {
    expect(CAMPAIGN_ROUTES.list()).toBe('/painel/campanhas');
    expect(CAMPAIGN_ROUTES.list('01JABC')).toBe('/painel/campanhas?cliente=01JABC');
    expect(CAMPAIGN_ROUTES.create(null)).toBe('/painel/campanhas/nova');
    expect(CAMPAIGN_ROUTES.edit('01JX')).toBe('/painel/campanhas/01JX/editar');
  });
});

describe('briefings (POSTS-114 a POSTS-117)', () => {
  it('situações da agência (sem Rascunho) e os filtros da lista', () => {
    expect(AGENCY_BRIEF_STATUSES).toEqual(['submitted', 'in_progress', 'done', 'archived']);
    expect(BRIEF_FILTER_STATUSES.abertos).toEqual(['submitted', 'in_progress']);
    expect(BRIEF_FILTER_STATUSES.todos).not.toContain(BriefStatus.Draft);
    expect(parseBriefFilter('arquivados')).toBe('arquivados');
    expect(parseBriefFilter(['atendidos'])).toBe('atendidos');
    expect(parseBriefFilter('rascunhos')).toBe('abertos');
    expect(parseBriefFilter(undefined)).toBe('abertos');
    expect(BRIEF_ROUTES.list({ cliente: '01JA', situacao: 'abertos' })).toBe(
      '/painel/briefings?cliente=01JA',
    );
    expect(BRIEF_ROUTES.list({ situacao: 'todos' })).toBe('/painel/briefings?situacao=todos');
    expect(BRIEF_ROUTES.create('01JA')).toBe('/painel/briefings/novo?cliente=01JA');
  });

  it('retorno da troca de situação', () => {
    expect(briefStatusMessage('Campanha de inverno', BriefStatus.InProgress)).toBe(
      '“Campanha de inverno” agora está Em produção.',
    );
    expect(briefUnchangedMessage('Campanha de inverno', BriefStatus.Done)).toBe(
      '“Campanha de inverno” já estava Atendido.',
    );
  });

  it('formulário: título obrigatório; texto com quebras de linha, sem NUL; situação só da agência', () => {
    const parsed = briefFormSchema.parse({
      clientUlid: '01JA',
      title: ' Inverno ',
      body: 'Linha 1\r\nLinha\u0000 2‮',
    });
    expect(parsed).toMatchObject({ title: 'Inverno', body: 'Linha 1\nLinha 2' });
    expect(
      briefFormSchema.parse({ clientUlid: '01JA', title: 'x', body: '  \n ' }).body,
    ).toBeNull();
    expect(
      briefFormSchema.safeParse({ clientUlid: '01JA', title: '  ' }).error?.issues[0]?.message,
    ).toBe(BRIEF_MESSAGES.titleRequired);
    expect(
      briefFormSchema.safeParse({ clientUlid: '01JA', title: 'x', body: 'a'.repeat(10_001) }).error
        ?.issues[0]?.message,
    ).toBe(BRIEF_MESSAGES.bodyTooLong);
    expect(
      briefStatusSchema.safeParse({ briefUlid: 'x', status: 'draft' }).error?.issues[0]?.message,
    ).toBe(BRIEF_MESSAGES.status);
    expect(briefStatusSchema.parse({ briefUlid: 'x', status: 'done' }).status).toBe('done');
  });
});

describe('eventos do calendário (POSTS-118 a POSTS-121)', () => {
  it('sem hora = o dia inteiro, gravado na 00:00 do fuso do cliente', () => {
    expect(eventTimes({ date: '2026-03-15', startTime: null, endTime: null }, SP)).toEqual({
      ok: true,
      startsAt: at('2026-03-15T03:00:00Z'),
      endsAt: null,
      allDay: true,
    });
    // Santiago: a meia-noite de 06/09/2026 não existe (o relógio pula para 01:00).
    const santiago = eventTimes(
      { date: '2026-09-06', startTime: null, endTime: null },
      'America/Santiago',
    );
    expect(santiago).toMatchObject({
      ok: true,
      allDay: true,
      startsAt: at('2026-09-06T04:00:00Z'),
    });
  });

  it('início e término no mesmo dia; horário que não existe avança pelo salto', () => {
    expect(eventTimes({ date: '2026-03-15', startTime: '14:00', endTime: '15:30' }, SP)).toEqual({
      ok: true,
      startsAt: at('2026-03-15T17:00:00Z'),
      endsAt: at('2026-03-15T18:30:00Z'),
      allDay: false,
    });
    // Nova York, 08/03/2026: 02:30 não existe e vira 03:30 EDT (07:30 UTC).
    expect(eventTimes({ date: '2026-03-08', startTime: '02:30', endTime: null }, NY)).toMatchObject(
      {
        ok: true,
        startsAt: at('2026-03-08T07:30:00Z'),
        allDay: false,
      },
    );
  });

  it('erros por campo: dia, hora, término sem início e término antes do início', () => {
    expect(eventTimes({ date: '2026-02-30', startTime: null, endTime: null }, SP)).toEqual({
      ok: false,
      field: 'date',
      message: EVENT_MESSAGES.date,
    });
    expect(eventTimes({ date: '2026-03-15', startTime: '25:00', endTime: null }, SP)).toMatchObject(
      {
        field: 'startTime',
        message: EVENT_MESSAGES.time,
      },
    );
    expect(eventTimes({ date: '2026-03-15', startTime: '10:00', endTime: '9h' }, SP)).toMatchObject(
      {
        field: 'endTime',
        message: EVENT_MESSAGES.time,
      },
    );
    expect(eventTimes({ date: '2026-03-15', startTime: null, endTime: '10:00' }, SP)).toMatchObject(
      {
        field: 'endTime',
        message: EVENT_MESSAGES.endWithoutStart,
      },
    );
    expect(
      eventTimes({ date: '2026-03-15', startTime: '10:00', endTime: '10:00' }, SP),
    ).toMatchObject({ field: 'endTime', message: EVENT_MESSAGES.endBeforeStart });
    expect(
      eventTimes({ date: '\u00002026-03-15', startTime: null, endTime: null }, SP),
    ).toMatchObject({ field: 'date' });
  });

  it('rótulos e valores do formulário no fuso do cliente', () => {
    const meeting = {
      startsAt: at('2026-03-15T17:00:00Z'),
      endsAt: at('2026-03-15T18:30:00Z'),
      allDay: false,
    };
    const holiday = { startsAt: at('2026-03-15T03:00:00Z'), endsAt: null, allDay: true };
    expect(eventTimeLabel(meeting, SP)).toBe('14:00–15:30');
    expect(eventTimeLabel({ ...meeting, endsAt: null }, SP)).toBe('14:00');
    expect(eventTimeLabel(holiday, SP)).toBe('Dia inteiro');
    expect(eventWhenLabel(meeting, SP)).toBe('15/03/2026, 14:00–15:30');
    expect(eventWhenLabel(holiday, SP)).toBe('15/03/2026, dia inteiro');
    expect(eventFormTimes(meeting, SP)).toEqual({
      date: '2026-03-15',
      startTime: '14:00',
      endTime: '15:30',
    });
    expect(eventFormTimes(holiday, SP)).toEqual({ date: '2026-03-15', startTime: '', endTime: '' });
  });

  it('formulário: tipo padrão "Outro", tipo fora da lista é mensagem, textos limpos', () => {
    const parsed = calendarEventFormSchema.parse({
      title: ' Reunião\u0000 de pauta ',
      date: '2026-03-15',
      location: ' Sala\t2 ',
      description: 'Pauta:\r\n- posts',
    });
    expect(parsed).toMatchObject({
      title: 'Reunião de pauta',
      type: CalendarEventType.Custom,
      location: 'Sala 2',
      description: 'Pauta:\n- posts',
      startTime: null,
      clientUlid: null,
    });
    expect(
      calendarEventFormSchema.safeParse({ title: 'x', date: '2026-03-15', type: 'festa' }).error
        ?.issues[0]?.message,
    ).toBe(EVENT_MESSAGES.type);
    expect(
      calendarEventFormSchema.safeParse({ title: ' ', date: 'x' }).error?.issues[0]?.message,
    ).toBe(EVENT_MESSAGES.titleRequired);
    expect(EVENT_ROUTES.create({ cliente: '01JA', dia: '2026-03-15' })).toBe(
      '/painel/calendario/eventos/novo?cliente=01JA&dia=2026-03-15',
    );
    expect(EVENT_ROUTES.show('01JE')).toBe('/painel/calendario/eventos/01JE');
  });
});
