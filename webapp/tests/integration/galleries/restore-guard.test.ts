import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { and, eq, inArray } from 'drizzle-orm';
import pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, getPool } from '@/server/db/client';
import { galleries, galleryEvents, galleryReviewers } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { resolveGalleryLink } from '@/server/modules/galleries/access';
import {
  closeGallery,
  deleteGallery,
  reactivateGallery,
} from '@/server/modules/galleries/actions/lifecycle';
import { setGalleryPin } from '@/server/modules/galleries/actions/pin';
import {
  issueReviewerLink,
  removeGalleryReviewer,
  revokeReviewerLink,
} from '@/server/modules/galleries/actions/reviewers';
import { RESTORE_LIST_PATH, restoreListState } from '@/server/modules/publishing/restore-list';
import { resolveStoragePath } from '@/server/storage';
import { GalleryClosedReason, GalleryEventKind, GalleryStatus, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis, withDatabase } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryReviewer,
  createUser,
} from '../../helpers/factories';
import { captureLogger } from '../../helpers/log-capture';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Galerias na proteção do banco que volta para trás (ESPEC-FASES-2-4, A.15; DEPLOY.md 8.4), com o
 * `docker/backup.sh` de verdade e a restauração como o DEPLOY.md manda. O link desativado, o link
 * reemitido (o token velho volta com o banco), o PIN trocado (o PIN velho volta) e a pessoa tirada
 * da galeria (volta com o link) depois do backup são desativados de novo pelo `posts:after-restore`;
 * a galeria encerrada depois do backup volta a ser encerrada. O que mudou antes do backup e a
 * galeria encerrada e reativada depois dele ficam como estão.
 */

setupTemporaryStorage('rj-gallery-guard-');

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const BACKUP_SCRIPT = path.join(root, 'docker', 'backup.sh');

const NOW = new Date('2026-12-05T10:00:00Z');
const at = (hhmm: string) => new Date(`2026-12-05T${hhmm}:00Z`);
/** O nome do arquivo diz a hora (UTC) do começo do pg_dump: 08:30. */
const BACKUP = 'recjota-20261205-083000.sql.gz';

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await rm(resolveStoragePath(RESTORE_LIST_PATH), { force: true });
});

function cli(now: Date = NOW) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (t) => out.push(t), err: (t) => err.push(t), ask: null };
  return {
    out,
    err,
    run: (...argv: string[]) =>
      runCli(argv, io, { now: () => now, logger: captureLogger().logger }),
  };
}

function pgEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const url = new URL(getEnv().DATABASE_URL);
  return {
    NODE_ENV: 'test',
    PATH: process.env.PATH,
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.slice(1),
    ...extra,
  };
}

