import { mkdtempSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import mysql from 'mysql2/promise';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { systemContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import {
  approvalLinks,
  clientUser,
  cloudConnections,
  invitations,
  posts,
  postVersions,
  socialAccounts,
  users,
} from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { NotFoundError } from '@/server/lib/errors';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { revokeApprovalLink } from '@/server/modules/approvals/actions/links';
import { CLI_TEXT, type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { disconnectCloudAccount } from '@/server/modules/cloud/actions/disconnect-account';
import { NEXT_STEP_AFTER_IMPORT, runImport } from '@/server/modules/import/importer';
import { formatImportReport } from '@/server/modules/import/report';
import { disconnectInstagramAccount } from '@/server/modules/instagram/actions/disconnect-account';
import { transitionPost } from '@/server/modules/posts/transition';
import { RESTORE_LIST_PATH } from '@/server/modules/publishing/restore-guard';
import { acceptInvitation } from '@/server/modules/users/actions/accept-invitation';
import { changeUserRole } from '@/server/modules/users/actions/change-user-role';
import { unlinkUserFromClient } from '@/server/modules/users/actions/client-membership';
import { revokeInvitation } from '@/server/modules/users/actions/revoke-invitation';
import { toggleUserActive } from '@/server/modules/users/actions/toggle-user-active';
import { resolveStoragePath } from '@/server/storage';
import { PostStatus, RoleName } from '@/shared/enums';
import { GUARD_TEXT } from '@/shared/rules/restore-guard';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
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
const CA001 = '01K000000000000000000CA001';
const CA003 = '01K000000000000000000CA003';
const AK001 = '01K000000000000000000AK001';
const SA002 = '01K000000000000000000SA002';
const NV001 = '01K000000000000000000NV001';
const NC001 = '01K000000000000000000NC001';
const ANA = '01K000000000000000000AA001';
const BRUNO = '01K000000000000000000AA002';
const CARLA = '01K000000000000000000AA003';
const DAVI = '01K000000000000000000AA004';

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
    await rm(resolveStoragePath(RESTORE_LIST_PATH), { force: true });
    laravel = await createLaravelFixtureDb();
  });

  afterEach(async () => {
    await laravel.drop();
  });

  async function importLaravel(filesDir: string | null = null) {
    const report = await runImport({
      mode: 'import',
      databaseUrl: getEnv().DATABASE_URL,
      laravel: { url: laravel.url, appKey: manifest.app_key, timeZone: '+00:00' },
      filesDir,
      now: () => NOW,
    });
    expect(report.outcome, formatImportReport(report)).toBe('ok');
    return report;
  }

  async function userByUlid(ulid: string) {
    const [row] = await getDb().select().from(users).where(eq(users.ulid, ulid));
    if (row === undefined) {
      throw new Error(`pessoa ${ulid} não existe`);
    }
    return row;
  }

  /**
   * O sistema novo retira acessos depois da troca, pelas mesmas ações das telas: revoga o link do
   * PP009 (encaminhado por engano), desconecta a conta @studio.bonsai, desativa o Bruno, remove o
   * acesso da Carla ao cliente C, revoga o convite pendente e desconecta o Google Drive do cliente A.
   */
  async function revokeAccessInNewSystem(): Promise<void> {
    const when = new Date('2026-11-15T13:30:00Z');
    const ana = await contextFor(await userByUlid(ANA));
    await revokeApprovalLink(systemContext(), { linkUlid: AK001 }, when);
    await disconnectInstagramAccount(ana, { accountUlid: SA002 }, when);
    await toggleUserActive(ana, BRUNO, { active: false }, when);
    await unlinkUserFromClient(ana, CA003, CARLA, when);
    await revokeInvitation(ana, NV001);
    await disconnectCloudAccount(ana, { connectionUlid: NC001 }, when);
  }

  const REVOKED_SUMMARY =
    '1 link(s) de aprovação revogado(s), 1 convite(s) revogado(s), 1 conta(s) do Instagram desconectada(s), 1 conexão(ões) de nuvem desfeita(s), 1 pessoa(s) desativada(s) e 1 acesso(s) a cliente removido(s)';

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
      'Lista guardada: 1 post(s) publicado(s) ou cancelado(s), 1 alterado(s), 0 cliente(s) excluído(s) e 0 acesso(s) retirado(s) desde a importação do Laravel.',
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
      'publicado ou cancelado depois da importação do Laravel: estava "Aguardando cliente", agora "Cancelado"',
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
      'Nada a fazer no Laravel: o sistema novo não publicou nem mudou nenhum post, não excluiu nenhum cliente e não retirou nenhum acesso, desde a importação.',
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
    expect(statements).toHaveLength(5);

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
      expect(await decidableRequests(connection, [PP009, PP003])).toEqual([]);
    } finally {
      await connection.end();
    }
  });

  /**
   * Os pedidos de aprovação que o Laravel ainda decidiria: o pendente da versão atual do post — o
   * que `ApprovalQueue::decide` (portal), `MagicLinkController` e `DecideApproval` procuram.
   */
  async function decidableRequests(connection: mysql.Connection, ulids: readonly string[]) {
    const [rows] = await connection.query(
      `SELECT DISTINCT p.ulid FROM approvals a JOIN posts p ON p.id = a.post_id WHERE p.ulid IN (?) AND a.status = 'pending' AND a.post_version = p.current_version`,
      [ulids],
    );
    return (rows as Array<{ ulid: string }>).map((row) => row.ulid);
  }

  it('plano de volta com o PP009 mudado sem publicar: no Laravel ele volta a "Rascunho" e o pedido pendente da versão antiga deixa de ser o da versão atual — uma tela do portal aberta antes do SQL não o aprova (rascunho aprovado iria a "Agendado" e sairia pelo cron)', async () => {
    await importLaravel();
    // O sistema novo devolve o PP009 a rascunho (a equipe ia mudar a arte).
    await transitionPost(getDb(), await postByUlid(PP009), PostStatus.Draft);
    const rollback = cli();
    expect(await rollback.run('posts:laravel-rollback'), rollback.err.join()).toBe(EXIT.ok);
    expect(rollback.out[1]).toContain(`${PP009}  Padaria`);
    expect(rollback.out[1]).toContain('→ no Laravel volta a "Rascunho"');
    const connection = await mysql.createConnection(laravel.url);
    try {
      expect(await decidableRequests(connection, [PP009])).toEqual([PP009]);
      for (const statement of rollback.out.filter((line) => line.startsWith('UPDATE '))) {
        await connection.query(statement);
      }
      const [rows] = await connection.query(
        'SELECT status, current_version FROM posts WHERE ulid = ?',
        [PP009],
      );
      expect(rows).toEqual([{ status: 'draft', current_version: 3 }]);
      expect(await decidableRequests(connection, [PP009])).toEqual([]);
      const [left] = await connection.query(
        rollback.out.find((line) => line.startsWith('SELECT ')) ?? 'SELECT 1',
      );
      expect(left).toEqual([]);
    } finally {
      await connection.end();
    }
  });

  it('recomeçar duas vezes antes do after-restore: a lista tirada do banco recém-reimportado soma-se à primeira (em vez de apagá-la) e o PP009 termina "Cancelado"', async () => {
    await importLaravel();
    await newSystemActivity();
    const first = cli();
    expect(await first.run('posts:before-restore', '--desde=importacao'), first.err.join()).toBe(
      EXIT.ok,
    );
    // Reimportado (o fuso estava errado): as datas não batem e o guia manda recomeçar de novo.
    await resetDb();
    await resetRedis();
    await importLaravel();
    const second = cli();
    expect(await second.run('posts:before-restore', '--desde=importacao'), second.err.join()).toBe(
      EXIT.ok,
    );
    expect(second.out[0]).toContain('ainda não tinha sido aplicada');
    expect(second.out.at(-1)).toContain(
      'Lista guardada: 1 post(s) publicado(s) ou cancelado(s), 1 alterado(s), 0 cliente(s) excluído(s) e 0 acesso(s) retirado(s) desde a importação do Laravel.',
    );
    await resetDb();
    await resetRedis();
    await importLaravel();
    const after = cli();
    expect(await after.run('posts:after-restore', '--desde=importacao'), after.err.join()).toBe(
      EXIT.ok,
    );
    expect((await postByUlid(PP009)).status).toBe(PostStatus.Canceled);
    expect((await postByUlid(PP003)).status).toBe(PostStatus.Draft);
    const due = cli();
    expect(await due.run('posts:due')).toBe(EXIT.ok);
    expect(due.out.join('\n')).not.toContain(PP009);
  });

  it('recomeçar de novo depois de um after-restore: o PP009 que ele cancelou entra como cancelado e volta "Cancelado", nunca "Rascunho"; no plano de volta ele fica "Cancelado" no Laravel', async () => {
    await importLaravel();
    await newSystemActivity();
    const first = cli();
    expect(await first.run('posts:before-restore', '--desde=importacao')).toBe(EXIT.ok);
    await resetDb();
    await resetRedis();
    await importLaravel();
    const applied = cli();
    expect(await applied.run('posts:after-restore', '--desde=importacao')).toBe(EXIT.ok);
    expect((await postByUlid(PP009)).status).toBe(PostStatus.Canceled);

    const rollback = cli();
    expect(await rollback.run('posts:laravel-rollback'), rollback.err.join()).toBe(EXIT.ok);
    expect(rollback.out.find((line) => line.startsWith(PP009))).toContain(
      'cancelado no sistema novo em',
    );
    expect(rollback.out.find((line) => line.startsWith(PP009))).toContain(
      '→ no Laravel fica "Cancelado"',
    );

    const again = cli();
    expect(await again.run('posts:before-restore', '--desde=importacao'), again.err.join()).toBe(
      EXIT.ok,
    );
    expect(again.out.find((line) => line.startsWith(PP009))).toContain('cancelado em');
    await resetDb();
    await resetRedis();
    await importLaravel();
    const after = cli();
    expect(await after.run('posts:after-restore', '--desde=importacao'), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out.find((line) => line.startsWith(PP009))).toContain(
      'estava "Aguardando cliente", agora "Cancelado"',
    );
    const post = await postByUlid(PP009);
    expect(post.status).toBe(PostStatus.Canceled);
    const versions = await getDb()
      .select({ summary: postVersions.changeSummary })
      .from(postVersions)
      .where(eq(postVersions.postId, post.id));
    expect(versions.map((row) => row.summary)).not.toContain(GUARD_TEXT.versionDrafted);
  });

  it('cliente excluído de vez (LGPD) no sistema novo: recomeçar do zero o exclui de novo; o plano de volta o lista, e o SQL cancela no Laravel os posts dele que ainda sairiam, revoga os links e sobe a versão; a conferência não devolve nada', async () => {
    await importLaravel();
    const erase = cli();
    expect(
      await erase.run('clients:erase', CA001, '--confirmar=Padaria Pão & Café ☕'),
      erase.err.join(),
    ).toBe(EXIT.ok);

    // Recomeçar do zero: a reimportação traz o cliente de volta, e o after-restore o exclui.
    const before = cli();
    expect(await before.run('posts:before-restore', '--desde=importacao')).toBe(EXIT.ok);
    expect(before.out.find((line) => line.startsWith(CA001))).toContain(
      'excluído definitivamente (LGPD)',
    );
    await resetDb();
    await resetRedis();
    await importLaravel();
    expect((await postByUlid(PP009)).status).toBe(PostStatus.AwaitingClient);
    const after = cli();
    expect(await after.run('posts:after-restore', '--desde=importacao'), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out.at(-1)).toContain('1 cliente(s) excluído(s) de novo');
    expect(await getDb().select().from(posts).where(eq(posts.ulid, PP009))).toEqual([]);

    // Plano de volta: no Laravel o cliente continua lá, com os posts.
    const rollback = cli();
    expect(await rollback.run('posts:laravel-rollback'), rollback.err.join()).toBe(EXIT.ok);
    expect(rollback.out.find((line) => line.startsWith(CA001))).toContain(
      `Padaria Pão & Café ☕  ${CLI_TEXT.rollbackErased} no sistema novo em`,
    );
    expect(rollback.out.find((line) => line.startsWith(CA001))).toContain(
      'refaça a exclusão lá (página do cliente › Excluir definitivamente) antes de recriar o cron',
    );
    const connection = await mysql.createConnection(laravel.url);
    try {
      expect(await decidableRequests(connection, [PP009])).toEqual([PP009]);
      for (const statement of rollback.out.filter((line) => line.startsWith('UPDATE '))) {
        await connection.query(statement);
      }
      const [rows] = await connection.query(
        "SELECT ulid, status FROM posts WHERE client_id = (SELECT id FROM clients WHERE ulid = ?) AND status NOT IN ('published', 'canceled')",
        [CA001],
      );
      expect(rows).toEqual([]);
      const [links] = await connection.query(
        'SELECT COUNT(*) AS valid FROM approval_links WHERE revoked_at IS NULL AND post_id IN (SELECT id FROM posts WHERE client_id = (SELECT id FROM clients WHERE ulid = ?))',
        [CA001],
      );
      expect(links).toEqual([{ valid: 0 }]);
      expect(await decidableRequests(connection, [PP009])).toEqual([]);
      const [left] = await connection.query(
        rollback.out.find((line) => line.startsWith('SELECT ')) ?? 'SELECT 1',
      );
      expect(left).toEqual([]);
    } finally {
      await connection.end();
    }
  });
  it('acessos retirados pelo sistema novo (link, conta, pessoa, acesso ao cliente, convite, nuvem): o recomeçar os retira de novo depois da reimportação; o plano de volta imprime o SQL que os retira no Laravel, e a conferência fica vazia; o que o Laravel já tinha retirado não entra (a marca da importação)', async () => {
    await importLaravel();
    const nothing = cli();
    expect(await nothing.run('posts:before-restore', '--desde=importacao')).toBe(EXIT.ok);
    expect(nothing.out).toEqual([expect.stringMatching(/^Lista guardada \(vazia\)/)]);
    await rm(resolveStoragePath(RESTORE_LIST_PATH), { force: true });
    await revokeAccessInNewSystem();

    // Recomeçar do zero: a reimportação traz tudo de volta, e o after-restore retira de novo.
    const before = cli();
    expect(await before.run('posts:before-restore', '--desde=importacao'), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out[0]).toBe(
      `Acessos retirados desde a importação do Laravel, que voltariam a valer com o banco: ${REVOKED_SUMMARY}. O posts:after-restore os retira de novo.`,
    );
    await resetDb();
    await resetRedis();
    await importLaravel();
    const after = cli();
    expect(await after.run('posts:after-restore', '--desde=importacao'), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out[0]).toBe(
      `Acessos retirados depois da importação do Laravel, retirados de novo: ${REVOKED_SUMMARY}. 0 sessão(ões) encerrada(s): todos entram de novo.`,
    );
    const [link] = await getDb().select().from(approvalLinks).where(eq(approvalLinks.ulid, AK001));
    expect(link?.revokedAt).not.toBeNull();
    await expect(
      decideByMagicLink(
        manifest.approval_link_token,
        { postUlid: PP009, decision: 'approved' },
        new Date('2026-11-15T14:00:00Z'),
      ),
    ).rejects.toThrow();
    const [account] = await getDb()
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.ulid, SA002));
    expect(account).toMatchObject({ accessToken: null, refreshToken: null });
    expect(account?.deletedAt).not.toBeNull();
    expect((await userByUlid(BRUNO)).isActive).toBe(false);
    const carla = await userByUlid(CARLA);
    expect(
      await getDb()
        .select()
        .from(clientUser)
        .where(and(eq(clientUser.userId, carla.id), eq(clientUser.clientId, 3))),
    ).toEqual([]);
    const [invite] = await getDb().select().from(invitations).where(eq(invitations.ulid, NV001));
    expect(invite?.revokedAt).not.toBeNull();
    const [cloud] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.ulid, NC001));
    expect(cloud).toMatchObject({ status: 'revoked', accessToken: null, refreshToken: null });
    // Plano de volta (depois do recomeçar, os acessos continuam retirados no sistema novo): no
    // Laravel tudo isso ainda vale.
    const rollback = cli();
    expect(await rollback.run('posts:laravel-rollback'), rollback.err.join()).toBe(EXIT.ok);
    expect(rollback.out).toContain(
      `Acessos que o sistema novo retirou desde a importação e que no Laravel ainda valem: ${REVOKED_SUMMARY} → o SQL os retira no Laravel também.`,
    );
    const statements = rollback.out.filter((line) => /^(UPDATE|DELETE) /.test(line));
    const check = rollback.out.find((line) => line.startsWith('SELECT ')) ?? '';
    const connection = await mysql.createConnection(laravel.url);
    try {
      const [pending] = await connection.query(check);
      expect((pending as unknown[]).length).toBe(6);
      for (const statement of statements) {
        await connection.query(statement);
      }
      const [left] = await connection.query(check);
      expect(left).toEqual([]);
      const one = async (query: string, values: unknown[]) =>
        ((await connection.query(query, values))[0] as Array<Record<string, unknown>>)[0];
      expect(
        await one('SELECT revoked_at IS NOT NULL AS revoked FROM approval_links WHERE ulid = ?', [
          AK001,
        ]),
      ).toEqual({ revoked: 1 });
      expect(
        await one(
          'SELECT deleted_at IS NOT NULL AS gone, access_token IS NULL AS no_token FROM social_accounts WHERE ulid = ?',
          [SA002],
        ),
      ).toEqual({ gone: 1, no_token: 1 });
      expect(await one('SELECT is_active FROM users WHERE ulid = ?', [BRUNO])).toEqual({
        is_active: 0,
      });
      expect(
        await one(
          'SELECT COUNT(*) AS n FROM client_user cu JOIN users u ON u.id = cu.user_id JOIN clients c ON c.id = cu.client_id WHERE u.ulid = ? AND c.ulid = ?',
          [CARLA, CA003],
        ),
      ).toEqual({ n: 0 });
      expect(
        await one('SELECT revoked_at IS NOT NULL AS revoked FROM invitations WHERE ulid = ?', [
          NV001,
        ]),
      ).toEqual({ revoked: 1 });
      expect(
        await one(
          'SELECT status, access_token IS NULL AS no_token FROM cloud_connections WHERE ulid = ?',
          [NC001],
        ),
      ).toEqual({ status: 'revoked', no_token: 1 });
    } finally {
      await connection.end();
    }
  });

  it('o importador manda aplicar a lista pendente: com a lista do recomeçar guardada, o próximo passo do relatório é o posts:after-restore (e não a subida do worker); sem lista, é o 6.9 e o 6.11', async () => {
    const filesDir = mkdtempSync(path.join(tmpdir(), 'rj-guard-files-'));
    try {
      const fresh = await importLaravel(filesDir);
      expect(fresh.notes).toContain(NEXT_STEP_AFTER_IMPORT);
      await newSystemActivity();
      const before = cli();
      expect(await before.run('posts:before-restore', '--desde=importacao')).toBe(EXIT.ok);
      await resetDb();
      await resetRedis();
      const again = await importLaravel(filesDir);
      const text = formatImportReport(again);
      expect(text).not.toContain(NEXT_STEP_AFTER_IMPORT);
      expect(text).not.toContain('docker compose up -d caddy worker backup');
      expect(text).toContain(
        'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=importacao',
      );
      expect(text).toContain('a trava do "Recomeçar do zero" (6.9) exige o "Pronto"');
      const due = cli();
      expect(await due.run('posts:due')).toBe(EXIT.failed);
      expect(due.err[0]).toContain(CLI_TEXT.restorePending);
      const after = cli();
      expect(await after.run('posts:after-restore', '--desde=importacao')).toBe(EXIT.ok);
      const free = cli();
      expect(await free.run('posts:due')).toBe(EXIT.ok);
      expect(free.out.join('\n')).not.toContain(PP009);
    } finally {
      rmSync(filesDir, { recursive: true, force: true });
    }
  });

  it('convite aceito no sistema novo e a dona do Laravel desativada por uma dona que só existe no sistema novo: o recomeçar revoga o convite (o link do e-mail não entra mais); no plano de volta, o SQL revoga no Laravel o convite pendente e não desativa a última proprietária ativa de lá, com o aviso — e a conferência fica vazia', async () => {
    const report = await importLaravel();
    // A validade do convite vem do Laravel: com a data do dia passando dela, o aceite falharia.
    const later = () =>
      getDb()
        .update(invitations)
        .set({ expiresAt: new Date(Date.now() + 7 * 86_400_000) })
        .where(eq(invitations.ulid, NV001));
    await later();
    const password = 'senha-do-convite-1';
    const form = { name: 'Novo Aprovador', password, passwordConfirmation: password };
    await acceptInvitation(manifest.invitation_token, form);
    // Uma dona nova (só no sistema novo) desativa a Ana, a única dona do Laravel.
    const nova = await createUser({ name: 'Nova Dona', role: RoleName.Owner });
    await toggleUserActive(
      await contextFor(nova),
      ANA,
      { active: false },
      new Date('2026-11-15T13:30:00Z'),
    );
    expect(report.outcome).toBe('ok');

    const rollback = cli();
    expect(await rollback.run('posts:laravel-rollback'), rollback.err.join()).toBe(EXIT.ok);
    expect(rollback.out).toContain(
      'Acessos que o sistema novo retirou desde a importação e que no Laravel ainda valem: 1 convite(s) aceito(s) (a conta criada sai com o banco) e 1 pessoa(s) desativada(s) → o SQL os retira no Laravel também.',
    );
    expect(rollback.out).toContain(
      '1 proprietário(s) entre as pessoas desativadas: o SQL não desativa no Laravel o último proprietário ativo de lá (o passo 6 do plano de volta precisa de um), e a conferência não o acusa. Se ele ficar ativo sem dever, desative-o pela tela do Laravel depois de cadastrar outro proprietário.',
    );
    const statements = rollback.out.filter((line) => /^(UPDATE|DELETE) /.test(line));
    const check = rollback.out.find((line) => line.startsWith('SELECT ')) ?? '';
    const connection = await mysql.createConnection(laravel.url);
    try {
      const one = async (query: string, values: unknown[]) =>
        ((await connection.query(query, values))[0] as Array<Record<string, unknown>>)[0];
      const [pending] = await connection.query(check);
      // Só o convite: a Ana, última dona ativa do Laravel, a conferência não acusa.
      expect((pending as Array<{ ulid: string }>).map((row) => row.ulid)).toEqual([NV001]);
      for (const statement of statements) {
        await connection.query(statement);
      }
      const [left] = await connection.query(check);
      expect(left).toEqual([]);
      expect(
        await one(
          'SELECT revoked_at IS NOT NULL AS revoked, accepted_at FROM invitations WHERE ulid = ?',
          [NV001],
        ),
      ).toEqual({ revoked: 1, accepted_at: null });
      // A Ana continua ativa no Laravel: sem ela, ninguém faria o "Excluir definitivamente".
      expect(await one('SELECT is_active FROM users WHERE ulid = ?', [ANA])).toEqual({
        is_active: 1,
      });
      // Com outra dona ativa no Laravel, a Ana da lista sai.
      await connection.query('UPDATE users SET is_active = 1 WHERE ulid = ?', [BRUNO]);
      await connection.query(
        "INSERT INTO model_has_roles (role_id, model_type, model_id) SELECT r.id, 'App\\\\Models\\\\User', u.id FROM roles r, users u WHERE r.name = 'owner' AND u.ulid = ?",
        [BRUNO],
      );
      for (const statement of statements) {
        await connection.query(statement);
      }
      expect(await one('SELECT is_active FROM users WHERE ulid = ?', [ANA])).toEqual({
        is_active: 0,
      });
      expect((await connection.query(check))[0]).toEqual([]);
    } finally {
      await connection.end();
    }

    // Recomeçar do zero (com o Laravel intocado, sem o SQL acima): a reimportação traz o convite
    // pendente de novo, e o after-restore o revoga.
    await laravel.drop();
    laravel = await createLaravelFixtureDb();
    const before = cli();
    expect(await before.run('posts:before-restore', '--desde=importacao'), before.err.join()).toBe(
      EXIT.ok,
    );
    await resetDb();
    await resetRedis();
    await importLaravel();
    await later();
    const [reimported] = await getDb()
      .select()
      .from(invitations)
      .where(eq(invitations.ulid, NV001));
    expect(reimported).toMatchObject({ acceptedAt: null, revokedAt: null });
    const after = cli();
    expect(await after.run('posts:after-restore', '--desde=importacao'), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out[0]).toContain('convide de novo quem ainda deve entrar');
    await expect(acceptInvitation(manifest.invitation_token, form)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
  it('papéis mudados no sistema novo (E1, §32): o plano de volta diz quem e imprime o SQL que, no MariaDB do Laravel, rebaixa o papel (model_has_roles, também de quem tem dois papéis lá, e client_user); a dona do Laravel rebaixada por uma dona que só existe no sistema novo continua dona lá; a promoção não vai; a conferência fica vazia', async () => {
    await importLaravel();
    const when = new Date('2026-11-15T13:30:00Z');
    const ana = await contextFor(await userByUlid(ANA));
    await changeUserRole(ana, BRUNO, { role: RoleName.Criador }, when);
    await changeUserRole(ana, CARLA, { role: RoleName.Criador }, when);
    await changeUserRole(ana, DAVI, { role: RoleName.Gestor }, when);
    const nova = await createUser({ name: 'Nova Dona', role: RoleName.Owner });
    await changeUserRole(await contextFor(nova), ANA, { role: RoleName.Admin }, when);

    const rollback = cli();
    expect(await rollback.run('posts:laravel-rollback'), rollback.err.join()).toBe(EXIT.ok);
    expect(
      rollback.out.some((line) =>
        line.startsWith(
          `${CARLA}  Carla Gestora  rebaixado(a) no sistema novo: Gestor de contas → Criador de conteúdo → o SQL rebaixa no Laravel também`,
        ),
      ),
    ).toBe(true);
    expect(rollback.out).toContain(
      `${DAVI}  Davi Criador  promovido(a) no sistema novo: Criador de conteúdo → Gestor de contas → no Laravel continua Criador de conteúdo (menos acesso; o Laravel não muda papel pela tela)`,
    );
    expect(
      rollback.out.some(
        (line) =>
          line.startsWith(
            `${ANA}  Ana Dona  rebaixado(a) no sistema novo: Proprietário → Administrador`,
          ) &&
          line.includes(
            'o proprietário só se outro, fora da lista, continua proprietário ativo lá',
          ),
      ),
    ).toBe(true);
    const statements = rollback.out.filter((line) => /^(UPDATE|DELETE|INSERT) /.test(line));
    const check = rollback.out.find((line) => line.startsWith('SELECT ')) ?? '';
    const connection = await mysql.createConnection(laravel.url);
    try {
      const rolesOf = async (ulid: string) => {
        const [rows] = await connection.query(
          "SELECT r.name FROM model_has_roles mhr JOIN roles r ON r.id = mhr.role_id JOIN users u ON u.id = mhr.model_id WHERE mhr.model_type = 'App\\\\Models\\\\User' AND u.ulid = ? ORDER BY r.name",
          [ulid],
        );
        return (rows as Array<{ name: string }>).map((row) => row.name);
      };
      const memberRoles = async (ulid: string) => {
        const [rows] = await connection.query(
          'SELECT DISTINCT cu.role FROM client_user cu JOIN users u ON u.id = cu.user_id WHERE u.ulid = ?',
          [ulid],
        );
        return (rows as Array<{ role: string }>).map((row) => row.role);
      };
      expect(await rolesOf(BRUNO)).toEqual(['admin', 'gestor']);
      expect(await rolesOf(CARLA)).toEqual(['gestor']);
      const [pending] = await connection.query(check);
      // Antes do SQL, a conferência acusa os dois rebaixados (a Ana não: seria a última dona).
      expect((pending as Array<{ ulid: string }>).map((row) => row.ulid).sort()).toEqual(
        [BRUNO, CARLA].sort(),
      );
      for (const statement of statements) {
        await connection.query(statement);
      }
      expect((await connection.query(check))[0]).toEqual([]);
      expect(await rolesOf(BRUNO)).toEqual(['criador']);
      expect(await rolesOf(CARLA)).toEqual(['criador']);
      expect(await memberRoles(CARLA)).toEqual(['criador']);
      expect(await rolesOf(ANA)).toEqual(['owner']);
      expect(await rolesOf(DAVI)).toEqual(['criador']);
      // Rodar o SQL de novo não muda nada (idempotente).
      for (const statement of statements) {
        await connection.query(statement);
      }
      expect(await rolesOf(BRUNO)).toEqual(['criador']);
      expect((await connection.query(check))[0]).toEqual([]);
    } finally {
      await connection.end();
    }
  });
});
