import { mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, getPool } from '@/server/db/client';
import {
  clientUser,
  galleries,
  galleryDownloads,
  galleryEvents,
  galleryItems,
  NotificationType,
  notifications,
} from '@/server/db/schema';
import { getQueue, QueueName } from '@/server/jobs/queues';
import { updateGallerySettings } from '@/server/modules/galleries/actions/settings';
import { enqueueGalleryProofs, proofJobId, proofPaths } from '@/server/modules/galleries/proofs';
import { runGalleryCleanup, runGalleryRoutines } from '@/server/modules/galleries/routines';
import { RESTORE_LIST_PATH, writeRestoreList } from '@/server/modules/publishing/restore-list';
import { resolveStoragePath } from '@/server/storage';
import {
  AppModule,
  GalleryClosedReason,
  GalleryDownloadStatus,
  GalleryEventKind,
  GalleryProofStatus,
  GalleryReviewerRole,
  GalleryStatus,
  RoleName,
} from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createUser,
} from '../../helpers/factories';
import { obliterateQueues, takeActiveJob } from '../../helpers/failed-jobs';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Rotinas das galerias (ESPEC-FASES-2-4, A.11, F.7 e o passo G7): lembretes do prazo às 09:00 do
 * cliente (Recife = 12:00 UTC), prazo vencido, avisos de validade, encerramento das vencidas,
 * .zip vencidos, prévias presas e a limpeza diária — idempotentes (rodar duas vezes não manda nada
 * em dobro) e paradas enquanto a lista do `posts:before-restore` estiver pendente.
 */

setupTemporaryStorage('rj-gallery-routines-');

const RECIFE = 'America/Recife';
const DAY = 86_400_000;

async function eventsOf(galleryId: number, kind: GalleryEventKind) {
  return getDb()
    .select()
    .from(galleryEvents)
    .where(and(eq(galleryEvents.galleryId, galleryId), eq(galleryEvents.kind, kind)));
}

async function galleryRow(id: number) {
  const [row] = await getDb().select().from(galleries).where(eq(galleries.id, id));
  if (row === undefined) throw new Error('galeria sumiu');
  return row;
}

async function routines(now: Date) {
  return runGalleryRoutines({ now, logger: captureLogger().logger });
}

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await rm(resolveStoragePath(RESTORE_LIST_PATH), { force: true });
});

describe('lembretes do prazo de escolha', () => {
  useInlineMail();

  it('saem às 09:00 do cliente (Recife = 12:00 UTC), só para quem decide, uma vez por estágio: rodar de novo na mesma hora ou na seguinte não repete', async () => {
    const client = await createClient({ name: 'Clínica Vida', timezone: RECIFE });
    // Prazo: 15/01/2027 18:00 em Recife (21:00 UTC). O primeiro lembrete é 3 dias antes, às 09:00.
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      title: 'Sessão consultório',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
      expiresAt: new Date('2027-03-15T02:59:59Z'),
    });
    await createGalleryReviewer({ gallery, email: 'ana@clinica.test', name: 'Ana Souza' });
    await createGalleryReviewer({
      gallery,
      email: 'beto@clinica.test',
      role: GalleryReviewerRole.Reviewer,
    });

    // 08:59 em Recife: ainda não.
    expect((await routines(new Date('2027-01-12T11:59:00Z'))).reminders).toBe(0);
    expect(mailsTo('ana@clinica.test')).toEqual([]);

    const first = await routines(new Date('2027-01-12T12:00:00Z'));
    expect(first).toMatchObject({ ran: true, reminders: 1 });
    const [mail] = mailsTo('ana@clinica.test');
    expect(mail?.subject).toBe('Faltam 3 dias para escolher suas fotos — Clínica Vida');
    expect(mail?.text).toContain('Escolha até 15/01/2027 18:00.');
    // Quem só sugere não recebe o lembrete do prazo.
    expect(mailsTo('beto@clinica.test')).toEqual([]);
    expect((await galleryRow(gallery.id)).deadlineReminderStage).toBe(1);

    // A mesma rodada de novo e a hora seguinte: nada em dobro.
    expect((await routines(new Date('2027-01-12T12:00:00Z'))).reminders).toBe(0);
    expect((await routines(new Date('2027-01-12T13:25:00Z'))).reminders).toBe(0);
    expect(mailsTo('ana@clinica.test')).toHaveLength(1);
    const reminders = await eventsOf(gallery.id, GalleryEventKind.ReminderSent);
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.details).toEqual({ kind: 'deadline', stage: 1, recipients: 1 });

    // No dia do prazo, às 09:00 de Recife: o segundo.
    expect((await routines(new Date('2027-01-15T12:05:00Z'))).reminders).toBe(1);
    expect(mailsTo('ana@clinica.test').at(-1)?.subject).toBe(
      'Hoje é o último dia para escolher — Clínica Vida',
    );
  });

  it('duas rotinas ao mesmo tempo mandam o lembrete uma vez só (o estágio é reivindicado na transação)', async () => {
    const client = await createClient({ timezone: RECIFE });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
    });
    await createGalleryReviewer({ gallery, email: 'dupla@clinica.test' });
    const now = new Date('2027-01-12T12:30:00Z');
    const [a, b] = await Promise.all([routines(now), routines(now)]);
    expect(a.reminders + b.reminders).toBe(1);
    expect(mailsTo('dupla@clinica.test')).toHaveLength(1);
  });
});

