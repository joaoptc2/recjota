import { rm } from 'node:fs/promises';
import type { Job } from 'bullmq';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  clients,
  financeChargeLinks,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
} from '@/server/db/schema';
import { processSendMail } from '@/server/mail/processor';
import type { MailJob } from '@/server/mail/send';
import { clearSentMail, sentMail } from '@/server/mail/transport';
import { dispatchFinanceReminders } from '@/server/modules/finance/reminders';
import { RESTORE_LIST_PATH, writeRestoreList } from '@/server/modules/publishing/restore-list';
import { resolveStoragePath } from '@/server/storage';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createFinanceChargeLink,
  createFinanceEntry,
  createFinancePayment,
} from '../../helpers/finance';
import {
  captureMailJobs,
  chargeWorld,
  configureReminders,
  refuseMail,
} from '../../helpers/finance-charge';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Régua de cobrança `lembrar-cobrancas` (ESPEC-FASES-2-4, A.11 e H.8; decisão F-D20; passo F4-6),
 * contra o banco real: os estágios −3, 0, +3 e +10 às 09:10 de Recife com 2 dias de atraso aceito,
 * um envio por estágio e vencimento (duas execuções ao mesmo tempo mandam um só), link novo a cada
 * lembrete (revoga só o lembrete anterior), quem fica de fora (pausado, adiado, sem e-mail, perfil
 * desligado, régua desligada, cliente arquivado), a lista do `posts:before-restore` que para a rotina
 * e o descarte no `processSendMail` de quem pagou depois do enfileiramento.
 */

setupTemporaryStorage('rj-fin-reminders-');

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await rm(resolveStoragePath(RESTORE_LIST_PATH), { force: true });
});

/** 09:10 em Recife (12:10 UTC) do dia dado. */
function at(day: string, time = '12:10'): Date {
  return new Date(`${day}T${time}:00Z`);
}

async function run(now: Date) {
  const log = captureLogger();
  const result = await dispatchFinanceReminders({ now, logger: log.logger });
  return { result, log };
}

async function reminderEvents(entryId: number) {
  return getDb()
    .select()
    .from(financeCollectionEvents)
    .where(
      and(
        eq(financeCollectionEvents.entryId, entryId),
        eq(financeCollectionEvents.kind, 'reminder_email'),
      ),
    )
    .orderBy(financeCollectionEvents.id);
}

async function linksOf(entryId: number) {
  return getDb()
    .select()
    .from(financeChargeLinks)
    .where(eq(financeChargeLinks.entryId, entryId))
    .orderBy(financeChargeLinks.id);
}

function fakeJob(): Job {
  return { id: undefined, queueName: 'mail', timestamp: Date.now() } as unknown as Job;
}

async function deliver(mail: MailJob) {
  const log = captureLogger();
  const outcome = await processSendMail(mail as never, { job: fakeJob(), logger: log.logger });
  return { outcome, log };
}

