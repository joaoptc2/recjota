import { eq } from 'drizzle-orm';
import mysql from 'mysql2/promise';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { posts } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { runImport } from '@/server/modules/import/importer';
import { formatImportReport } from '@/server/modules/import/report';
import { transitionPost } from '@/server/modules/posts/transition';
import { PostStatus } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createLaravelFixtureDb,
  type LaravelFixtureDb,
  laravelManifest as manifest,
  requireLaravelMysql,
  skipLaravelImportTests,
} from '../../helpers/laravel-mysql';
import { captureLogger } from '../../helpers/log-capture';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Recomeçar do zero (DEPLOY.md 6.9) e plano de volta (6.14) com o importador de verdade, contra o
 * MariaDB com o DDL e as linhas do Laravel (`tests/fixtures/laravel`). O PP009 está "Aguardando
 * cliente" no Laravel, com o pedido pendente e o link de aprovação válido; o sistema novo o
 * aprova pelo link e o publica. O PP003 ("Falhou" no Laravel) a equipe muda no sistema novo.
 */

const skip = await skipLaravelImportTests();
const NOW = new Date('2026-11-15T12:00:00Z');
const PP009 = '01K000000000000000000PP009';
const PP003 = '01K000000000000000000PP003';

function cli() {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (t) => out.push(t), err: (t) => err.push(t), ask: null };
  return {
    out,
    err,
    run: (...argv: string[]) =>
      runCli(argv, io, { now: () => NOW, logger: captureLogger().logger }),
  };
}

async function postByUlid(ulid: string) {
  const [row] = await getDb().select().from(posts).where(eq(posts.ulid, ulid));
  if (row === undefined) {
    throw new Error(`post ${ulid} não existe`);
  }
  return row;
}

