import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  galleries,
  galleryComments,
  galleryDownloads,
  galleryEvents,
  galleryItems,
  galleryReviewers,
  gallerySelectionItems,
  gallerySubmissions,
  gallerySuggestions,
  NotificationType,
  notifications,
} from '@/server/db/schema';
import { getQueue, JobName, QUEUE_NAMES, QueueName } from '@/server/jobs/queues';
import { setGalleryPin } from '@/server/modules/galleries/actions/pin';
import { galleryStorageFolder, proofPaths } from '@/server/modules/galleries/proofs';
import { runGalleryRoutines } from '@/server/modules/galleries/routines';
import { eraseClient } from '@/server/modules/lgpd/erase';
import { startClientExport } from '@/server/modules/lgpd/export';
import { resolveStoragePath } from '@/server/storage';
import {
  GalleryDownloadStatus,
  GalleryEventKind,
  GalleryReviewerRole,
  RoleName,
} from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createGallerySubmission,
  createUser,
} from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { captureLogger } from '../../helpers/log-capture';
import { setupTemporaryStorage } from '../../helpers/media';
import { readZip } from '../../helpers/zip';

/**
 * Galerias na LGPD (ESPEC-FASES-2-4, A.14): a exportação leva as nove tabelas das galerias em JSON
 * — sem o PIN cifrado, o link pessoal (hash e cópia cifrada), o hash da marca e os caminhos das
 * prévias e do .zip — e nenhum arquivo de galeria; a exclusão definitiva apaga as linhas e a pasta
 * das galerias do cliente, sem tocar nas de outro.
 */

setupTemporaryStorage('rj-gallery-lgpd-');

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