describe('lembretes: fila parada, prazo novo e quem entra pelo portal', () => {
  useInlineMail();

  it('com a rotina parada até 2 dias depois do prazo, sai só o lembrete "O prazo passou" (os anteriores ficam para trás); parada por mais tempo, nenhum lembrete velho', async () => {
    const client = await createClient({ name: 'Clínica Vida', timezone: RECIFE });
    const late = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
    });
    await createGalleryReviewer({ gallery: late, email: 'ana@clinica.test' });
    const stale = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-13T21:00:00Z'),
    });
    await createGalleryReviewer({ gallery: stale, email: 'velho@clinica.test' });

    // 17/01 09:30 em Recife: 2 dias depois do prazo da primeira; 4 dias depois do da segunda.
    const result = await routines(new Date('2027-01-17T12:30:00Z'));
    expect(result).toMatchObject({ reminders: 1, deadlines: 2 });
    expect(mailsTo('ana@clinica.test').map((mail) => mail.subject)).toEqual([
      'O prazo para escolher passou — Clínica Vida',
    ]);
    expect((await galleryRow(late.id)).deadlineReminderStage).toBe(3);
    expect(mailsTo('velho@clinica.test')).toEqual([]);
    expect((await galleryRow(stale.id)).deadlineReminderStage).toBe(0);
    // A hora seguinte e o dia seguinte: nada mais.
    expect((await routines(new Date('2027-01-17T13:25:00Z'))).reminders).toBe(0);
    expect((await routines(new Date('2027-01-18T12:25:00Z'))).reminders).toBe(0);
    expect(mailsTo('ana@clinica.test')).toHaveLength(1);
  });

  it('prazo novo pela tela zera o estágio: os lembretes saem de novo para o novo prazo, um de cada', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Clínica Vida', timezone: RECIFE });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
      expiresAt: new Date('2027-03-15T02:59:59Z'),
    });
    await createGalleryReviewer({ gallery, email: 'ana@clinica.test' });
    expect((await routines(new Date('2027-01-12T12:00:00Z'))).reminders).toBe(1);

    // A agência dá mais 10 dias (25/01 18:00 em Recife).
    const saved = await updateGallerySettings(await contextFor(owner), {
      galleryUlid: gallery.ulid,
      lockVersion: String(gallery.lockVersion),
      title: gallery.title,
      mode: 'selection',
      includedCount: '25',
      allowExtras: 'on',
      extraPrice: '40,00',
      dueLocal: '2027-01-25T18:00',
      expiresOn: '2027-03-14',
    });
    expect(saved.gallery.deadlineReminderStage).toBe(0);
    expect(saved.gallery.selectionDueAt?.toISOString()).toBe('2027-01-25T21:00:00.000Z');

    // Na mesma hora, nada (o novo "faltam 3 dias" é 22/01 às 09:00).
    expect((await routines(new Date('2027-01-12T13:25:00Z'))).reminders).toBe(0);
    expect((await routines(new Date('2027-01-22T12:00:00Z'))).reminders).toBe(1);
    expect((await routines(new Date('2027-01-22T13:25:00Z'))).reminders).toBe(0);
    const subjects = mailsTo('ana@clinica.test').map((mail) => mail.subject);
    expect(subjects).toEqual([
      'Faltam 3 dias para escolher suas fotos — Clínica Vida',
      'Faltam 3 dias para escolher suas fotos — Clínica Vida',
    ]);
    expect(mailsTo('ana@clinica.test').at(-1)?.text).toContain('Escolha até 25/01/2027 18:00.');
  });

  it('no portal, o lembrete do prazo vai a quem decide agora (aprovador vinculado); quem perdeu o vínculo ou virou visualizador não recebe; com paciente, o aviso de validade não vai ao visualizador', async () => {
    const client = await createClient({ name: 'Clínica Vida', timezone: RECIFE });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
      expiresAt: new Date('2027-03-15T02:59:59Z'),
    });
    const approver = await createUser({
      role: RoleName.ClientAdmin,
      email: 'aprovadora@clinica.test',
      clients: [client],
    });
    const unlinked = await createUser({
      role: RoleName.ClientAdmin,
      email: 'saiu@clinica.test',
      clients: [client],
    });
    // Entrou pelo portal como aprovador e depois virou visualizador: o papel registrado é velho.
    const demoted = await createUser({
      role: RoleName.ClientViewer,
      email: 'rebaixada@clinica.test',
      clients: [client],
    });
    for (const user of [approver, unlinked, demoted]) {
      await createGalleryReviewer({
        gallery,
        userId: user.id,
        email: null,
        name: user.name,
        role: GalleryReviewerRole.Decider,
      });
    }
    await getDb().delete(clientUser).where(eq(clientUser.userId, unlinked.id));

    expect((await routines(new Date('2027-01-12T12:00:00Z'))).reminders).toBe(1);
    const [mail] = mailsTo('aprovadora@clinica.test');
    expect(mail?.text).toContain(`/portal/galerias/${gallery.ulid}`);
    expect(mailsTo('saiu@clinica.test')).toEqual([]);
    expect(mailsTo('rebaixada@clinica.test')).toEqual([]);

    // O aviso de validade vai a todos que ainda veem a galeria (quem sugere também baixa)...
    expect((await routines(new Date('2027-03-07T12:00:00Z'))).expiryNotices).toBe(1);
    expect(mailsTo('rebaixada@clinica.test')).toHaveLength(1);
    expect(mailsTo('saiu@clinica.test')).toEqual([]);

    // ...mas a galeria com paciente o visualizador nem vê.
    const patients = await createGallery({
      clientId: client.id,
      state: 'published',
      containsPatients: true,
      selectionDueAt: null,
      expiresAt: new Date('2027-03-15T02:59:59Z'),
    });
    for (const user of [approver, demoted]) {
      await createGalleryReviewer({
        gallery: patients,
        userId: user.id,
        email: null,
        name: user.name,
        role: GalleryReviewerRole.Reviewer,
      });
    }
    expect((await routines(new Date('2027-03-07T13:25:00Z'))).expiryNotices).toBe(1);
    expect(mailsTo('aprovadora@clinica.test')).toHaveLength(3);
    expect(mailsTo('rebaixada@clinica.test')).toHaveLength(1);
  });
});

