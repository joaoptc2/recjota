import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { calendarEvents, clients } from '@/server/db/schema';
import { ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { getCalendarPage } from '@/server/modules/calendar/queries';
import {
  createCalendarEvent,
  deleteCalendarEvent,
  updateCalendarEvent,
} from '@/server/modules/calendar-events/actions/save-event';
import { getEventPage, getNewEventPage } from '@/server/modules/calendar-events/queries';
import { CalendarEventType, RoleName } from '@/shared/enums';
import { EVENT_MESSAGES } from '@/shared/rules/calendar-events';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Eventos do calendário (tela do webapp; no Laravel havia só tabela, model,
 * enum e policy, POSTS-118 a POSTS-121, POSTS-157): criar, editar e excluir
 * com a policy de cada papel, o 403 por ULID de outro cliente, e a camada de
 * eventos do calendário no fuso do cliente de cada evento, com o mesmo
 * isolamento dos posts. `now` é sempre injetado.
 */

const NOW = new Date('2026-03-01T15:00:00Z');
const at = (iso: string) => new Date(iso);

async function gestorOf(timezone = 'America/Sao_Paulo', name = 'Acme Café') {
  const client = await createClient({ name, timezone });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  return { client, gestor, ctx: await contextFor(gestor) };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('era para falhar');
}

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

describe('criar, editar e excluir evento', () => {
  it('cria com dia e horas no fuso do cliente; sem hora = dia inteiro; quem criou', async () => {
    const { client, gestor, ctx } = await gestorOf();
    const meeting = await createCalendarEvent(ctx, {
      clientUlid: client.ulid,
      title: ' Reunião de pauta ',
      type: 'meeting',
      date: '2026-03-15',
      startTime: '14:00',
      endTime: '15:30',
      location: 'Sala 2',
      description: 'Pauta:\r\n- abril',
    });
    expect(meeting.dayKey).toBe('2026-03-15');
    expect(meeting.clientUlid).toBe(client.ulid);
    expect(meeting.event).toMatchObject({
      clientId: client.id,
      title: 'Reunião de pauta',
      type: CalendarEventType.Meeting,
      allDay: false,
      location: 'Sala 2',
      description: 'Pauta:\n- abril',
      createdBy: gestor.id,
      isSuggestion: false,
    });
    expect(meeting.event.startsAt.toISOString()).toBe('2026-03-15T17:00:00.000Z');
    expect(meeting.event.endsAt?.toISOString()).toBe('2026-03-15T18:30:00.000Z');

    const holiday = await createCalendarEvent(ctx, {
      clientUlid: client.ulid,
      title: 'Dia do Consumidor',
      type: 'holiday',
      date: '2026-03-15',
    });
    expect(holiday.event).toMatchObject({ allDay: true, endsAt: null });
    expect(holiday.event.startsAt.toISOString()).toBe('2026-03-15T03:00:00.000Z');
  });

  it('erros no campo: dia, hora de término sem início, término antes do início, tipo, título', async () => {
    const { client, ctx } = await gestorOf();
    const cases: Array<[Record<string, string>, string, string]> = [
      [{ date: '2026-02-30' }, 'date', EVENT_MESSAGES.date],
      [{ date: '2026-03-15', endTime: '10:00' }, 'endTime', EVENT_MESSAGES.endWithoutStart],
      [
        { date: '2026-03-15', startTime: '10:00', endTime: '09:00' },
        'endTime',
        EVENT_MESSAGES.endBeforeStart,
      ],
      [{ date: '2026-03-15', type: 'festa' }, 'type', EVENT_MESSAGES.type],
      [{ date: '2026-03-15', title: '\u0000 ' }, 'title', EVENT_MESSAGES.titleRequired],
    ];
    for (const [values, field, message] of cases) {
      const error = await rejection(
        createCalendarEvent(ctx, { clientUlid: client.ulid, title: 'x', ...values }),
      );
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors[field]).toEqual([message]);
    }
    expect(await getDb().select().from(calendarEvents)).toHaveLength(0);
  });

  it('calendar.manage: criador e aprovador → 403; cliente alheio → 403; malformado → erro no campo', async () => {
    const { client, ctx } = await gestorOf();
    for (const role of [RoleName.Criador, RoleName.ClientAdmin]) {
      const user = await createUser({ role, clients: [client] });
      expect(
        await rejection(
          createCalendarEvent(await contextFor(user), {
            clientUlid: client.ulid,
            title: 'x',
            date: '2026-03-15',
          }),
        ),
      ).toBeInstanceOf(ForbiddenError);
    }
    const outro = await createClient();
    expect(
      await rejection(
        createCalendarEvent(ctx, { clientUlid: outro.ulid, title: 'x', date: '2026-03-15' }),
      ),
    ).toBeInstanceOf(ForbiddenError);
    for (const clientUlid of ['', 'x\u0000']) {
      const error = await rejection(
        createCalendarEvent(ctx, { clientUlid, title: 'x', date: '2026-03-15' }),
      );
      expect((error as ValidationError).fieldErrors.clientUlid).toEqual([EVENT_MESSAGES.client]);
    }
  });

  it('editar e excluir: alheio → 403 (antes de validar); excluído ou de cliente arquivado → 404', async () => {
    const { client, ctx } = await gestorOf();
    const { event } = await createCalendarEvent(ctx, {
      clientUlid: client.ulid,
      title: 'Prazo do roteiro',
      type: 'deadline',
      date: '2026-03-20',
      startTime: '18:00',
    });
    const updated = await updateCalendarEvent(ctx, event.ulid, {
      clientUlid: (await createClient()).ulid,
      title: 'Prazo do roteiro (novo)',
      type: 'deadline',
      date: '2026-03-21',
      startTime: '',
    });
    expect(updated).toMatchObject({ clientUlid: client.ulid, dayKey: '2026-03-21' });
    expect(updated.event).toMatchObject({ clientId: client.id, allDay: true, location: null });

    const outro = await createClient();
    const otherGestor = await contextFor(
      await createUser({ role: RoleName.Gestor, clients: [outro] }),
    );
    expect(
      await rejection(updateCalendarEvent(otherGestor, event.ulid, { title: '' })),
    ).toBeInstanceOf(ForbiddenError);
    expect(await rejection(deleteCalendarEvent(otherGestor, event.ulid, NOW))).toBeInstanceOf(
      ForbiddenError,
    );
    const criador = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [client] }),
    );
    expect(await rejection(deleteCalendarEvent(criador, event.ulid, NOW))).toBeInstanceOf(
      ForbiddenError,
    );

    const deleted = await deleteCalendarEvent(ctx, event.ulid, NOW);
    expect(deleted.event.deletedAt?.toISOString()).toBe(NOW.toISOString());
    expect(await rejection(deleteCalendarEvent(ctx, event.ulid, NOW))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await rejection(updateCalendarEvent(ctx, 'nada', { title: 'x' }))).toBeInstanceOf(
      NotFoundError,
    );

    const { event: second } = await createCalendarEvent(ctx, {
      clientUlid: client.ulid,
      title: 'Outro',
      date: '2026-03-22',
    });
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, client.id));
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const archived = await rejection(
      updateCalendarEvent(owner, second.ulid, { title: 'x', date: '2026-03-22' }),
    );
    expect((archived as NotFoundError).message).toBe(EVENT_MESSAGES.clientArchived);
  });
});

