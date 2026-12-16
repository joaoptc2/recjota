import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, getPool } from '@/server/db/client';
import { activityLog, posts, postVersions } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { CLI_TEXT, type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { transitionPost } from '@/server/modules/posts/transition';
import { dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import { RESTORE_LIST_PATH } from '@/server/modules/publishing/restore-guard';
import { resolveStoragePath } from '@/server/storage';
import { PostStatus } from '@/shared/enums';
import { GUARD_TEXT } from '@/shared/rules/restore-guard';
import {
  approvalScenario,
  approvalsOf,
  linksOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { resetDb, resetRedis, withDatabase } from '../../helpers/db';
import { createPost, type PostRow } from '../../helpers/factories';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Proteção contra publicar em dobro quando o banco volta para trás (DEPLOY.md 8.4 e 6.9;
 * ARQUITETURA §32), com o `docker/backup.sh` de verdade (pg_dump) e a restauração como o
 * DEPLOY.md manda: banco apagado e recriado, `psql -v ON_ERROR_STOP=1` com o dump.
 *
 * O caso que a rodada de verificação achou: um post "Aguardando cliente" na hora do backup,
 * aprovado e publicado depois, volta "Aguardando cliente" — com o link de aprovação valendo —, o
 * `posts:due` não o mostra e o `posts:cancel` o recusava. Aprovado de novo, ele sairia outra vez.
 */

setupTemporaryStorage('rj-guard-');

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

/** `docker compose exec backup backup.sh once`: o dump do banco deste teste. */
async function backupNow(): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), 'rj-guard-backup-'));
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

/** DEPLOY.md 8.4: o banco apagado e recriado, e o dump carregado com ON_ERROR_STOP. */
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

async function publish(post: PostRow, publishedAt: Date): Promise<void> {
  const current = await reloadPost(post);
  const publishing = await transitionPost(getDb(), current, PostStatus.Publishing);
  await transitionPost(getDb(), publishing, PostStatus.Published, {
    publishedAt,
    externalPostId: `1790${post.id}`,
  });
}

async function awaitingPost() {
  const s = await approvalScenario();
  const post = await readyPost(s.client.id, s.account.id, {
    caption: 'Promoção de Natal',
    scheduledAt: new Date('2026-12-20T15:00:00Z'),
  });
  const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, at('07:00'));
  const link = sent.links.find((issued) => issued.recipientEmail === s.approver?.email);
  if (link === undefined || s.approver === undefined) {
    throw new Error('cenário sem link do aprovador');
  }
  expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);
  return { s, post, token: tokenOf(link.url), approverEmail: s.approver.email };
}