describe('prazo vencido', () => {
  useInlineMail();

  it('avisa a equipe (com o módulo Galerias) no app uma vez por prazo; o link expira, nada é apagado e a galeria continua aberta', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ timezone: RECIFE });
    // Gestora do cliente sem o módulo Galerias (P-D14): não recebe; a com o módulo recebe.
    await createUser({
      role: RoleName.Gestor,
      clients: [client],
      modules: [AppModule.Conteudo],
    });
    const withModule = await createUser({
      role: RoleName.Gestor,
      clients: [client],
      modules: [AppModule.Galerias],
    });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
      createdBy: owner.id,
    });
    const item = await createGalleryItem({ gallery });
    const now = new Date('2027-01-15T21:30:00Z');
    expect((await routines(now)).deadlines).toBe(1);
    expect((await routines(now)).deadlines).toBe(0);
    const rows = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.GalleryDeadlinePassed));
    // A gestora com o módulo e quem criou a galeria; a sem o módulo fica de fora.
    expect(rows.map((row) => row.notifiableId).sort((a, b) => a - b)).toEqual(
      [owner.id, withModule.id].sort((a, b) => a - b),
    );
    for (const row of rows) {
      expect(row.data).toMatchObject({ client_ulid: client.ulid, gallery_ulid: gallery.ulid });
      expect(row.data).not.toHaveProperty('locked');
    }
    const events = await eventsOf(gallery.id, GalleryEventKind.DeadlinePassed);
    expect(events).toHaveLength(1);
    expect(events[0]?.details).toEqual({ round: gallery.round });
    const after = await galleryRow(gallery.id);
    expect(after.status).toBe(GalleryStatus.Open);
    expect(after.deadlineHandledAt?.toISOString()).toBe(now.toISOString());
    // Nada é apagado no prazo vencido (G5-D8).
    const [kept] = await getDb().select().from(galleryItems).where(eq(galleryItems.id, item.id));
    expect(kept?.id).toBe(item.id);
  });

  it('o lembrete de 2 dias depois diz que o link expirou e as fotos continuam guardadas, sem botão', async () => {
    const client = await createClient({ name: 'Clínica Vida', timezone: RECIFE });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
    });
    await createGalleryReviewer({ gallery, email: 'ana@clinica.test' });
    await getDb()
      .update(galleries)
      .set({ deadlineReminderStage: 2, deadlineHandledAt: new Date('2027-01-15T22:00:00Z') })
      .where(eq(galleries.id, gallery.id));
    expect((await routines(new Date('2027-01-17T12:00:00Z'))).reminders).toBe(1);
    const mail = mailsTo('ana@clinica.test').at(-1);
    expect(mail?.subject).toBe('O prazo para escolher passou — Clínica Vida');
    expect(mail?.text).toContain(
      'O prazo para escolher terminou em 15/01. Suas fotos continuam guardadas: fale com a',
    );
    expect(mail?.text).toContain('para combinar um novo prazo.');
    expect(mail?.text).not.toContain('/galeria/');
  });
});