describe('telas de evento', () => {
  it('página do evento: detalhes no fuso, formulário e links; o criador vê sem editar; alheio → 403', async () => {
    const { client, ctx } = await gestorOf();
    const { event } = await createCalendarEvent(ctx, {
      clientUlid: client.ulid,
      title: 'Gravação',
      type: 'meeting',
      date: '2026-03-15',
      startTime: '09:30',
      endTime: '11:00',
      location: 'Estúdio',
    });
    expect(await getEventPage(ctx, event.ulid)).toMatchObject({
      title: 'Gravação',
      typeLabel: 'Reunião',
      whenLabel: '15/03/2026, 09:30–11:00',
      timeZoneLabel: 'horário de Brasília',
      location: 'Estúdio',
      canUpdate: true,
      canDelete: true,
      form: { date: '2026-03-15', startTime: '09:30', endTime: '11:00', location: 'Estúdio' },
      calendarHref: `/painel/calendario?cliente=${client.ulid}&anchor=2026-03-15`,
    });
    const criador = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [client] }),
    );
    expect(await getEventPage(criador, event.ulid)).toMatchObject({
      canUpdate: false,
      canDelete: false,
    });
    const outro = await createClient();
    const otherGestor = await contextFor(
      await createUser({ role: RoleName.Gestor, clients: [outro] }),
    );
    expect(await rejection(getEventPage(otherGestor, event.ulid))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getEventPage(ctx, '01JZZZZZZZZZZZZZZZZZZZZZZZ'))).toBeInstanceOf(
      NotFoundError,
    );
  });

  it('novo evento: dia pelo ?dia= (inválido → hoje no fuso do cliente); sem calendar.manage → 403', async () => {
    const { client, ctx } = await gestorOf('Asia/Tokyo');
    // 15:00 UTC de 01/03 já é 02/03 em Tóquio.
    expect(await getNewEventPage(ctx, {}, NOW)).toMatchObject({
      selectedUlid: client.ulid,
      form: { date: '2026-03-02', type: 'custom' },
      backHref: `/painel/calendario?cliente=${client.ulid}&anchor=2026-03-02`,
    });
    expect((await getNewEventPage(ctx, { dia: '2026-04-10' }, NOW)).form.date).toBe('2026-04-10');
    expect((await getNewEventPage(ctx, { dia: 'amanhã' }, NOW)).form.date).toBe('2026-03-02');
    const criador = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [client] }),
    );
    expect(await rejection(getNewEventPage(criador, {}, NOW))).toBeInstanceOf(ForbiddenError);
  });
});