describe('régua de cobrança', () => {
  it('3 dias antes às 09:10: um lembrete com link novo, registro reivindicado e só contagens no resultado', async () => {
    const world = await chargeWorld();
    const jobs = captureMailJobs();
    const { result, log } = await run(at('2027-01-07'));
    expect(result).toEqual({
      ran: true,
      today: '2027-01-07',
      enabled: true,
      candidates: 1,
      queued: 1,
      notQueued: 0,
      notDue: 0,
      skipped: 0,
      locked: 0,
      alreadyClaimed: 0,
      failed: 0,
    });
    const [event] = await reminderEvents(world.entry.id);
    const [link] = await linksOf(world.entry.id);
    expect(event).toMatchObject({
      offsetDays: -3,
      stageDueOn: '2027-01-10',
      outcome: 'queued',
      chargeLinkId: link?.id,
      actorId: null,
    });
    expect(link).toMatchObject({ channel: 'reminder', createdBy: null, revokedAt: null });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      template: 'finance-charge-reminder',
      to: [world.profile.contactEmail],
      clientUlid: world.client.ulid,
      data: { entryUlid: world.entry.ulid, linkUlid: link?.ulid, offsetDays: -3 },
    });
    // Resultado e log sem nome do cliente, e-mail ou link.
    const stored = JSON.stringify(result) + log.text();
    expect(stored).not.toContain('Clínica Sorriso');
    expect(stored).not.toContain(world.profile.contactEmail ?? '-');
    expect(stored).not.toContain('/pagar/');

    // De novo no mesmo dia: nada (o estágio já foi mandado e o próximo ainda não começou).
    const again = await run(at('2027-01-07', '15:00'));
    expect(again.result).toMatchObject({ candidates: 1, queued: 0, notDue: 1 });
    expect(jobs).toHaveLength(1);
  });

  it('antes das 09:10 não manda; os quatro estágios saem nos dias certos e cada lembrete revoga só o anterior', async () => {
    const world = await chargeWorld();
    const jobs = captureMailJobs();
    const manual = await createFinanceChargeLink({
      entry: world.entry,
      columns: { channel: 'copy' },
    });
    expect((await run(at('2027-01-07', '12:00'))).result).toMatchObject({ queued: 0 });
    for (const day of ['2027-01-07', '2027-01-10', '2027-01-13', '2027-01-20']) {
      expect((await run(at(day))).result, day).toMatchObject({ queued: 1 });
    }
    expect((await reminderEvents(world.entry.id)).map((event) => event.offsetDays)).toEqual([
      -3, 0, 3, 10,
    ]);
    expect(jobs.map((job) => (job.data as { offsetDays: number }).offsetDays)).toEqual([
      -3, 0, 3, 10,
    ]);
    const links = await linksOf(world.entry.id);
    const reminders = links.filter((link) => link.channel === 'reminder');
    expect(reminders.map((link) => link.revokedReason)).toEqual([
      'reissued',
      'reissued',
      'reissued',
      null,
    ]);
    // O link copiado pela agência continua valendo.
    expect(links.find((link) => link.id === manual.link.id)?.revokedAt).toBeNull();
  });

  it('atraso aceito de 2 dias: fila parada não manda lembrete velho nem dois de uma vez', async () => {
    const world = await chargeWorld();
    const jobs = captureMailJobs();
    // 09/01: o −3 (07/01 09:10) ainda cabe nos 2 dias; o "no dia" ainda não começou.
    expect((await run(at('2027-01-09'))).result).toMatchObject({ queued: 1 });
    // 11/01: o "no dia" não sai depois do vencimento; o +3 ainda não começou.
    expect((await run(at('2027-01-11'))).result).toMatchObject({ queued: 0 });
    // 16/01: o +3 (13/01) passou dos 2 dias de atraso: não sai.
    expect((await run(at('2027-01-16'))).result).toMatchObject({ queued: 0 });
    // 21/01: o +10 (20/01) sai.
    expect((await run(at('2027-01-21'))).result).toMatchObject({ queued: 1 });
    expect((await reminderEvents(world.entry.id)).map((event) => event.offsetDays)).toEqual([
      -3, 10,
    ]);
    expect(jobs).toHaveLength(2);
  });

  it('mudar o vencimento reabre a régua (o estágio é por vencimento)', async () => {
    const world = await chargeWorld();
    captureMailJobs();
    await run(at('2027-01-07'));
    await getDb()
      .update(financeEntries)
      .set({ dueOn: '2027-01-20' })
      .where(eq(financeEntries.id, world.entry.id));
    expect((await run(at('2027-01-17'))).result).toMatchObject({ queued: 1 });
    expect(
      (await reminderEvents(world.entry.id)).map((event) => [event.offsetDays, event.stageDueOn]),
    ).toEqual([
      [-3, '2027-01-10'],
      [-3, '2027-01-20'],
    ]);
  });

  it('ficam de fora: pausado, adiado, sem e-mail, perfil desligado, cliente arquivado, pago e a pagar', async () => {
    const good = await chargeWorld();
    const paused = await chargeWorld({ entry: { remindersPaused: true } });
    const snoozed = await chargeWorld({ entry: { remindersSnoozedUntil: '2027-01-07' } });
    const noEmail = await chargeWorld({ profile: { contactEmail: null } });
    const profileOff = await chargeWorld({ profile: { remindersEnabled: false } });
    const archived = await chargeWorld();
    await getDb()
      .update(clients)
      .set({ deletedAt: new Date() })
      .where(eq(clients.id, archived.client.id));
    const paid = await chargeWorld();
    await createFinancePayment({ entry: paid.entry });
    const bill = await createFinanceEntry({ direction: 'payable' });
    const jobs = captureMailJobs();

    const { result } = await run(at('2027-01-07'));
    expect(result).toMatchObject({ candidates: 1, queued: 1 });
    expect(jobs.map((job) => job.clientUlid)).toEqual([good.client.ulid]);
    for (const world of [paused, snoozed, noEmail, profileOff, archived, paid]) {
      expect(await reminderEvents(world.entry.id)).toEqual([]);
      expect(await linksOf(world.entry.id)).toEqual([]);
    }
    expect(await reminderEvents(bill.id)).toEqual([]);

    // A pausa por data acaba no dia seguinte ao "até" (08/01 já pode; 07/01 era o último dia).
    expect((await run(at('2027-01-08'))).result).toMatchObject({ queued: 1 });
    expect((await reminderEvents(snoozed.entry.id)).map((event) => event.offsetDays)).toEqual([-3]);
  });

  it('régua desligada nas configurações ou dia fora da régua: nada sai', async () => {
    const world = await chargeWorld();
    const jobs = captureMailJobs();
    await configureReminders({ enabled: false, offsets: [-3, 0, 3, 10] });
    expect((await run(at('2027-01-07'))).result).toMatchObject({
      ran: true,
      enabled: false,
      queued: 0,
    });
    await configureReminders({ enabled: true, offsets: [0, 10] });
    expect((await run(at('2027-01-07'))).result).toMatchObject({ enabled: true, queued: 0 });
    expect((await run(at('2027-01-10'))).result).toMatchObject({ queued: 1 });
    expect(jobs).toHaveLength(1);
    expect((await reminderEvents(world.entry.id)).map((event) => event.offsetDays)).toEqual([0]);
  });

  it('a lista do posts:before-restore pendente para a rotina (nenhum link emitido)', async () => {
    await chargeWorld();
    captureMailJobs();
    await writeRestoreList({
      format: 1,
      point: 'instant:2027-01-04T08:00:00.000Z',
      pointLabel: '2027-01-04 08:00 UTC',
      desde: '2027-01-04 08:00',
      createdAt: '2027-01-04T09:00:00.000Z',
      published: [],
      changed: [],
      erasedClients: [],
      revoked: {
        approvalLinks: [],
        invitations: [],
        acceptedInvitations: [],
        instagramAccounts: [],
        cloudConnections: [],
        people: [],
        memberships: [],
        roleChanges: [],
        galleryLinks: [],
        closedGalleries: [],
      },
      appliedAt: null,
    });
    const { result, log } = await run(at('2027-01-07'));
    expect(result).toEqual({ ran: false, suspended: 'pending' });
    expect(await getDb().select().from(financeChargeLinks)).toEqual([]);
    expect(log.text()).toContain('Lembretes de cobrança parados');
  });

  it('duas execuções ao mesmo tempo mandam um lembrete só', async () => {
    const world = await chargeWorld();
    const jobs = captureMailJobs();
    const [first, second] = await Promise.all([run(at('2027-01-07')), run(at('2027-01-07'))]);
    expect(first.result.ran && second.result.ran).toBe(true);
    expect(jobs).toHaveLength(1);
    expect(await reminderEvents(world.entry.id)).toHaveLength(1);
    const reminderLinks = (await linksOf(world.entry.id)).filter((link) => link.revokedAt === null);
    expect(reminderLinks).toHaveLength(1);
  });

  it('fila recusou o e-mail: registro "não enviado" e o estágio não volta', async () => {
    const world = await chargeWorld();
    refuseMail();
    const { result } = await run(at('2027-01-07'));
    expect(result).toMatchObject({ queued: 0, notQueued: 1 });
    expect((await reminderEvents(world.entry.id)).map((event) => event.outcome)).toEqual([
      'not_queued',
    ]);
    captureMailJobs();
    expect((await run(at('2027-01-08'))).result).toMatchObject({ queued: 0, notDue: 1 });
  });
});