describe('validade da galeria', () => {
  useInlineMail();

  it('avisa 7 dias antes (às 09:00 do cliente), não repete, e encerra a vencida com o motivo "expirou" guardando a situação de antes', async () => {
    const client = await createClient({ name: 'Clínica Vida', timezone: RECIFE });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'submitted',
      selectionDueAt: null,
      // Disponível até 20/03/2027 23:59 em Recife (21/03 02:59 UTC).
      expiresAt: new Date('2027-03-21T02:59:00Z'),
    });
    await createGalleryReviewer({ gallery, email: 'ana@clinica.test' });
    await createGalleryReviewer({
      gallery,
      email: 'beto@clinica.test',
      role: GalleryReviewerRole.Reviewer,
    });

    const week = new Date('2027-03-13T12:00:00Z');
    expect((await routines(week)).expiryNotices).toBe(1);
    expect((await routines(week)).expiryNotices).toBe(0);
    // O aviso de validade vai a todos com e-mail (quem sugere também baixa).
    expect(mailsTo('ana@clinica.test')[0]?.subject).toBe(
      'Sua galeria fica disponível até 20/03/2027 — Clínica Vida',
    );
    expect(mailsTo('beto@clinica.test')).toHaveLength(1);

    const expired = new Date('2027-03-21T03:00:00Z');
    expect((await routines(expired)).closed).toBe(1);
    expect((await routines(expired)).closed).toBe(0);
    const closed = await galleryRow(gallery.id);
    expect(closed).toMatchObject({
      status: GalleryStatus.Closed,
      statusBeforeClose: GalleryStatus.Submitted,
      closedReason: GalleryClosedReason.Expired,
    });
    expect(await eventsOf(gallery.id, GalleryEventKind.Closed)).toHaveLength(1);
  });
});