describe('camada de eventos no calendário', () => {
  it('cada evento no dia do fuso do seu cliente, antes dos posts, com hora e tipo; "Novo evento" só com calendar.manage', async () => {
    const { client, gestor, ctx } = await gestorOf();
    await createCalendarEvent(ctx, {
      clientUlid: client.ulid,
      title: 'Reunião das 22h',
      type: 'meeting',
      // 22:00 de 10/03 em São Paulo = 01:00 UTC de 11/03: cai em 10/03.
      date: '2026-03-10',
      startTime: '22:00',
    });
    await createCalendarEvent(ctx, {
      clientUlid: client.ulid,
      title: 'Feriado',
      type: 'holiday',
      date: '2026-03-10',
    });
    const page = await getCalendarPage(ctx, { cliente: client.ulid, anchor: '2026-03-10' }, NOW);
    expect(
      page.events.map((event) => [event.dayKey, event.timeLabel, event.chipText, event.typeLabel]),
    ).toEqual([
      ['2026-03-10', 'Dia inteiro', 'Feriado', 'Data comemorativa'],
      ['2026-03-10', '22:00', 'Reunião das 22h', 'Reunião'],
    ]);
    expect(page.events[0]?.href).toMatch(/^\/painel\/calendario\/eventos\/[0-9A-Z]{26}$/);
    expect(page.hrefs.newEvent).toBe(`/painel/calendario/eventos/novo?cliente=${client.ulid}`);
    // Semana e Lista também; a Grade não tem eventos.
    expect(
      (
        await getCalendarPage(
          ctx,
          { cliente: client.ulid, view: 'semana', anchor: '2026-03-10' },
          NOW,
        )
      ).events,
    ).toHaveLength(2);
    expect(
      (
        await getCalendarPage(
          ctx,
          { cliente: client.ulid, view: 'lista', anchor: '2026-03-10' },
          NOW,
        )
      ).events,
    ).toHaveLength(2);
    expect(
      (
        await getCalendarPage(
          ctx,
          { cliente: client.ulid, view: 'grade', anchor: '2026-03-10' },
          NOW,
        )
      ).events,
    ).toEqual([]);
    // Fora do mês: nada.
    expect(
      (await getCalendarPage(ctx, { cliente: client.ulid, anchor: '2026-05-10' }, NOW)).events,
    ).toEqual([]);
    // O criador vê os eventos, sem "Novo evento".
    const criador = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [client] }),
    );
    const forCreator = await getCalendarPage(criador, { anchor: '2026-03-10' }, NOW);
    expect(forCreator.events).toHaveLength(2);
    expect(forCreator.hrefs.newEvent).toBeNull();
    expect(gestor).toBeDefined();
  });

  it('visão agregada: só os clientes alcançados, cada evento no fuso do seu cliente; sem excluídos nem arquivados', async () => {
    const { client, gestor } = await gestorOf('America/Sao_Paulo', 'Acme Café');
    const tokyo = await createClient({ name: 'Tóquio', timezone: 'Asia/Tokyo' });
    const alheio = await createClient({ name: 'Alheio' });
    const archived = await createClient({ name: 'Arquivado' });
    const db = getDb();
    const { clientUser } = await import('@/server/db/schema');
    await db.insert(clientUser).values([
      { clientId: tokyo.id, userId: gestor.id, role: RoleName.Gestor },
      { clientId: archived.id, userId: gestor.id, role: RoleName.Gestor },
    ]);
    const ctx = await contextFor(gestor);
    // 23:30 UTC de 09/03 = 20:30 de 09/03 em SP e 08:30 de 10/03 em Tóquio.
    const instant = at('2026-03-09T23:30:00Z');
    await db.insert(calendarEvents).values([
      { clientId: client.id, title: 'SP', startsAt: instant },
      { clientId: tokyo.id, title: 'Tóquio', startsAt: instant },
      { clientId: alheio.id, title: 'Alheio', startsAt: instant },
      { clientId: client.id, title: 'Excluído', startsAt: instant, deletedAt: NOW },
      { clientId: archived.id, title: 'De arquivado', startsAt: instant },
    ]);
    await db.update(clients).set({ deletedAt: NOW }).where(eq(clients.id, archived.id));

    const page = await getCalendarPage(await contextFor(gestor), { anchor: '2026-03-10' }, NOW);
    expect(page.client).toBeNull();
    expect(
      page.events.map((event) => [event.chipText, event.dayKey, event.timeLabel, event.clientName]),
    ).toEqual([
      ['SP', '2026-03-09', '20:30', 'Acme Café'],
      ['Tóquio', '2026-03-10', '08:30', 'Tóquio'],
    ]);
    expect(ctx).toBeDefined();
  });

  it('os filtros de post não escondem eventos', async () => {
    const { client, ctx } = await gestorOf();
    await createCalendarEvent(ctx, { clientUlid: client.ulid, title: 'Prazo', date: '2026-03-10' });
    const page = await getCalendarPage(
      ctx,
      { cliente: client.ulid, anchor: '2026-03-10', status: 'published', type: 'reel' },
      NOW,
    );
    expect(page.posts).toEqual([]);
    expect(page.events.map((event) => event.chipText)).toEqual(['Prazo']);
  });
});