async function backupNow(): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), 'rj-gallery-guard-backup-'));
  try {
    await run('sh', [BACKUP_SCRIPT, 'once'], {
      env: pgEnv({ BACKUP_DIR: dir, BACKUP_RETENTION_DAYS: '14' }),
      timeout: 60_000,
    });
    const [file] = (await readdir(dir)).filter((name) => name.endsWith('.sql.gz'));
    return gunzipSync(readFileSync(path.join(dir, file ?? '')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function restore(dump: Buffer): Promise<void> {
  await closeDb();
  const url = getEnv().DATABASE_URL;
  const name = new URL(url).pathname.slice(1);
  const admin = new pg.Client({ connectionString: withDatabase(url, 'postgres') });
  await admin.connect();
  try {
    await admin.query(`drop database "${name}" with (force)`);
    await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }
  const psql = spawn('psql', ['-q', '-v', 'ON_ERROR_STOP=1'], { env: pgEnv() });
  let stderr = '';
  psql.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  psql.stdin.end(dump);
  const code = await new Promise<number | null>((resolve) => psql.on('exit', resolve));
  expect(code, stderr).toBe(0);
}

async function reviewersByUlid(ulids: readonly string[]) {
  const rows = await getDb()
    .select()
    .from(galleryReviewers)
    .where(inArray(galleryReviewers.ulid, [...ulids]));
  return new Map(rows.map((row) => [row.ulid, row]));
}

async function galleryRow(id: number) {
  const [row] = await getDb().select().from(galleries).where(eq(galleries.id, id));
  if (row === undefined) throw new Error('galeria sumiu');
  return row;
}

describe('posts:before-restore e posts:after-restore com galerias', () => {
  it('link desativado, reemitido, PIN trocado e pessoa tirada depois do backup voltam com o banco e são desativados de novo; a galeria encerrada depois (e a encerrada e excluída depois) volta a ser encerrada; o que mudou antes do backup e a reativada ficam; rodar de novo não muda nada', async () => {
    const owner = await createUser({ name: 'Olga Dona', role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const client = await createClient({ name: 'Clínica Vida' });
    const main = await createGallery({ clientId: client.id, state: 'published', title: 'Sessão' });
    const revoked = await createGalleryReviewer({ gallery: main, email: 'ana@clinica.test' });
    const reissued = await createGalleryReviewer({ gallery: main, email: 'beto@clinica.test' });
    const untouched = await createGalleryReviewer({ gallery: main, email: 'caio@clinica.test' });
    const removed = await createGalleryReviewer({ gallery: main, email: 'dora@clinica.test' });
    const oldRevoked = await createGalleryReviewer({ gallery: main, email: 'eva@clinica.test' });
    const pinned = await createGallery({ clientId: client.id, state: 'published' });
    const pinReviewer = await createGalleryReviewer({
      gallery: pinned,
      email: 'fabi@clinica.test',
    });
    const closedAfter = await createGallery({ clientId: client.id, state: 'published' });
    const reactivated = await createGallery({ clientId: client.id, state: 'published' });
    const closedBefore = await createGallery({ clientId: client.id, state: 'closed' });
    // Encerrada e excluída depois do backup: some do banco atual, mas volta no ar com a restauração.
    const closedThenDeleted = await createGallery({
      clientId: client.id,
      state: 'published',
      title: 'Sessão excluída',
    });
    // Tudo isto antes do backup (08:30).
    await getPool().query('update gallery_reviewers set token_issued_at = $1', [at('07:00')]);
    await getPool().query('update gallery_reviewers set link_revoked_at = $1 where id = $2', [
      at('07:10'),
      oldRevoked.reviewer.id,
    ]);
    await getPool().query('update galleries set closed_at = $1 where id = $2', [
      at('07:20'),
      closedBefore.id,
    ]);
    const dump = await backupNow();

    // Depois do backup, a agência mexe nos acessos das galerias.
    await revokeReviewerLink(ctx, { reviewerUlid: revoked.reviewer.ulid }, at('09:00'));
    await issueReviewerLink(ctx, { reviewerUlid: reissued.reviewer.ulid }, at('09:05'));
    await setGalleryPin(ctx, { galleryUlid: pinned.ulid, enabled: 'on' }, at('09:10'));
    await removeGalleryReviewer(ctx, { reviewerUlid: removed.reviewer.ulid });
    await closeGallery(ctx, { galleryUlid: closedAfter.ulid }, at('09:15'));
    await closeGallery(ctx, { galleryUlid: reactivated.ulid }, at('09:20'));
    await reactivateGallery(ctx, { galleryUlid: reactivated.ulid }, at('09:25'));
    await closeGallery(ctx, { galleryUlid: closedThenDeleted.ulid }, at('09:30'));
    await deleteGallery(ctx, {
      galleryUlid: closedThenDeleted.ulid,
      confirmTitle: 'Sessão excluída',
    });

    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out[0]).toBe(
      'Acessos retirados desde 2026-12-05 08:30 UTC, que voltariam a valer com o banco: 4 link(s) de galeria desativado(s) e 2 galeria(s) encerrada(s). O posts:after-restore os retira de novo.',
    );
    const stored = JSON.parse(readFileSync(resolveStoragePath(RESTORE_LIST_PATH), 'utf8')) as {
      revoked: { galleryLinks: string[]; closedGalleries: string[] };
    };
    expect([...stored.revoked.galleryLinks].sort()).toEqual(
      [revoked, reissued, removed, pinReviewer].map((r) => r.reviewer.ulid).sort(),
    );
    expect([...stored.revoked.closedGalleries].sort()).toEqual(
      [closedAfter.ulid, closedThenDeleted.ulid].sort(),
    );

    await restore(dump);
    await resetRedis();
    // Tudo voltou com o banco: o link desativado vale, a pessoa tirada voltou, a galeria abriu.
    const back = await reviewersByUlid([revoked.reviewer.ulid, removed.reviewer.ulid]);
    expect(back.get(revoked.reviewer.ulid)?.linkRevokedAt).toBeNull();
    expect(back.get(removed.reviewer.ulid)?.linkRevokedAt).toBeNull();
    expect((await galleryRow(closedAfter.id)).status).toBe(GalleryStatus.Open);
    expect((await galleryRow(closedThenDeleted.id)).status).toBe(GalleryStatus.Open);
    expect(
      (await resolveGalleryLink(revoked.token ?? '', { now: NOW, sessionValue: null })).state,
    ).not.toBe('revoked');

    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out).toEqual([
      'Acessos retirados depois de 2026-12-05 08:30 UTC, retirados de novo: 4 link(s) de galeria desativado(s) e 2 galeria(s) encerrada(s). 0 sessão(ões) encerrada(s): todos entram de novo.',
      'Pronto: nenhum post da lista volta a sair pelo worker. 0 cancelado(s), 0 de volta a rascunho, 0 sem mudança, 0 cliente(s) excluído(s) de novo, 6 acesso(s) retirado(s) de novo e 0 sessão(ões) encerrada(s). Agora confira o posts:due antes de ligar o worker.',
    ]);
    const rows = await reviewersByUlid(
      [revoked, reissued, untouched, removed, oldRevoked, pinReviewer].map((r) => r.reviewer.ulid),
    );
    for (const target of [revoked, reissued, removed, pinReviewer]) {
      expect(rows.get(target.reviewer.ulid)?.linkRevokedAt?.toISOString()).toBe(NOW.toISOString());
    }
    expect(rows.get(untouched.reviewer.ulid)?.linkRevokedAt).toBeNull();
    expect(rows.get(oldRevoked.reviewer.ulid)?.linkRevokedAt?.toISOString()).toBe(
      at('07:10').toISOString(),
    );
    // Os tokens que voltaram com o banco não abrem mais; o de quem não mudou continua abrindo.
    for (const target of [revoked, reissued, removed]) {
      expect(
        (await resolveGalleryLink(target.token ?? '', { now: NOW, sessionValue: null })).state,
      ).toBe('revoked');
    }
    expect(
      (await resolveGalleryLink(untouched.token ?? '', { now: NOW, sessionValue: null })).state,
    ).not.toBe('revoked');
    expect(await galleryRow(closedAfter.id)).toMatchObject({
      status: GalleryStatus.Closed,
      statusBeforeClose: GalleryStatus.Open,
      closedReason: GalleryClosedReason.Agency,
      closedAt: NOW,
    });
    expect(await galleryRow(closedThenDeleted.id)).toMatchObject({
      status: GalleryStatus.Closed,
      statusBeforeClose: GalleryStatus.Open,
      closedReason: GalleryClosedReason.Agency,
    });
    // A reativada depois do backup volta aberta (a restauração a traz assim) e fica; a encerrada
    // antes do backup continua como estava.
    expect((await galleryRow(reactivated.id)).status).toBe(GalleryStatus.Open);
    expect(await galleryRow(closedBefore.id)).toMatchObject({
      status: GalleryStatus.Closed,
      closedAt: at('07:20'),
    });
    const events = await getDb()
      .select()
      .from(galleryEvents)
      .where(
        and(
          eq(galleryEvents.clientId, client.id),
          inArray(galleryEvents.kind, [GalleryEventKind.LinkRevoked, GalleryEventKind.Closed]),
        ),
      );
    expect(events.map((event) => [event.kind, event.details])).toEqual(
      expect.arrayContaining([
        [GalleryEventKind.Closed, { reason: 'restore' }],
        [GalleryEventKind.LinkRevoked, { reason: 'restore' }],
      ]),
    );
    expect(events).toHaveLength(6);

    // De novo: nada a retirar.
    const again = cli();
    expect(await again.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    expect(again.out.at(-1)).toContain('0 acesso(s) retirado(s) de novo e 0 sessão(ões)');
  });

  it('a lista guardada antes das galerias (sem os campos delas) continua legível: nenhuma galeria a retirar', async () => {
    const file = resolveStoragePath(RESTORE_LIST_PATH);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      JSON.stringify({
        format: 1,
        point: 'instant:2026-12-05T08:30:00.000Z',
        pointLabel: '2026-12-05 08:30 UTC',
        createdAt: '2026-12-05T09:40:00.000Z',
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
        },
        appliedAt: null,
      }),
    );
    const state = await restoreListState();
    expect(state.kind).toBe('pending');
    if (state.kind !== 'pending') return;
    expect(state.list.revoked.galleryLinks).toEqual([]);
    expect(state.list.revoked.closedGalleries).toEqual([]);
  });
});

describe('posts:laravel-rollback com galerias', () => {
  it('avisa que as galerias saem do ar com a volta (elas só existem no sistema novo) e o SQL do Laravel não cita link de galeria nem galeria encerrada', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const client = await createClient();
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const { reviewer } = await createGalleryReviewer({ gallery });
    await revokeReviewerLink(ctx, { reviewerUlid: reviewer.ulid });
    await closeGallery(ctx, { galleryUlid: gallery.ulid });
    await createGallery({ clientId: client.id });

    const rollback = cli(new Date());
    expect(await rollback.run('posts:laravel-rollback'), rollback.err.join()).toBe(EXIT.ok);
    const text = rollback.out.join('\n');
    expect(text).toContain(
      '2 galeria(s) só existem no sistema novo: com a volta ao Laravel, as galerias saem do ar',
    );
    expect(text).not.toContain('link(s) de galeria');
    expect(text).not.toContain('galeria(s) encerrada(s)');
    expect(text).not.toMatch(/galler/i);
  });

  it('sem galeria, nenhum aviso de galeria', async () => {
    const rollback = cli(new Date());
    expect(await rollback.run('posts:laravel-rollback'), rollback.err.join()).toBe(EXIT.ok);
    expect(rollback.out.join('\n')).not.toContain('galeria');
  });
});