describe('.zip e prévias', () => {
  useInlineMail();

  it('.zip pronto que passou dos 7 dias vira "expired" e o arquivo sai do disco; prévia pendente há mais de 15 min volta para a fila (uma vez por estado)', async () => {
    await obliterateQueues([QueueName.Galleries]);
    const client = await createClient();
    const gallery = await createGallery({ clientId: client.id, state: 'delivered' });
    const zipPath = `clients/${client.id}/galerias/${gallery.ulid}/zip/01K0000000000000000000ZP01.zip`;
    await mkdir(path.dirname(resolveStoragePath(zipPath)), { recursive: true });
    await writeFile(resolveStoragePath(zipPath), 'zip velho');
    const now = new Date();
    const [download] = await getDb()
      .insert(galleryDownloads)
      .values({
        clientId: client.id,
        galleryId: gallery.id,
        releaseVersion: 1,
        status: GalleryDownloadStatus.Ready,
        itemCount: 3,
        estimatedBytes: 9,
        sizeBytes: 9,
        path: zipPath,
        expiresAt: new Date(now.getTime() - 60_000),
      })
      .returning();
    const item = await createGalleryItem({
      gallery,
      proofStatus: GalleryProofStatus.Pending,
    });
    await getPool().query('update gallery_items set updated_at = $1 where id = $2', [
      new Date(now.getTime() - 20 * 60_000),
      item.id,
    ]);
    // Uma pendente recente fica (o job dela ainda pode estar na fila).
    await createGalleryItem({ gallery, proofStatus: GalleryProofStatus.Pending });

    const result = await routines(now);
    expect(result).toMatchObject({ zipsExpired: 1, proofsRequeued: 1 });
    const [row] = await getDb()
      .select()
      .from(galleryDownloads)
      .where(eq(galleryDownloads.id, download?.id ?? 0));
    expect(row?.status).toBe(GalleryDownloadStatus.Expired);
    await expect(readdir(path.dirname(resolveStoragePath(zipPath)))).resolves.toEqual([]);
    const jobs = await getQueue(QueueName.Galleries).getJobs(['waiting', 'delayed', 'prioritized']);
    expect(jobs.map((job) => job.data)).toEqual([
      expect.objectContaining({ itemId: item.id, watermarkHash: gallery.watermarkHash }),
    ]);
    // A passada seguinte não enfileira de novo o mesmo estado (o id do job leva o updated_at).
    await routines(now);
    expect(
      await getQueue(QueueName.Galleries).getJobs(['waiting', 'delayed', 'prioritized']),
    ).toHaveLength(1);
    await obliterateQueues([QueueName.Galleries]);
  });
});

describe('prévia parada com o job em "Jobs falhados" (polimento da Fase 2)', () => {
  /** O job que está esperando na fila `galleries` vira falho (como o worker que lança). */
  async function failNextProofJob(): Promise<string> {
    const active = await takeActiveJob(QueueName.Galleries);
    try {
      await active.fail('Disco cheio');
      return String(active.job.id);
    } finally {
      await active.close();
    }
  }

  async function idsIn(states: Array<'waiting' | 'failed'>): Promise<string[]> {
    const jobs = await getQueue(QueueName.Galleries).getJobs(states);
    return jobs.map((job) => String(job.id)).sort();
  }

  it('a rotina horária tira o job falho do mesmo item e da mesma marca (o do caso de uso e o da tentativa) e põe a prévia de novo na fila; o falho de outro item fica', async () => {
    await obliterateQueues([QueueName.Galleries]);
    const now = new Date();
    const client = await createClient();
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const hash = gallery.watermarkHash;
    const item = await createGalleryItem({ gallery, proofStatus: GalleryProofStatus.Pending });
    const other = await createGalleryItem({ gallery, proofStatus: GalleryProofStatus.Ready });
    const stuckSince = new Date(now.getTime() - 20 * 60_000);
    await getPool().query('update gallery_items set updated_at = $1 where id = $2', [
      stuckSince,
      item.id,
    ]);
    const attempt = proofJobId(item.id, hash, `s${stuckSince.getTime()}`);

    // O job do caso de uso (sem tentativa) falhou: a prova continua "pending".
    expect(await enqueueGalleryProofs([item.id], hash)).toBe(true);
    expect(await failNextProofJob()).toBe(proofJobId(item.id, hash));
    // O falho de outro item (de outra prova) não é da conta desta rotina.
    expect(await enqueueGalleryProofs([other.id], hash)).toBe(true);
    expect(await failNextProofJob()).toBe(proofJobId(other.id, hash));

    // Primeira passada: reenfileira com a tentativa e tira o falho antigo do mesmo item.
    expect((await routines(now)).proofsRequeued).toBe(1);
    expect(await idsIn(['waiting'])).toEqual([attempt]);
    expect(await idsIn(['failed'])).toEqual([proofJobId(other.id, hash)]);

    // O job da tentativa também falha; o item não mudou (o mesmo id na hora seguinte).
    expect(await failNextProofJob()).toBe(attempt);
    expect(await idsIn(['waiting'])).toEqual([]);

    // Passada seguinte: sem a correção o BullMQ ignorava o `add` do mesmo id e a prévia ficava
    // parada; agora o falho sai e o job volta a esperar.
    expect((await routines(new Date(now.getTime() + 3_600_000))).proofsRequeued).toBe(1);
    expect(await idsIn(['waiting'])).toEqual([attempt]);
    expect(await idsIn(['failed'])).toEqual([proofJobId(other.id, hash)]);
    const [job] = await getQueue(QueueName.Galleries).getJobs(['waiting']);
    expect(job?.data).toEqual({ itemId: item.id, watermarkHash: hash });

    // Job ainda esperando (não falho): a passada não o tira nem duplica.
    await routines(new Date(now.getTime() + 7_200_000));
    expect(await idsIn(['waiting'])).toEqual([attempt]);
    await obliterateQueues([QueueName.Galleries]);
  });
});