describe('posts:before-restore e posts:after-restore (restaurar um backup do banco, DEPLOY.md 8.4)', () => {
  useInlineMail();

  it('o post "Aguardando cliente" na hora do backup, aprovado e publicado depois, volta aguardando com o link valendo; o after-restore o cancela, revoga o link, a aprovação é recusada, o lembrete não sai e o despachante não o pega; o alterado volta a rascunho; o criado depois não existe', async () => {
    const { s, post: awaiting, token, approverEmail } = await awaitingPost();
    const scheduled = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'scheduled',
      scheduledAt: new Date('2026-12-18T12:00:00Z'),
    });
    const old = await createPost({
      clientId: s.client.id,
      state: 'published',
      publishedAt: new Date('2026-12-01T12:00:00Z'),
    });
    // Tudo isto aconteceu antes do backup.
    await getPool().query('update posts set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();

    // Depois do backup: o cliente aprova e o post sai; a equipe cancela o agendado; um post novo
    // é criado e publicado.
    await decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('09:00'));
    await publish(awaiting, at('09:10'));
    const canceled = cli();
    expect(await canceled.run('posts:cancel', scheduled.ulid), canceled.err.join()).toBe(EXIT.ok);
    const created = await createPost({
      clientId: s.client.id,
      state: 'published',
      publishedAt: at('09:20'),
    });

    // Antes de restaurar, com o banco atual: a lista.
    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out.map((line) => line.slice(0, 26))).toEqual([
      awaiting.ulid,
      created.ulid,
      scheduled.ulid,
      expect.stringMatching(/^Lista guardada/),
    ]);
    expect(before.out[0]).toContain('Acme Café  publicado em 2026-12-05 09:10 UTC');
    expect(before.out[2]).toContain('alterado em');
    expect(before.out.at(-1)).toBe(
      `Lista guardada: 2 post(s) publicado(s) e 1 alterado(s) desde 2026-12-05 08:30 UTC. Depois de restaurar, antes de ligar o worker, rode: docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=${BACKUP}`,
    );
    expect(before.out.join('\n')).not.toContain(old.ulid);

    await restore(dump);
    await resetRedis();

    // O buraco: de volta "Aguardando cliente", com o link valendo; o posts:due não o mostra e o
    // posts:cancel sem --ja-publicado o recusa.
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.AwaitingClient);
    expect((await linksOf(awaiting)).some((link) => link.revokedAt === null)).toBe(true);
    const due = cli();
    expect(await due.run('posts:due')).toBe(EXIT.ok);
    expect(due.out).toEqual(['Nenhum post seria publicado agora: o worker pode ser ligado.']);
    const plain = cli();
    expect(await plain.run('posts:cancel', awaiting.ulid)).toBe(EXIT.failed);
    expect(plain.err[0]).toContain('(situação: Aguardando cliente)');
    expect(plain.err[0]).toContain('posts:cancel --ja-publicado');

    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out).toEqual([
      `${awaiting.ulid}  Acme Café  publicado depois de 2026-12-05 08:30 UTC: estava "Aguardando cliente", agora "Cancelado" (links de aprovação revogados).`,
      `${created.ulid}  não existe no banco restaurado (criado depois de 2026-12-05 08:30 UTC): nada a fazer.`,
      `${scheduled.ulid}  Acme Café  alterado depois de 2026-12-05 08:30 UTC: estava "Agendado", voltou a "Rascunho" (links de aprovação revogados) — a equipe confere e reenvia pela tela.`,
      'Pronto: nenhum post da lista volta a sair pelo worker. 1 cancelado(s), 1 de volta a rascunho, 1 sem mudança. Agora confira o posts:due antes de ligar o worker.',
    ]);

    const protectedPost = await reloadPost(awaiting);
    expect(protectedPost).toMatchObject({ status: PostStatus.Canceled, currentVersion: 2 });
    const links = await linksOf(awaiting);
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((link) => link.revokedAt?.getTime() === NOW.getTime())).toBe(true);
    // O cliente abre o link antigo e tenta aprovar: recusado, e o post continua cancelado.
    await expect(
      decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('10:05')),
    ).rejects.toThrow();
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.Canceled);
    // O lembrete de hora em hora não emite link novo para o pedido da versão antiga.
    const [pending] = (await approvalsOf(awaiting)).filter((row) => row.status === 'pending');
    const dueAt = pending?.dueAt ?? NOW;
    const mailsBefore = mailsTo(approverEmail).length;
    expect(await remindPendingApprovals({ now: new Date(dueAt.getTime() - 3_600_000) })).toEqual({
      reminded: 0,
      notifications: 0,
    });
    expect(mailsTo(approverEmail)).toHaveLength(mailsBefore);
    const [version] = await getDb()
      .select()
      .from(postVersions)
      .where(and(eq(postVersions.postId, awaiting.id), eq(postVersions.version, 2)));
    expect(version?.changeSummary).toBe(GUARD_TEXT.versionCanceled);
    const audits = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.subjectId, awaiting.id));
    expect(audits.some((row) => row.event === 'updated')).toBe(true);

    expect(await reloadPost(scheduled)).toMatchObject({
      status: PostStatus.Draft,
      approvalStatus: 'pending',
      approvedVersion: null,
    });
    // Nem agora nem quando as datas chegam.
    for (const when of [NOW, new Date('2027-01-10T00:00:00Z')]) {
      const dispatched = await dispatchDuePosts({
        now: when,
        logger: captureLogger().logger,
        enqueue: async () => undefined,
      });
      expect(dispatched.dispatched).toBe(0);
    }

    // De novo: idempotente.
    const again = cli();
    expect(await again.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    expect(again.out.at(-1)).toContain('0 cancelado(s), 0 de volta a rascunho, 3 sem mudança');
    expect(again.out[0]).toContain('já está "Cancelado": nada a fazer.');
  });

  it('a lista vale só para o mesmo ponto e por 24 horas; sem lista, a mensagem manda rodar o before-restore com o banco antigo ou conferir no Instagram; --desde ausente ou inválido é uso errado', async () => {
    const empty = cli();
    expect(await empty.run('posts:before-restore', '--desde=2026-12-05 08:30')).toBe(EXIT.ok);
    expect(empty.out).toEqual([
      `Nenhum post foi publicado nem alterado desde 2026-12-05 08:30 UTC. A lista (vazia) foi guardada. Depois de restaurar, antes de ligar o worker, rode mesmo assim: docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=2026-12-05 08:30`,
    ]);
    // O nome do backup com a mesma hora é o mesmo ponto.
    const same = cli();
    expect(await same.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    expect(same.out).toEqual([
      'Pronto: nenhum post da lista volta a sair pelo worker. 0 cancelado(s), 0 de volta a rascunho, 0 sem mudança. Agora confira o posts:due antes de ligar o worker.',
    ]);
    const other = cli();
    expect(await other.run('posts:after-restore', '--desde=2026-12-05 08:00')).toBe(EXIT.failed);
    expect(other.err[0]).toContain(
      'A lista guardada é de outro ponto (2026-12-05 08:30 UTC); o --desde pediu 2026-12-05 08:00 UTC',
    );
    const late = cli(new Date(NOW.getTime() + 25 * 3_600_000));
    expect(await late.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.failed);
    expect(late.err[0]).toContain('há mais de 24 horas');
    await unlink(resolveStoragePath(RESTORE_LIST_PATH));
    const missing = cli();
    expect(await missing.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.failed);
    expect(missing.err[0]).toContain('Nenhuma lista guardada para 2026-12-05 08:30 UTC.');
    expect(missing.err[0]).toContain(
      `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:before-restore --desde=${BACKUP}`,
    );
    expect(missing.err[0]).toContain('posts:cancel --ja-publicado <ULID>');
    for (const argv of [
      ['posts:before-restore'],
      ['posts:before-restore', '--desde=ontem'],
      ['posts:after-restore', '--desde=2026-12-06 08:00'],
    ]) {
      const usage = cli();
      expect(await usage.run(...argv), argv.join(' ')).toBe(EXIT.usage);
      expect(usage.err.join()).toContain('recjota-AAAAMMDD-HHMMSS.sql.gz');
    }
  });
});