describe('descarte no envio (processSendMail)', () => {
  it('pago depois do enfileiramento: o lembrete não sai', async () => {
    const world = await chargeWorld();
    const jobs = captureMailJobs();
    await run(at('2027-01-07'));
    await createFinancePayment({ entry: world.entry });
    clearSentMail();
    const { outcome, log } = await deliver(jobs[0] as MailJob);
    expect(outcome).toEqual({ sent: 0, skipped: 'not_open' });
    expect(sentMail()).toEqual([]);
    expect(log.text()).not.toContain(world.profile.contactEmail ?? '-');
  });

  it('pausado ou adiado depois do enfileiramento: o lembrete não sai; a cobrança manual sai assim mesmo', async () => {
    const world = await chargeWorld();
    const jobs = captureMailJobs();
    await run(at('2027-01-07'));
    const reminder = jobs[0] as MailJob;
    await getDb()
      .update(financeEntries)
      .set({ remindersSnoozedUntil: '2099-01-01' })
      .where(eq(financeEntries.id, world.entry.id));
    clearSentMail();
    expect((await deliver(reminder)).outcome).toEqual({ sent: 0, skipped: 'paused' });

    // A cobrança enviada pela agência (mesmo link) não respeita a pausa da régua.
    const manual = { ...reminder, template: 'finance-charge' } as MailJob;
    const { offsetDays: _offset, ...manualData } = reminder.data as Record<string, unknown>;
    manual.data = manualData as MailJob['data'];
    expect((await deliver(manual)).outcome).toEqual({ sent: 1 });
    expect(sentMail()).toHaveLength(1);
  });

  it('link revogado, de outro título ou sem referência: não sai; tudo em dia: sai', async () => {
    const world = await chargeWorld();
    const jobs = captureMailJobs();
    await run(at('2027-01-07'));
    const reminder = jobs[0] as MailJob;
    clearSentMail();
    expect((await deliver(reminder)).outcome).toEqual({ sent: 1 });

    const other = await chargeWorld();
    const foreign = await createFinanceChargeLink({ entry: other.entry });
    const crossed = {
      ...reminder,
      data: { ...(reminder.data as object), linkUlid: foreign.link.ulid },
    } as MailJob;
    expect((await deliver(crossed)).outcome).toEqual({ sent: 0, skipped: 'link_invalid' });

    await getDb()
      .update(financeChargeLinks)
      .set({ revokedAt: new Date(), revokedReason: 'manual' })
      .where(eq(financeChargeLinks.entryId, world.entry.id));
    expect((await deliver(reminder)).outcome).toEqual({ sent: 0, skipped: 'link_invalid' });
    expect(sentMail()).toHaveLength(1);

    // Perfil apagado não muda nada aqui (o destinatário já está no job); o título sumido, sim.
    await getDb()
      .delete(financeClientProfiles)
      .where(eq(financeClientProfiles.clientId, world.client.id));
    const orphan = {
      ...reminder,
      data: { ...(reminder.data as object), entryUlid: '01JZZZZZZZZZZZZZZZZZZZZZZZ' },
    } as MailJob;
    expect((await deliver(orphan)).outcome).toEqual({ sent: 0, skipped: 'entry_gone' });
  });
});