describe('limpeza diária', () => {
  it('expurga as prévias das galerias encerradas há mais de 90 dias, a trilha velha (365 dias; segurança, 90), as pastas sem galeria e os .zip sem pedido ativo', async () => {
    const now = new Date();
    const client = await createClient();
    const old = await createGallery({ clientId: client.id, state: 'closed' });
    await getPool().query('update galleries set closed_at = $1 where id = $2', [
      new Date(now.getTime() - 91 * DAY),
      old.id,
    ]);
    const item = await createGalleryItem({ gallery: old });
    const paths = proofPaths(client.id, old.ulid, item.ulid, old.watermarkHash);
    for (const file of [paths.proof, paths.grid]) {
      await mkdir(path.dirname(resolveStoragePath(file)), { recursive: true });
      await writeFile(resolveStoragePath(file), 'webp');
    }
    await getPool().query(
      'update gallery_items set proof_path = $1, grid_path = $2 where id = $3',
      [paths.proof, paths.grid, item.id],
    );
    // Encerrada há pouco: as prévias ficam (o "Reativar" as usa).
    const recent = await createGallery({ clientId: client.id, state: 'closed' });
    const recentItem = await createGalleryItem({ gallery: recent, proofPath: 'x/prova.webp' });

    const live = await createGallery({ clientId: client.id, state: 'published' });
    await getDb()
      .insert(galleryEvents)
      .values([
        {
          clientId: client.id,
          galleryId: live.id,
          kind: GalleryEventKind.Opened,
          createdAt: new Date(now.getTime() - 366 * DAY),
        },
        {
          clientId: client.id,
          galleryId: live.id,
          kind: GalleryEventKind.PinFailed,
          createdAt: new Date(now.getTime() - 91 * DAY),
        },
        {
          clientId: client.id,
          galleryId: live.id,
          kind: GalleryEventKind.Opened,
          createdAt: new Date(now.getTime() - 91 * DAY),
        },
      ]);

    // Pasta de galeria que não existe mais (a exclusão não conseguiu apagar) e um .zip sem pedido.
    const orphan = `clients/${client.id}/galerias/01K0000000000000000000GH01`;
    await mkdir(resolveStoragePath(`${orphan}/prova`), { recursive: true });
    await writeFile(resolveStoragePath(`${orphan}/prova/a.webp`), 'x');
    const stray = `clients/${client.id}/galerias/${live.ulid}/zip/01K0000000000000000000ZP02.zip`;
    await mkdir(path.dirname(resolveStoragePath(stray)), { recursive: true });
    await writeFile(resolveStoragePath(stray), 'zip sem pedido');
    const twoHoursAgo = new Date(now.getTime() - 2 * 3_600_000);
    for (const target of [resolveStoragePath(orphan), resolveStoragePath(stray)]) {
      await utimes(target, twoHoursAgo, twoHoursAgo);
    }

    const result = await runGalleryCleanup({ now, logger: captureLogger().logger });
    expect(result).toEqual({
      ran: true,
      proofsPurged: 1,
      proofFiles: 2,
      events: 2,
      folders: 1,
      zipFiles: 1,
      mediaPurged: 0,
      purgedPhotos: 0,
      purgeRetried: 0,
    });
    const [purged] = await getDb().select().from(galleryItems).where(eq(galleryItems.id, item.id));
    expect(purged).toMatchObject({
      proofPath: null,
      gridPath: null,
      proofStatus: GalleryProofStatus.Pending,
    });
    const [kept] = await getDb()
      .select()
      .from(galleryItems)
      .where(eq(galleryItems.id, recentItem.id));
    expect(kept?.proofPath).toBe('x/prova.webp');
    const remaining = await getDb()
      .select()
      .from(galleryEvents)
      .where(eq(galleryEvents.galleryId, live.id));
    expect(remaining.map((event) => event.kind)).toEqual([GalleryEventKind.Opened]);
    await expect(
      readdir(resolveStoragePath(`clients/${client.id}/galerias`)),
    ).resolves.not.toContain('01K0000000000000000000GH01');

    // De novo: nada a fazer.
    expect(await runGalleryCleanup({ now, logger: captureLogger().logger })).toEqual({
      ran: true,
      proofsPurged: 0,
      proofFiles: 0,
      events: 0,
      folders: 0,
      zipFiles: 0,
      mediaPurged: 0,
      purgedPhotos: 0,
      purgeRetried: 0,
    });
  });
});