describe('posts:cancel --ja-publicado', () => {
  useInlineMail();

  it('cancela de qualquer situação o que já está no Instagram (aguardando cliente com link, rascunho, publicando com container), revoga os links e o cliente não aprova mais; publicado, cancelado e excluído ficam; travado e inexistente são recusados', async () => {
    const { s, post: awaiting, token, approverEmail } = await awaitingPost();
    const ok = cli();
    expect(await ok.run('posts:cancel', awaiting.ulid, '--ja-publicado'), ok.err.join()).toBe(
      EXIT.ok,
    );
    expect(ok.out).toEqual([
      `Post ${awaiting.ulid} (Acme Café) cancelado: estava "Aguardando cliente"; agora fica "Cancelado" (não volta pela tela) e os links de aprovação dele foram revogados. O worker não o publica, e o cliente não o aprova de novo.`,
    ]);
    expect(await reloadPost(awaiting)).toMatchObject({ status: PostStatus.Canceled });
    expect((await linksOf(awaiting)).every((link) => link.revokedAt !== null)).toBe(true);
    await expect(
      decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('10:05')),
    ).rejects.toThrow();
    const [pending] = (await approvalsOf(awaiting)).filter((row) => row.status === 'pending');
    expect(
      await remindPendingApprovals({
        now: new Date((pending?.dueAt ?? NOW).getTime() - 3_600_000),
      }),
    ).toEqual({ reminded: 0, notifications: 0 });
    expect(mailsTo(approverEmail).some((mail) => mail.subject.startsWith('Faltam poucas'))).toBe(
      false,
    );
    const versions = await getDb()
      .select()
      .from(postVersions)
      .where(eq(postVersions.postId, awaiting.id));
    expect(versions.map((row) => row.changeSummary)).toContain(GUARD_TEXT.versionCanceledByHand);

    const draft = await createPost({ clientId: s.client.id, state: 'draft' });
    const container = await createPost({
      clientId: s.client.id,
      status: 'publishing',
      approvalStatus: 'approved',
      approvedVersion: 1,
      externalContainerId: '17890001',
    });
    for (const post of [draft, container]) {
      const run = cli();
      expect(await run.run('posts:cancel', post.ulid, '--ja-publicado'), run.err.join()).toBe(
        EXIT.ok,
      );
      expect((await reloadPost(post)).status).toBe(PostStatus.Canceled);
    }
    expect((await reloadPost(container)).lastErrorIsPermanent).toBe(true);

    const published = await createPost({ clientId: s.client.id, state: 'published' });
    const deleted = await createPost({
      clientId: s.client.id,
      state: 'scheduled',
      deletedAt: at('08:00'),
    });
    for (const [post, reason] of [
      [published, 'já está "Publicado"'],
      [awaiting, 'já está "Cancelado"'],
      [deleted, 'está excluído'],
    ] as const) {
      const run = cli();
      expect(await run.run('posts:cancel', post.ulid, '--ja-publicado')).toBe(EXIT.ok);
      expect(run.out[0]).toContain(`${reason}: o worker não o publica; nada a fazer.`);
    }
    expect((await reloadPost(deleted)).status).toBe(PostStatus.Scheduled);

    const locked = await createPost({
      clientId: s.client.id,
      state: 'scheduled',
      lockedAt: new Date(NOW.getTime() - 2 * 60_000),
    });
    const refused = cli();
    expect(await refused.run('posts:cancel', locked.ulid, '--ja-publicado')).toBe(EXIT.failed);
    expect(refused.err[0]).toContain('O worker está publicando este post agora');
    expect((await reloadPost(locked)).status).toBe(PostStatus.Scheduled);
    const missing = cli();
    expect(await missing.run('posts:cancel', '01K00000000000000000000000', '--ja-publicado')).toBe(
      EXIT.failed,
    );
    expect(missing.err).toEqual([CLI_TEXT.postNotFound]);
    const rows = await getDb().select({ id: posts.id }).from(posts);
    expect(rows.length).toBeGreaterThan(5);
  });
});