describe.skipIf(skip)('proteção contra publicar em dobro com os dados do Laravel', () => {
  setupTemporaryStorage('rj-guard-laravel-');
  let laravel: LaravelFixtureDb;

  beforeAll(async () => {
    await requireLaravelMysql();
  });

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    laravel = await createLaravelFixtureDb();
  });

  afterEach(async () => {
    await laravel.drop();
  });

  async function importLaravel(): Promise<void> {
    const report = await runImport({
      mode: 'import',
      databaseUrl: getEnv().DATABASE_URL,
      laravel: { url: laravel.url, appKey: manifest.app_key, timeZone: '+00:00' },
      filesDir: null,
      now: () => NOW,
    });
    expect(report.outcome, formatImportReport(report)).toBe('ok');
  }

  /** O sistema novo depois da troca: o cliente aprova o PP009 pelo link e ele sai; o PP003 muda. */
  async function newSystemActivity(): Promise<void> {
    await decideByMagicLink(
      manifest.approval_link_token,
      { postUlid: PP009, decision: 'approved' },
      new Date('2026-11-15T13:00:00Z'),
    );
    const approved = await postByUlid(PP009);
    const publishing = await transitionPost(getDb(), approved, PostStatus.Publishing);
    await transitionPost(getDb(), publishing, PostStatus.Published, {
      publishedAt: new Date('2026-11-15T13:05:00Z'),
      externalPostId: '17900000000000009',
    });
    await transitionPost(getDb(), await postByUlid(PP003), PostStatus.Draft);
  }

  it('recomeçar do zero com o worker já tendo rodado: a lista sai antes de apagar; reimportado, o PP009 volta "Aguardando cliente" com o link valendo e o after-restore o cancela e revoga o link; o PP003 volta a rascunho', async () => {
    await importLaravel();
    expect((await getDb().select().from(posts)).every((row) => row.lockVersion === 0)).toBe(true);
    await newSystemActivity();

    const before = cli();
    expect(await before.run('posts:before-restore', '--desde=importacao'), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out.map((line) => line.slice(0, 26))).toEqual([
      PP009,
      PP003,
      expect.stringMatching(/^Lista guardada/),
    ]);
    expect(before.out.at(-1)).toContain(
      'Lista guardada: 1 post(s) publicado(s) e 1 alterado(s) desde a importação do Laravel.',
    );

    // dropdb + createdb + FLUSHALL, e a importação de novo.
    await resetDb();
    await resetRedis();
    await importLaravel();
    expect((await postByUlid(PP009)).status).toBe(PostStatus.AwaitingClient);

    const after = cli();
    expect(await after.run('posts:after-restore', '--desde=importacao'), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out[0]).toContain(`${PP009}  Padaria`);
    expect(after.out[0]).toContain(
      'publicado depois da importação do Laravel: estava "Aguardando cliente", agora "Cancelado"',
    );
    expect(after.out[1]).toContain('estava "Falhou", voltou a "Rascunho"');
    expect((await postByUlid(PP009)).status).toBe(PostStatus.Canceled);
    expect((await postByUlid(PP003)).status).toBe(PostStatus.Draft);
    await expect(
      decideByMagicLink(
        manifest.approval_link_token,
        { postUlid: PP009, decision: 'approved' },
        new Date('2026-11-15T14:00:00Z'),
      ),
    ).rejects.toThrow();
    expect((await postByUlid(PP009)).status).toBe(PostStatus.Canceled);
  });

  it('plano de volta: o SQL que o posts:laravel-rollback imprime, rodado no MariaDB do Laravel, cancela o PP009 que o Laravel tinha como "Aguardando cliente" (o filtro antigo o deixava), devolve o PP003 a rascunho, revoga o link e não lembra o pedido; a conferência não devolve nada', async () => {
    await importLaravel();
    const nothing = cli();
    expect(await nothing.run('posts:laravel-rollback')).toBe(EXIT.ok);
    expect(nothing.out).toEqual([
      'Nada a fazer no Laravel: o sistema novo não publicou nem mudou nenhum post desde a importação.',
    ]);
    await newSystemActivity();

    const rollback = cli();
    expect(await rollback.run('posts:laravel-rollback'), rollback.err.join()).toBe(EXIT.ok);
    expect(rollback.out[1]).toContain(`${PP009}  Padaria`);
    expect(rollback.out[1]).toContain('→ no Laravel fica "Cancelado"');
    expect(rollback.out[2]).toContain(`${PP003}  Padaria`);
    expect(rollback.out[2]).toContain('→ no Laravel volta a "Rascunho"');
    const statements = rollback.out.filter((line) => line.startsWith('UPDATE '));
    const check = rollback.out.find((line) => line.startsWith('SELECT '));
    expect(statements).toHaveLength(4);

    const connection = await mysql.createConnection(laravel.url);
    try {
      const status = async (ulid: string) => {
        const [rows] = await connection.query('SELECT status FROM posts WHERE ulid = ?', [ulid]);
        return (rows as Array<{ status: string }>)[0]?.status;
      };
      // O UPDATE de antes (só aprovado, agendado, falho e publicando) deixava o PP009 aguardando
      // o cliente: aprovado pelo link antigo, o cron do Laravel o publicaria de novo.
      await connection.query(
        `UPDATE posts SET status = 'canceled' WHERE ulid IN ('${PP009}') AND status IN ('approved', 'scheduled', 'failed', 'publishing')`,
      );
      expect(await status(PP009)).toBe('awaiting_client');

      for (const statement of statements) {
        await connection.query(statement);
      }
      expect(await status(PP009)).toBe('canceled');
      expect(await status(PP003)).toBe('draft');
      const [links] = await connection.query(
        'SELECT revoked_at FROM approval_links WHERE post_id = (SELECT id FROM posts WHERE ulid = ?)',
        [PP009],
      );
      expect((links as Array<{ revoked_at: Date | null }>).length).toBeGreaterThan(0);
      expect(
        (links as Array<{ revoked_at: Date | null }>).every((link) => link.revoked_at !== null),
      ).toBe(true);
      const [pending] = await connection.query(
        "SELECT reminded_at FROM approvals WHERE status = 'pending' AND post_id = (SELECT id FROM posts WHERE ulid = ?)",
        [PP009],
      );
      expect((pending as Array<{ reminded_at: Date | null }>).length).toBeGreaterThan(0);
      expect(
        (pending as Array<{ reminded_at: Date | null }>).every((row) => row.reminded_at !== null),
      ).toBe(true);
      const [left] = await connection.query(check ?? 'SELECT 1');
      expect(left).toEqual([]);
      // O despachante do Laravel (`Post::scopeDue`) não pega nenhum dos dois.
      const [due] = await connection.query(
        `SELECT ulid FROM posts WHERE status IN ('approved', 'scheduled') AND ulid IN ('${PP009}', '${PP003}')`,
      );
      expect(due).toEqual([]);
    } finally {
      await connection.end();
    }
  });
});