describe('lista do posts:before-restore pendente', () => {
  useInlineMail();

  it('as duas rotinas param (nada é enviado, encerrado nem apagado) e dizem por quê no log', async () => {
    const client = await createClient({ timezone: RECIFE });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
      expiresAt: new Date('2027-01-10T00:00:00Z'),
    });
    await createGalleryReviewer({ gallery, email: 'ana@clinica.test' });
    await writeRestoreList({
      format: 1,
      point: 'instant:2027-01-10T08:00:00.000Z',
      pointLabel: '2027-01-10 08:00 UTC',
      desde: '2027-01-10 08:00',
      createdAt: '2027-01-10T09:00:00.000Z',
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
    const capture = captureLogger();
    const result = await runGalleryRoutines({
      now: new Date('2027-01-12T12:00:00Z'),
      logger: capture.logger,
    });
    expect(result).toEqual({
      ran: false,
      suspended: 'pending',
      reminders: 0,
      deadlines: 0,
      expiryNotices: 0,
      closed: 0,
      zipsExpired: 0,
      proofsRequeued: 0,
      purgeNotices: 0,
    });
    expect(capture.text()).toContain('Rotina das galerias parada');
    expect(mailsTo('ana@clinica.test')).toEqual([]);
    expect((await galleryRow(gallery.id)).status).toBe(GalleryStatus.Open);
    expect(
      await runGalleryCleanup({ now: new Date(), logger: captureLogger().logger }),
    ).toMatchObject({ ran: false, suspended: 'pending' });
  });

  it('com a lista ilegível também param (nada é enviado nem encerrado) e dizem por quê no log', async () => {
    const client = await createClient({ timezone: RECIFE });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
      expiresAt: new Date('2027-01-10T00:00:00Z'),
    });
    await createGalleryReviewer({ gallery, email: 'ana@clinica.test' });
    const file = resolveStoragePath(RESTORE_LIST_PATH);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{ isto não é a lista');
    const capture = captureLogger();
    const result = await runGalleryRoutines({
      now: new Date('2027-01-12T12:00:00Z'),
      logger: capture.logger,
    });
    expect(result).toMatchObject({ ran: false, suspended: 'invalid', reminders: 0, closed: 0 });
    expect(capture.text()).toContain('Rotina das galerias parada');
    expect(mailsTo('ana@clinica.test')).toEqual([]);
    expect((await galleryRow(gallery.id)).status).toBe(GalleryStatus.Open);
    expect(
      await runGalleryCleanup({ now: new Date(), logger: captureLogger().logger }),
    ).toMatchObject({ ran: false, suspended: 'invalid' });
  });
});