async function writeStorage(relative: string, content: string): Promise<void> {
  const file = resolveStoragePath(relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function exists(relative: string): Promise<boolean> {
  try {
    await access(resolveStoragePath(relative));
    return true;
  } catch {
    return false;
  }
}

async function seed() {
  const owner = await createUser({ role: RoleName.Owner });
  const ctx = await contextFor(owner);
  const client = await createClient({ name: 'Clínica Vida' });
  const other = await createClient({ name: 'Outra' });
  const gallery = await createGallery({
    clientId: client.id,
    state: 'published',
    title: 'Sessão consultório',
  });
  const { pin } = await setGalleryPin(ctx, { galleryUlid: gallery.ulid, enabled: 'on' });
  const item = await createGalleryItem({ gallery });
  const paths = proofPaths(client.id, gallery.ulid, item.ulid, gallery.watermarkHash);
  await getDb()
    .update(galleryItems)
    .set({ proofPath: paths.proof, gridPath: paths.grid })
    .where(eq(galleryItems.id, item.id));
  await writeStorage(paths.proof, 'PROVA-WEBP');
  await writeStorage(paths.grid, 'GRADE-WEBP');
  const decider = await createGalleryReviewer({ gallery, email: 'ana@clinica.test' });
  const suggester = await createGalleryReviewer({
    gallery,
    email: 'beto@clinica.test',
    role: GalleryReviewerRole.Reviewer,
  });
  await getDb().insert(gallerySelectionItems).values({
    clientId: client.id,
    galleryId: gallery.id,
    itemId: item.id,
    addedByReviewerId: decider.reviewer.id,
  });
  await getDb().insert(gallerySuggestions).values({
    clientId: client.id,
    galleryId: gallery.id,
    itemId: item.id,
    reviewerId: suggester.reviewer.id,
  });
  await getDb().insert(galleryComments).values({
    clientId: client.id,
    galleryId: gallery.id,
    itemId: item.id,
    reviewerId: decider.reviewer.id,
    authorName: 'Ana',
    body: 'Clarear um pouco',
  });
  await createGallerySubmission({ gallery, items: [item], reviewerId: decider.reviewer.id });
  await getDb().insert(galleryEvents).values({
    clientId: client.id,
    galleryId: gallery.id,
    kind: GalleryEventKind.Opened,
    reviewerId: decider.reviewer.id,
  });
  const zipPath = `${galleryStorageFolder(client.id, gallery.ulid)}/zip/01K0000000000000000000ZP03.zip`;
  await writeStorage(zipPath, 'ZIP-DA-GALERIA');
  await getDb()
    .insert(galleryDownloads)
    .values({
      clientId: client.id,
      galleryId: gallery.id,
      releaseVersion: 1,
      status: GalleryDownloadStatus.Ready,
      itemCount: 1,
      estimatedBytes: 14,
      sizeBytes: 14,
      path: zipPath,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  const otherGallery = await createGallery({ clientId: other.id, title: 'Galeria da Outra' });
  const otherItem = await createGalleryItem({ gallery: otherGallery });
  const otherProof = proofPaths(other.id, otherGallery.ulid, otherItem.ulid, 'a'.repeat(64));
  await writeStorage(otherProof.proof, 'PROVA-DA-OUTRA');
  const [stored] = await getDb().select().from(galleries).where(eq(galleries.id, gallery.id));
  const [storedDecider] = await getDb()
    .select()
    .from(galleryReviewers)
    .where(eq(galleryReviewers.id, decider.reviewer.id));
  return {
    ctx,
    client,
    other,
    gallery,
    item,
    paths,
    zipPath,
    otherGallery,
    otherProof,
    secrets: [
      pin ?? '',
      stored?.pinEncrypted ?? '',
      gallery.watermarkHash,
      decider.token ?? '',
      suggester.token ?? '',
      storedDecider?.tokenHash ?? '',
      storedDecider?.tokenEncrypted ?? '',
      paths.proof,
      zipPath,
    ],
  };
}

async function exportZip(ctx: Awaited<ReturnType<typeof seed>>['ctx'], clientUlid: string) {
  const result = await startClientExport(ctx, clientUlid, { logger: captureLogger().logger });
  const chunks: Uint8Array[] = [];
  const reader = result.stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return readZip(Buffer.concat(chunks));
}

describe('galerias na LGPD', () => {
  it('a exportação leva as nove tabelas das galerias, sem segredo nem caminho interno e sem arquivo de galeria; nada do outro cliente', async () => {
    const s = await seed();
    expect(s.secrets.every((secret) => secret.length > 0)).toBe(true);
    const zip = await exportZip(s.ctx, s.client.ulid);

    const [row] = zip.json<Array<Record<string, unknown>>>('galerias.json');
    expect(row).toMatchObject({ ulid: s.gallery.ulid, title: 'Sessão consultório' });
    for (const key of ['pin_encrypted', 'watermark_hash', 'selection_version', 'lock_version']) {
      expect(row, key).not.toHaveProperty(key);
    }
    const people = zip.json<Array<Record<string, unknown>>>('galerias_pessoas.json');
    expect(people.map((person) => person.email).sort()).toEqual([
      'ana@clinica.test',
      'beto@clinica.test',
    ]);
    for (const person of people) {
      expect(person).not.toHaveProperty('token_hash');
      expect(person).not.toHaveProperty('token_encrypted');
    }
    const [item] = zip.json<Array<Record<string, unknown>>>('galerias_itens.json');
    expect(item).toMatchObject({ ulid: s.item.ulid });
    expect(item).not.toHaveProperty('proof_path');
    expect(item).not.toHaveProperty('grid_path');
    const [download] = zip.json<Array<Record<string, unknown>>>('galerias_downloads.json');
    expect(download).toMatchObject({ status: 'ready', item_count: 1 });
    expect(download).not.toHaveProperty('path');
    expect(zip.json<unknown[]>('galerias_escolhas.json')).toHaveLength(1);
    expect(zip.json<unknown[]>('galerias_sugestoes.json')).toHaveLength(1);
    expect(zip.json<Array<{ body: string }>>('galerias_comentarios.json')[0]?.body).toBe(
      'Clarear um pouco',
    );
    expect(zip.json<unknown[]>('galerias_envios.json')).toHaveLength(1);
    expect(
      zip.json<Array<{ kind: string }>>('galerias_eventos.json').map((event) => event.kind),
    ).toContain('opened');

    // Nenhum arquivo de galeria (prova, grade, .zip) e nenhum segredo em parte alguma do zip.
    expect(zip.names.filter((name) => !name.endsWith('.json') && name !== 'LEIA-ME.txt')).toEqual(
      [],
    );
    const everything = zip.names.map((name) => zip.text(name)).join('\n');
    for (const secret of s.secrets) {
      expect(everything, `segredo no zip: ${secret.slice(0, 12)}…`).not.toContain(secret);
    }
    expect(everything).not.toContain('PROVA-WEBP');
    expect(everything).not.toContain('ZIP-DA-GALERIA');
    expect(everything).not.toContain('Galeria da Outra');
    expect(everything).not.toContain(s.otherGallery.ulid);
    expect(zip.text('LEIA-ME.txt')).toContain('galerias');
  });

  it('a exclusão definitiva apaga as linhas das nove tabelas e a pasta das galerias do cliente; as do outro cliente ficam', async () => {
    const s = await seed();
    const result = await eraseClient(s.client.id, {
      causerId: null,
      logger: captureLogger().logger,
    });
    expect(result).toBeTruthy();
    const db = getDb();
    for (const table of [
      galleries,
      galleryItems,
      galleryReviewers,
      gallerySelectionItems,
      gallerySuggestions,
      galleryComments,
      gallerySubmissions,
      galleryEvents,
      galleryDownloads,
    ]) {
      const rows = await db.select({ clientId: table.clientId }).from(table);
      expect(rows.every((r) => r.clientId === s.other.id)).toBe(true);
    }
    expect(await db.select().from(galleries)).toHaveLength(1);
    expect(await exists(s.paths.proof)).toBe(false);
    expect(await exists(s.zipPath)).toBe(false);
    expect(await exists(galleryStorageFolder(s.client.id, s.gallery.ulid))).toBe(false);
    expect(await exists(s.otherProof.proof)).toBe(true);
  });
  it('a exclusão tira da fila os e-mails das galerias do cliente (pelo marcador do cliente e pelo ULID da galeria) e apaga os avisos de prazo vencido; os do outro cliente ficam', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Clínica Que Sai', timezone: 'America/Recife' });
    const other = await createClient({ name: 'Clínica Que Fica', timezone: 'America/Recife' });
    const now = new Date('2027-01-12T12:00:00Z');
    const reminded = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
    });
    await createGalleryReviewer({ gallery: reminded, email: 'ana@sai.test' });
    const late = await createGallery({
      clientId: client.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-12T11:00:00Z'),
      createdBy: owner.id,
    });
    const kept = await createGallery({
      clientId: other.id,
      state: 'published',
      selectionDueAt: new Date('2027-01-15T21:00:00Z'),
    });
    await createGalleryReviewer({ gallery: kept, email: 'bia@fica.test' });
    expect(await runGalleryRoutines({ now, logger: captureLogger().logger })).toMatchObject({
      reminders: 2,
      deadlines: 1,
    });
    // Um e-mail antigo que só cita a galeria (sem o marcador do cliente) também sai.
    const mail = getQueue(QueueName.Mail);
    await mail.add(JobName.SendMail, {
      template: 'gallery-zip-ready',
      to: ['velho@sai.test'],
      data: { galleryUlid: late.ulid },
    });
    const queued = async () =>
      (await mail.getJobs(['waiting', 'delayed', 'prioritized', 'failed'], 0, -1))
        .filter((job) => job !== undefined)
        .map((job) => `${job.data.template} → ${job.data.to.join(',')}`)
        .sort();
    expect(await queued()).toEqual([
      'gallery-reminder → ana@sai.test',
      'gallery-reminder → bia@fica.test',
      'gallery-zip-ready → velho@sai.test',
    ]);
    const deadlineNotices = () =>
      getDb()
        .select()
        .from(notifications)
        .where(eq(notifications.type, NotificationType.GalleryDeadlinePassed));
    expect(await deadlineNotices()).toHaveLength(1);

    await eraseClient(client.id, { causerId: owner.id, logger: captureLogger().logger });
    expect(await queued()).toEqual(['gallery-reminder → bia@fica.test']);
    expect(await deadlineNotices()).toEqual([]);
    await obliterateQueues(QUEUE_NAMES);
  });
});
