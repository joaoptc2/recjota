import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { and, eq, inArray } from 'drizzle-orm';
import pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, getPool } from '@/server/db/client';
import {
  activityLog,
  approvalLinks,
  clients,
  clientUser,
  cloudConnections,
  invitations,
  posts,
  postVersions,
  sessions,
  socialAccounts,
  users,
} from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { NotFoundError } from '@/server/lib/errors';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { revokeApprovalLink } from '@/server/modules/approvals/actions/links';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { CLI_TEXT, type CliIo, EXIT, runCli } from '@/server/modules/cli/commands';
import { disconnectCloudAccount } from '@/server/modules/cloud/actions/disconnect-account';
import { disconnectInstagramAccount } from '@/server/modules/instagram/actions/disconnect-account';
import { reschedulePost } from '@/server/modules/posts/actions/reschedule-post';
import { transitionPost } from '@/server/modules/posts/transition';
import { checkContainers, dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import {
  RESTORE_LIST_PATH,
  restoreInvalidMessage,
} from '@/server/modules/publishing/restore-guard';
import { acceptInvitation } from '@/server/modules/users/actions/accept-invitation';
import { changeUserRole } from '@/server/modules/users/actions/change-user-role';
import { unlinkUserFromClient } from '@/server/modules/users/actions/client-membership';
import { revokeInvitation } from '@/server/modules/users/actions/revoke-invitation';
import { toggleUserActive } from '@/server/modules/users/actions/toggle-user-active';
import { resolveStoragePath } from '@/server/storage';
import { PostStatus, RoleName, UserType } from '@/shared/enums';
import { GUARD_TEXT } from '@/shared/rules/restore-guard';
import {
  approvalScenario,
  approvalsOf,
  linksOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis, withDatabase } from '../../helpers/db';
import {
  createCloudConnection,
  createInvitation,
  createPost,
  createUser,
  type PostRow,
} from '../../helpers/factories';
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
  // A lista fica no volume (um diretório só para o arquivo de testes): cada teste começa sem ela.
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
    const edited = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'scheduled',
      scheduledAt: new Date('2026-12-19T12:00:00Z'),
    });
    const old = await createPost({
      clientId: s.client.id,
      state: 'published',
      publishedAt: new Date('2026-12-01T12:00:00Z'),
    });
    // Tudo isto aconteceu antes do backup.
    await getPool().query('update posts set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();

    // Depois do backup: o cliente aprova e o post sai; o agendado já estava no Instagram e foi
    // cancelado pela CLI; outro é reagendado; um post novo é criado e publicado.
    await decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('09:00'));
    await publish(awaiting, at('09:10'));
    const canceled = cli();
    expect(await canceled.run('posts:cancel', scheduled.ulid), canceled.err.join()).toBe(EXIT.ok);
    await reschedulePost(s.ctx.gestor, edited.ulid, new Date('2026-12-22T12:00:00Z'));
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
      edited.ulid,
      expect.stringMatching(/^Lista guardada/),
    ]);
    expect(before.out[0]).toContain('Acme Café  publicado em 2026-12-05 09:10 UTC');
    expect(before.out[2]).toContain('cancelado em');
    expect(before.out[2]).toContain('(volta "Cancelado")');
    expect(before.out[3]).toContain('alterado em');
    expect(before.out.at(-1)).toBe(
      `Lista guardada: 3 post(s) publicado(s) ou cancelado(s), 1 alterado(s), 0 cliente(s) excluído(s) e 0 acesso(s) retirado(s) desde 2026-12-05 08:30 UTC. Depois de restaurar, antes de ligar o worker, rode: docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=${BACKUP}`,
    );
    expect(before.out.join('\n')).not.toContain(old.ulid);

    await restore(dump);
    await resetRedis();

    // O buraco: de volta "Aguardando cliente", com o link valendo; o posts:cancel sem
    // --ja-publicado o recusa. O posts:due não libera o worker com a lista pendente (sem ela, ele
    // não mostraria o post aguardando), e o despachante não publica nada.
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.AwaitingClient);
    expect((await linksOf(awaiting)).some((link) => link.revokedAt === null)).toBe(true);
    const due = cli();
    expect(await due.run('posts:due')).toBe(EXIT.failed);
    expect(due.out).toEqual([]);
    expect(due.err[0]).toContain(
      `${CLI_TEXT.restorePending} (2026-12-05 08:30 UTC) ainda não aplicada`,
    );
    expect(due.err[0]).toContain(
      `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=${BACKUP}`,
    );
    const plain = cli();
    expect(await plain.run('posts:cancel', awaiting.ulid)).toBe(EXIT.failed);
    expect(plain.err[0]).toContain('(situação: Aguardando cliente)');
    expect(plain.err[0]).toContain('posts:cancel --ja-publicado');

    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out).toEqual([
      `${awaiting.ulid}  Acme Café  publicado ou cancelado depois de 2026-12-05 08:30 UTC: estava "Aguardando cliente", agora "Cancelado" (links de aprovação revogados).`,
      `${created.ulid}  não existe no banco restaurado (criado depois de 2026-12-05 08:30 UTC): nada a fazer.`,
      `${scheduled.ulid}  Acme Café  publicado ou cancelado depois de 2026-12-05 08:30 UTC: estava "Agendado", agora "Cancelado" (links de aprovação revogados).`,
      `${edited.ulid}  Acme Café  alterado depois de 2026-12-05 08:30 UTC: estava "Agendado", voltou a "Rascunho" (links de aprovação revogados) — a equipe confere e reenvia pela tela.`,
      'Pronto: nenhum post da lista volta a sair pelo worker. 2 cancelado(s), 1 de volta a rascunho, 1 sem mudança, 0 cliente(s) excluído(s) de novo, 0 acesso(s) retirado(s) de novo e 0 sessão(ões) encerrada(s). Agora confira o posts:due antes de ligar o worker.',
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

    // O cancelado pela CLI depois do backup (já estava no Instagram) volta "Cancelado".
    expect((await reloadPost(scheduled)).status).toBe(PostStatus.Canceled);
    expect(await reloadPost(edited)).toMatchObject({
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
    expect(again.out.at(-1)).toContain('0 cancelado(s), 0 de volta a rascunho, 4 sem mudança');
    expect(again.out[0]).toContain('já está "Cancelado": nada a fazer.');
  });

  it('a lista vale só para o mesmo ponto (também o nome do .gpg); a já aplicada se confirma por 24 horas e, de outro ponto, não cobre a restauração; sem lista, a mensagem manda rodar o before-restore com o banco antigo se ainda não restaurou, ou seguir pelo posts:due --sem-lista; --desde ausente, inválido ou no futuro é uso errado', async () => {
    await approvalScenario();
    const empty = cli();
    expect(await empty.run('posts:before-restore', '--desde=2026-12-05 08:30')).toBe(EXIT.ok);
    expect(empty.out).toEqual([
      `Lista guardada (vazia): nenhum post foi publicado nem alterado, nenhum cliente foi excluído e nenhum acesso foi retirado desde 2026-12-05 08:30 UTC. Depois de restaurar, antes de ligar o worker, rode mesmo assim: docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde="2026-12-05 08:30"`,
    ]);
    // Pendente, a lista de outro ponto manda aplicá-la com o ponto dela.
    const other = cli();
    expect(await other.run('posts:after-restore', '--desde=2026-12-05 08:00')).toBe(EXIT.failed);
    expect(other.err[0]).toContain(
      'A lista guardada é de outro ponto (2026-12-05 08:30 UTC); o --desde pediu 2026-12-05 08:00 UTC',
    );
    // O nome do backup com a mesma hora é o mesmo ponto — também o da cópia cifrada de fora.
    const same = cli();
    expect(await same.run('posts:after-restore', `--desde=${BACKUP}.gpg`)).toBe(EXIT.ok);
    expect(same.out).toEqual([
      'Pronto: nenhum post da lista volta a sair pelo worker. 0 cancelado(s), 0 de volta a rascunho, 0 sem mudança, 0 cliente(s) excluído(s) de novo, 0 acesso(s) retirado(s) de novo e 0 sessão(ões) encerrada(s). Agora confira o posts:due antes de ligar o worker.',
    ]);
    const late = cli(new Date(NOW.getTime() + 25 * 3_600_000));
    expect(await late.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.failed);
    expect(late.err[0]).toContain('já foi aplicada, há mais de 24 horas');
    expect(late.err[0]).toContain('Se você ainda não restaurou, rode antes, com o banco antigo');
    // A aplicada de outro ponto não cobre esta restauração: nada de "aplique-a com o ponto dela".
    const appliedOther = cli();
    expect(await appliedOther.run('posts:after-restore', '--desde=2026-12-05 08:00')).toBe(
      EXIT.failed,
    );
    expect(appliedOther.err[0]).toContain('Nenhuma lista guardada para 2026-12-05 08:00 UTC.');
    await unlink(resolveStoragePath(RESTORE_LIST_PATH));
    const missing = cli();
    expect(await missing.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.failed);
    expect(missing.err[0]).toContain('Nenhuma lista guardada para 2026-12-05 08:30 UTC.');
    expect(missing.err[0]).toContain(
      `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:before-restore --desde=${BACKUP}`,
    );
    expect(missing.err[0]).toContain('cli posts:due --sem-lista');
    expect(missing.err[0]).toContain('posts:cancel --ja-publicado <ULID>');
    expect(missing.err[0]).toContain('exclua de novo (clients:erase)');
    // Sem a lista, o banco restaurado traz as sessões, os papéis e os convites da hora do backup
    // (E1, §32): encerrar todas as sessões e revogar os convites aceitos depois dele.
    expect(missing.err[0]).toContain('encerre todas as sessões com cli sessions:end-all');
    expect(missing.err[0]).toContain('papéis rebaixados');
    expect(missing.err[0]).toContain(
      'os convites aceitos depois do backup voltam pendentes, com o link do e-mail valendo: revogue-os em "Convites pendentes"',
    );
    for (const argv of [
      ['posts:before-restore'],
      ['posts:before-restore', '--desde=ontem'],
      ['posts:before-restore', '--desde=recjota-20261205-083000.sql.gz.zip'],
    ]) {
      const usage = cli();
      expect(await usage.run(...argv), argv.join(' ')).toBe(EXIT.usage);
      expect(usage.err.join()).toContain('recjota-AAAAMMDD-HHMMSS.sql.gz');
    }
    const future = cli();
    expect(await future.run('posts:after-restore', '--desde=2026-12-06 08:00')).toBe(EXIT.usage);
    expect(future.err).toEqual([
      'O --desde (2026-12-06 08:00 UTC) está no futuro (agora são 2026-12-05 10:00 UTC): o ponto é a hora do backup restaurado, em UTC. Confira o nome do arquivo ou a data digitada.',
    ]);
  });

  it('lista pendente de qualquer idade (o before-restore na sexta, a restauração terminada no sábado): seguindo as mensagens, o after-restore a aplica, o publicado termina "Cancelado" e o posts:due libera', async () => {
    const { post: awaiting, token } = await awaitingPost();
    await getPool().query('update posts set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    await decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('09:00'));
    await publish(awaiting, at('09:10'));
    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    await restore(dump);
    await resetRedis();

    const saturday = new Date(NOW.getTime() + 25 * 3_600_000);
    const blocked = cli(saturday);
    expect(await blocked.run('posts:due')).toBe(EXIT.failed);
    const suggested = /(posts:after-restore --desde=\S+)/.exec(blocked.err[0] ?? '')?.[1];
    expect(suggested).toBe(`posts:after-restore --desde=${BACKUP}`);
    const applied = cli(saturday);
    expect(await applied.run(...(suggested ?? '').split(' ')), applied.err.join()).toBe(EXIT.ok);
    expect(applied.out.at(-1)).toMatch(/^Pronto: nenhum post da lista volta a sair pelo worker/);
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.Canceled);
    const due = cli(saturday);
    expect(await due.run('posts:due')).toBe(EXIT.ok);
    expect(due.out).toEqual(['Nenhum post seria publicado agora: o worker pode ser ligado.']);
  });

  it('convite enviado antes do backup, aceito depois e a pessoa desativada: a conta some com o banco e o convite voltaria pendente; o before-restore o guarda, o after-restore o revoga e diz que a pessoa não existe no banco restaurado e quem convidar de novo — o link do e-mail não entra mais', async () => {
    await approvalScenario();
    const owner = await createUser({ name: 'Olga Dona', role: RoleName.Owner });
    const { invitation, token } = await createInvitation({
      type: UserType.Agency,
      role: RoleName.Gestor,
      email: 'ex-funcionario@agencia.test',
    });
    await getPool().query('update users set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    // Depois do backup: a pessoa aceita o convite e, mais tarde, a dona a desativa.
    const accepted = await acceptInvitation(token, {
      name: 'Ex Funcionário',
      password: 'senha-do-convite-1',
      passwordConfirmation: 'senha-do-convite-1',
    });
    await toggleUserActive(
      await contextFor(owner),
      accepted.user.ulid,
      { active: false },
      at('09:30'),
    );

    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out[0]).toBe(
      'Acessos retirados desde 2026-12-05 08:30 UTC, que voltariam a valer com o banco: 1 convite(s) aceito(s) (a conta criada sai com o banco) e 1 pessoa(s) desativada(s). O posts:after-restore os retira de novo.',
    );
    const stored = JSON.parse(await readFile(resolveStoragePath(RESTORE_LIST_PATH), 'utf8')) as {
      revoked: { acceptedInvitations: string[]; people: string[] };
    };
    expect(stored.revoked.acceptedInvitations).toEqual([invitation.ulid]);
    expect(stored.revoked.people).toEqual([accepted.user.ulid]);

    await restore(dump);
    await resetRedis();
    // No banco restaurado, a conta não existe e o convite está pendente de novo.
    expect(await getDb().select().from(users).where(eq(users.ulid, accepted.user.ulid))).toEqual(
      [],
    );
    const [pending] = await getDb()
      .select()
      .from(invitations)
      .where(eq(invitations.id, invitation.id));
    expect(pending).toMatchObject({ acceptedAt: null, revokedAt: null });

    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out[0]).toContain(
      'retirados de novo: 1 convite(s) aceito(s) (a conta criada sai com o banco).',
    );
    // A linha final soma o convite aceito que acabou de ser revogado.
    expect(after.out.at(-1)).toContain('1 acesso(s) retirado(s) de novo');
    expect(after.out[0]).toContain(
      '1 item(ns) da lista não existe(m) no banco restaurado (criados depois de 2026-12-05 08:30 UTC, entre eles 1 pessoa(s)): nada a retirar neles.',
    );
    expect(after.out[0]).toContain(
      'Quem entrou por convite depois de 2026-12-05 08:30 UTC saiu com o banco (a conta foi criada depois) e o convite foi revogado: convide de novo quem ainda deve entrar (a equipe em Configurações › "Usuários da agência"; o cliente em "Convidar pessoa", na página do cliente).',
    );
    const [revoked] = await getDb()
      .select()
      .from(invitations)
      .where(eq(invitations.id, invitation.id));
    expect(revoked?.revokedAt).not.toBeNull();
    // O link do e-mail não cria a conta de novo.
    await expect(
      acceptInvitation(token, {
        name: 'Ex Funcionário',
        password: 'senha-do-convite-1',
        passwordConfirmation: 'senha-do-convite-1',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(
      await getDb().select().from(users).where(eq(users.email, 'ex-funcionario@agencia.test')),
    ).toEqual([]);
  });

  it('lista ilegível fecha: o motor não publica, o posts:due recusa (e o --sem-lista confere e lembra dela), o after-restore e o before-restore não a usam nem a sobrescrevem — nenhuma mensagem manda rodar o before-restore no banco já restaurado —; descartada com --descartar, a publicação volta', async () => {
    const s = await approvalScenario();
    const due = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'scheduled',
      scheduledAt: at('09:00'),
    });
    const listing = cli();
    expect(await listing.run('posts:before-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    // A lista danificada: um ULID que não é ULID (fora do schema).
    const file = resolveStoragePath(RESTORE_LIST_PATH);
    const list = JSON.parse(await readFile(file, 'utf8')) as { published: string[] };
    list.published.push('nao-e-ulid');
    await writeFile(file, JSON.stringify(list));
    const damaged = await readFile(file, 'utf8');

    const log = captureLogger();
    const suspended = await dispatchDuePosts({
      now: NOW,
      logger: log.logger,
      enqueue: async () => {
        throw new Error('nada deveria ser enfileirado');
      },
    });
    expect(suspended).toMatchObject({ suspended: true, dispatched: 0 });
    expect(suspended.summary).toBe(`Publicação suspensa. ${restoreInvalidMessage()}`);
    const net = await checkContainers({
      now: NOW,
      logger: captureLogger().logger,
      enqueue: async () => {
        throw new Error('nada deveria ser enfileirado');
      },
    });
    expect(net).toMatchObject({ suspended: true, requeued: 0, resumed: 0 });

    const blocked = cli();
    expect(await blocked.run('posts:due')).toBe(EXIT.failed);
    expect(blocked.err).toEqual([restoreInvalidMessage()]);
    expect(restoreInvalidMessage()).toContain('posts:before-restore --descartar');
    expect(restoreInvalidMessage()).toContain('posts:due --sem-lista');
    expect(restoreInvalidMessage()).not.toContain('posts:before-restore --desde');
    const withoutList = cli();
    expect(await withoutList.run('posts:due', '--sem-lista')).toBe(EXIT.ok);
    expect(withoutList.out[0]).toContain(due.ulid);
    expect(withoutList.out.at(-1)).toContain(
      'A lista ilegível do posts:before-restore continua no volume storage',
    );
    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.failed);
    expect(after.err).toEqual([restoreInvalidMessage()]);
    const again = cli();
    expect(await again.run('posts:before-restore', `--desde=${BACKUP}`)).toBe(EXIT.failed);
    expect(again.err).toEqual([restoreInvalidMessage()]);
    expect(await readFile(file, 'utf8')).toBe(damaged);

    const discard = cli();
    expect(await discard.run('posts:before-restore', '--descartar')).toBe(EXIT.ok);
    expect(discard.out[0]).toMatch(/^Lista ilegível descartada\. O worker volta a publicar\./);
    const released = await dispatchDuePosts({
      now: NOW,
      logger: captureLogger().logger,
      enqueue: async () => undefined,
    });
    expect(released.suspended).toBeUndefined();
    expect(released.lines[0]).toContain(`#${due.id} despachado`);
  });

  it('banco que volta duas vezes ao mesmo backup: a lista feita no banco recém-restaurado, antes do after-restore, soma-se à primeira (o publicado termina "Cancelado"); e o que o after-restore cancelou continua "Cancelado" na restauração seguinte, nunca "Rascunho"', async () => {
    const { post: awaiting, token } = await awaitingPost();
    await getPool().query('update posts set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    await decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('09:00'));
    await publish(awaiting, at('09:10'));

    const first = cli();
    expect(await first.run('posts:before-restore', `--desde=${BACKUP}`), first.err.join()).toBe(
      EXIT.ok,
    );
    expect(first.out.at(-1)).toContain('Lista guardada: 1 post(s) publicado(s) ou cancelado(s)');
    await restore(dump);
    await resetRedis();

    // Algo deu errado e a pessoa volta ao começo da 8.4 sem aplicar a lista: o banco agora é o
    // restaurado, em que o post publicado voltou "Aguardando cliente".
    const second = cli();
    expect(await second.run('posts:before-restore', `--desde=${BACKUP}`), second.err.join()).toBe(
      EXIT.ok,
    );
    expect(second.out).toEqual([
      expect.stringContaining(
        'A lista anterior de 2026-12-05 08:30 UTC (feita em 2026-12-05 10:00 UTC) ainda não tinha sido aplicada: o que estava nela continua na lista',
      ),
      expect.stringMatching(
        /^Lista guardada: 1 post\(s\) publicado\(s\) ou cancelado\(s\), 0 alterado\(s\), 0 cliente\(s\) excluído\(s\) e 0 acesso\(s\) retirado\(s\) desde 2026-12-05 08:30 UTC\./,
      ),
    ]);
    await restore(dump);
    await resetRedis();
    const applied = cli();
    expect(await applied.run('posts:after-restore', `--desde=${BACKUP}`), applied.err.join()).toBe(
      EXIT.ok,
    );
    expect(applied.out[0]).toContain('estava "Aguardando cliente", agora "Cancelado"');
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.Canceled);

    // Restaurar o mesmo backup outra vez: o cancelado pelo after-restore entra como cancelado e
    // volta "Cancelado" — "Rascunho" seria reenviado pela equipe e aprovado de novo pelo cliente.
    const third = cli();
    expect(await third.run('posts:before-restore', `--desde=${BACKUP}`), third.err.join()).toBe(
      EXIT.ok,
    );
    expect(third.out[0]).toContain(`${awaiting.ulid}  Acme Café  cancelado em`);
    expect(third.out.at(-1)).toContain(
      'Lista guardada: 1 post(s) publicado(s) ou cancelado(s), 0 alterado(s)',
    );
    await restore(dump);
    await resetRedis();
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.AwaitingClient);
    const again = cli();
    expect(await again.run('posts:after-restore', `--desde=${BACKUP}`), again.err.join()).toBe(
      EXIT.ok,
    );
    expect(again.out[0]).toContain('agora "Cancelado"');
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.Canceled);
    const versions = await getDb()
      .select({ summary: postVersions.changeSummary })
      .from(postVersions)
      .where(eq(postVersions.postId, awaiting.id));
    expect(versions.map((row) => row.summary)).not.toContain(GUARD_TEXT.versionDrafted);
    await expect(
      decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('10:30')),
    ).rejects.toThrow();
  });

  it('cliente excluído de vez (LGPD) depois do backup: a lista guarda o cliente, a restauração o traz de volta inteiro (o posts:due não o mostra) e o after-restore refaz a exclusão — sem o cliente, os posts, a conta conectada e as pessoas só dele, e nada no despachante', async () => {
    const s = await approvalScenario();
    const kept = await approvalScenario({ client: { name: 'Outra Loja' } });
    const scheduled = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'scheduled',
      scheduledAt: new Date('2026-12-20T15:00:00Z'),
    });
    const keptPost = await createPost({
      clientId: kept.client.id,
      socialAccountId: kept.account.id,
      state: 'scheduled',
      scheduledAt: new Date('2026-12-21T15:00:00Z'),
    });
    await getPool().query('update posts set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    const usersBefore = (await getDb().select({ id: users.id }).from(users)).length;

    const erase = cli();
    expect(
      await erase.run('clients:erase', s.client.ulid, '--confirmar=Acme Café'),
      erase.err.join(),
    ).toBe(EXIT.ok);

    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out).toEqual([
      expect.stringMatching(
        new RegExp(
          `^${s.client.ulid}  Acme Café  excluído definitivamente \\(LGPD\\) em .*: o posts:after-restore refaz a exclusão\\.$`,
        ),
      ),
      expect.stringMatching(
        /^Lista guardada: 0 post\(s\) publicado\(s\) ou cancelado\(s\), 0 alterado\(s\), 1 cliente\(s\) excluído\(s\) e 0 acesso\(s\) retirado\(s\) desde 2026-12-05 08:30 UTC\./,
      ),
    ]);

    await restore(dump);
    await resetRedis();
    // De volta inteiro: o cliente, o post agendado, a conta com o token e as pessoas.
    expect((await reloadPost(scheduled)).status).toBe(PostStatus.Scheduled);
    expect((await getDb().select({ id: users.id }).from(users)).length).toBe(usersBefore);
    const due = cli();
    expect(await due.run('posts:due')).toBe(EXIT.failed);
    expect(due.err[0]).toContain(CLI_TEXT.restorePending);

    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out).toEqual([
      `${s.client.ulid}  Acme Café  excluído definitivamente (LGPD) depois de 2026-12-05 08:30 UTC: voltou com o banco e foi excluído de novo (0 arquivo(s) e 2 pessoa(s) do portal removidos).`,
      'Pronto: nenhum post da lista volta a sair pelo worker. 0 cancelado(s), 0 de volta a rascunho, 0 sem mudança, 1 cliente(s) excluído(s) de novo, 0 acesso(s) retirado(s) de novo e 0 sessão(ões) encerrada(s). Agora confira o posts:due antes de ligar o worker.',
    ]);
    expect(await getDb().select().from(clients).where(eq(clients.id, s.client.id))).toEqual([]);
    expect(await getDb().select().from(posts).where(eq(posts.clientId, s.client.id))).toEqual([]);
    expect(
      await getDb().select().from(socialAccounts).where(eq(socialAccounts.clientId, s.client.id)),
    ).toEqual([]);
    const approverId = s.approver?.id ?? 0;
    expect(await getDb().select().from(users).where(eq(users.id, approverId))).toEqual([]);
    // O outro cliente fica como estava.
    expect((await reloadPost(keptPost)).status).toBe(PostStatus.Scheduled);
    const dispatched: number[] = [];
    await dispatchDuePosts({
      now: new Date('2027-01-10T00:00:00Z'),
      logger: captureLogger().logger,
      enqueue: async (jobs) => {
        dispatched.push(...jobs.map((job) => Number((job.payload as { postId?: number }).postId)));
      },
    });
    expect(dispatched).not.toContain(scheduled.id);
    // De novo: o cliente não existe mais, nada a fazer.
    const again = cli();
    expect(await again.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    expect(again.out[0]).toBe(
      `${s.client.ulid}  cliente excluído depois de 2026-12-05 08:30 UTC: não existe no banco restaurado; nada a fazer.`,
    );
  });

  it('backup danificado trocado pelo anterior: o after-restore com o --desde do backup restaurado recusa "outro ponto" e manda aplicar a lista com o ponto dela (nunca o before-restore no banco já restaurado); seguindo a mensagem, o publicado termina "Cancelado"', async () => {
    const { post: awaiting, token } = await awaitingPost();
    await getPool().query('update posts set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    await decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('09:00'));
    await publish(awaiting, at('09:10'));
    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    // O backup das 08:30 estava danificado: a pessoa restaura o das 08:00 e usa o nome dele.
    await restore(dump);
    await resetRedis();
    const wrong = cli();
    expect(await wrong.run('posts:after-restore', '--desde=recjota-20261205-080000.sql.gz')).toBe(
      EXIT.failed,
    );
    const message = wrong.err[0] ?? '';
    expect(message).toContain(
      'A lista guardada é de outro ponto (2026-12-05 08:30 UTC); o --desde pediu 2026-12-05 08:00 UTC.',
    );
    expect(message).not.toMatch(/posts:before-restore --desde/);
    const suggested = /(posts:after-restore --desde=\S+)/.exec(message)?.[1] ?? '';
    expect(suggested).toBe(`posts:after-restore --desde=${BACKUP}`);
    const follow = cli();
    expect(await follow.run(...suggested.split(' ')), follow.err.join()).toBe(EXIT.ok);
    expect(follow.out.at(-1)).toMatch(/^Pronto: nenhum post da lista volta a sair pelo worker/);
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.Canceled);
    await expect(
      decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('10:05')),
    ).rejects.toThrow();
  });

  it('a lista não aplicada de outro ponto soma-se à nova: o before-restore rodado no banco já restaurado (o comando da mensagem antiga) não apaga o publicado, e o after-restore o deixa "Cancelado" com o link revogado', async () => {
    const { post: awaiting, token } = await awaitingPost();
    await getPool().query('update posts set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    await decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('09:00'));
    await publish(awaiting, at('09:10'));
    const first = cli();
    expect(await first.run('posts:before-restore', `--desde=${BACKUP}`), first.err.join()).toBe(
      EXIT.ok,
    );
    await restore(dump);
    await resetRedis();
    // A lista tirada do banco restaurado sai vazia; somada à pendente, o post continua nela.
    const second = cli();
    expect(
      await second.run('posts:before-restore', '--desde=recjota-20261205-080000.sql.gz'),
      second.err.join(),
    ).toBe(EXIT.ok);
    expect(second.out).toEqual([
      'A lista anterior, de outro ponto (2026-12-05 08:30 UTC, feita em 2026-12-05 10:00 UTC), ainda não tinha sido aplicada: o que estava nela continua na lista, somado ao de agora (o banco já tinha voltado uma vez).',
      expect.stringMatching(
        /^Lista guardada: 1 post\(s\) publicado\(s\) ou cancelado\(s\), 0 alterado\(s\), 0 cliente\(s\) excluído\(s\) e 0 acesso\(s\) retirado\(s\) desde 2026-12-05 08:00 UTC\./,
      ),
    ]);
    const after = cli();
    expect(
      await after.run('posts:after-restore', '--desde=2026-12-05 08:00'),
      after.err.join(),
    ).toBe(EXIT.ok);
    expect(after.out[0]).toContain('estava "Aguardando cliente", agora "Cancelado"');
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.Canceled);
    expect((await linksOf(awaiting)).every((link) => link.revokedAt !== null)).toBe(true);
  });

  it('acessos retirados depois do backup voltam com o banco e o after-restore os retira de novo: o link revogado não decide, a conta desconectada fica sem token (o post dela não sai por ela), a pessoa desativada continua desativada, o acesso removido, o convite revogado e a nuvem desconectada não voltam, e todas as sessões caem; o que foi retirado antes do backup não entra na lista', async () => {
    const { s, post: awaiting, token } = await awaitingPost();
    const owner = await createUser({ name: 'Olga Dona', role: RoleName.Owner });
    const ownerCtx = await contextFor(owner);
    const scheduled = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'scheduled',
      scheduledAt: new Date('2026-12-20T15:00:00Z'),
    });
    const { invitation } = await createInvitation({
      type: UserType.Client,
      role: RoleName.ClientViewer,
      clientId: s.client.id,
    });
    const { invitation: oldInvitation } = await createInvitation({ revokedAt: at('07:00') });
    const cloud = await createCloudConnection({ clientId: s.client.id, userId: s.gestor.id });
    await getPool().query(
      `insert into sessions (token_hash, user_id, expires_at) values ('sessao-do-backup', $1, $2)`,
      [s.viewer.id, new Date('2027-01-01T00:00:00Z')],
    );
    await getPool().query('update posts set updated_at = $1', [at('07:30')]);
    await getPool().query('update users set updated_at = $1', [at('07:30')]);
    await getPool().query('update cloud_connections set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    const [link] = await linksOf(awaiting);
    if (link === undefined) {
      throw new Error('cenário sem link');
    }

    // Depois do backup, a agência retira acessos (o link encaminhado por engano, a conta, a
    // pessoa, o acesso ao cliente, o convite e a nuvem).
    await revokeApprovalLink(s.ctx.gestor, { linkUlid: link.ulid }, at('09:00'));
    await disconnectInstagramAccount(ownerCtx, { accountUlid: s.account.ulid }, at('09:05'));
    await toggleUserActive(ownerCtx, s.criador.ulid, { active: false }, at('09:10'));
    await unlinkUserFromClient(ownerCtx, s.client.ulid, s.viewer.ulid, at('09:15'));
    await revokeInvitation(ownerCtx, invitation.ulid);
    await disconnectCloudAccount(ownerCtx, { connectionUlid: cloud.ulid }, at('09:20'));

    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out).toEqual([
      'Acessos retirados desde 2026-12-05 08:30 UTC, que voltariam a valer com o banco: 1 link(s) de aprovação revogado(s), 1 convite(s) revogado(s), 1 conta(s) do Instagram desconectada(s), 1 conexão(ões) de nuvem desfeita(s), 1 pessoa(s) desativada(s) e 1 acesso(s) a cliente removido(s). O posts:after-restore os retira de novo.',
      expect.stringMatching(
        /^Lista guardada: 0 post\(s\) publicado\(s\) ou cancelado\(s\), 0 alterado\(s\), 0 cliente\(s\) excluído\(s\) e 6 acesso\(s\) retirado\(s\) desde 2026-12-05 08:30 UTC\./,
      ),
    ]);
    const stored = JSON.parse(readFileSync(resolveStoragePath(RESTORE_LIST_PATH), 'utf8')) as {
      revoked: { invitations: string[] };
    };
    expect(stored.revoked.invitations).toEqual([invitation.ulid]);
    expect(stored.revoked.invitations).not.toContain(oldInvitation.ulid);

    await restore(dump);
    await resetRedis();
    // Tudo voltou a valer com o banco.
    const [account] = await getDb()
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, s.account.id));
    expect(account?.deletedAt).toBeNull();
    expect(account?.accessToken).not.toBeNull();
    expect((await linksOf(awaiting)).find((row) => row.id === link.id)?.revokedAt).toBeNull();

    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out).toEqual([
      'Acessos retirados depois de 2026-12-05 08:30 UTC, retirados de novo: 1 link(s) de aprovação revogado(s), 1 convite(s) revogado(s), 1 conta(s) do Instagram desconectada(s), 1 conexão(ões) de nuvem desfeita(s), 1 pessoa(s) desativada(s) e 1 acesso(s) a cliente removido(s). 1 sessão(ões) encerrada(s): todos entram de novo.',
      'Pronto: nenhum post da lista volta a sair pelo worker. 0 cancelado(s), 0 de volta a rascunho, 0 sem mudança, 0 cliente(s) excluído(s) de novo, 6 acesso(s) retirado(s) de novo e 1 sessão(ões) encerrada(s). Agora confira o posts:due antes de ligar o worker.',
    ]);
    // O link revogado não decide mais.
    await expect(
      decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('10:05')),
    ).rejects.toThrow();
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.AwaitingClient);
    // A conta fica desconectada, sem token: o despachante entrega o post sem conta (falha com a
    // instrução), nunca publica pela conta.
    const [disconnected] = await getDb()
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, s.account.id));
    expect(disconnected?.deletedAt).not.toBeNull();
    expect(disconnected?.accessToken).toBeNull();
    expect(disconnected?.refreshToken).toBeNull();
    const dispatched = await dispatchDuePosts({
      now: new Date('2026-12-20T15:01:00Z'),
      logger: captureLogger().logger,
      enqueue: async () => undefined,
    });
    expect(dispatched.lines).toEqual([`#${scheduled.id} despachado (sem conta, v1).`]);
    // A pessoa continua desativada; o acesso ao cliente, o convite e a nuvem não voltam.
    const [criador] = await getDb().select().from(users).where(eq(users.id, s.criador.id));
    expect(criador?.isActive).toBe(false);
    expect(
      await getDb()
        .select()
        .from(clientUser)
        .where(and(eq(clientUser.userId, s.viewer.id), eq(clientUser.clientId, s.client.id))),
    ).toEqual([]);
    const [invite] = await getDb()
      .select()
      .from(invitations)
      .where(eq(invitations.id, invitation.id));
    expect(invite?.revokedAt).not.toBeNull();
    const [connection] = await getDb()
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, cloud.id));
    expect(connection).toMatchObject({ status: 'revoked', accessToken: null, refreshToken: null });
    expect(await getDb().select().from(sessions)).toEqual([]);
    const [revokedLink] = await getDb()
      .select()
      .from(approvalLinks)
      .where(eq(approvalLinks.id, link.id));
    expect(revokedLink?.revokedAt?.getTime()).toBe(NOW.getTime());

    // De novo: nada a retirar (já está retirado); idempotente.
    const again = cli();
    expect(await again.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    expect(again.out.at(-1)).toContain('0 acesso(s) retirado(s) de novo e 0 sessão(ões)');
  });

  it('o último proprietário ativo nunca é desativado pelo after-restore: quem o desativou não existe no banco restaurado; a saída diz que ele continua ativo', async () => {
    await approvalScenario();
    const first = await createUser({ name: 'Primeira Dona', role: RoleName.Owner });
    await getPool().query('update users set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    // Depois do backup: uma segunda dona entra e desativa a primeira.
    const second = await createUser({ name: 'Segunda Dona', role: RoleName.Owner });
    await toggleUserActive(await contextFor(second), first.ulid, { active: false }, at('09:00'));
    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out[0]).toContain('1 pessoa(s) desativada(s)');
    await restore(dump);
    await resetRedis();
    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out[0]).toContain(
      '1 proprietário(s) da lista continua(m) ativo(s): seria(m) o(s) último(s) ativo(s) — desative pela tela (Configurações › "Usuários da agência") depois de cadastrar outro.',
    );
    const [kept] = await getDb().select().from(users).where(eq(users.id, first.id));
    expect(kept?.isActive).toBe(true);
  });

  it('papel mudado depois do backup (E1, §32): o before-restore diz quem mudou (papel antes e depois); restaurado, o after-restore reaplica os rebaixamentos pela regra do "Mudar papel" — o vínculo acompanha, o aprovador que deixou de ser perde o link e a auditoria registra — e mostra a promoção para refazer pela tela; rodar de novo não muda nada', async () => {
    const { s, post: awaiting, token } = await awaitingPost();
    if (s.approver === undefined) {
      throw new Error('cenário sem aprovador');
    }
    const owner = await createUser({ name: 'Olga Dona', role: RoleName.Owner });
    const ownerCtx = await contextFor(owner);
    await getPool().query('update posts set updated_at = $1', [at('07:30')]);
    await getPool().query('update users set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();

    // Depois do backup: o aprovador passa a visualizador, o gestor a criador e a criadora a gestora.
    await changeUserRole(ownerCtx, s.approver.ulid, { role: RoleName.ClientViewer }, at('09:00'));
    await changeUserRole(ownerCtx, s.gestor.ulid, { role: RoleName.Criador }, at('09:05'));
    await changeUserRole(ownerCtx, s.criador.ulid, { role: RoleName.Gestor }, at('09:10'));

    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out).toContain(
      `${s.approver.ulid}  Marcos da Acme  papel mudado desde 2026-12-05 08:30 UTC: Aprovador do cliente → Visualizador do cliente. Com o banco, voltaria a ser Aprovador do cliente: o posts:after-restore o rebaixa de novo.`,
    );
    expect(before.out).toContain(
      `${s.gestor.ulid}  Gabriel Gestor  papel mudado desde 2026-12-05 08:30 UTC: Gestor de contas → Criador de conteúdo. Com o banco, voltaria a ser Gestor de contas: o posts:after-restore o rebaixa de novo.`,
    );
    expect(before.out).toContain(
      `${s.criador.ulid}  Carla Criadora  papel mudado desde 2026-12-05 08:30 UTC: Criador de conteúdo → Gestor de contas. Com o banco, volta a Criador de conteúdo (menos acesso): o posts:after-restore mostra para você refazer pela tela.`,
    );
    // A promoção não é acesso retirado nem é reaplicada: o resumo conta só os rebaixamentos (que
    // o after-restore retira de novo) e diz à parte o que fica para refazer pela tela.
    const revokedSummary = before.out.find((line) => line.startsWith('Acessos retirados'));
    expect(revokedSummary).toContain(
      'que voltariam a valer com o banco: 1 link(s) de aprovação revogado(s) e 2 papel(is) rebaixado(s). O posts:after-restore os retira de novo.',
    );
    expect(before.out.at(-1)).toContain(
      ', 3 acesso(s) retirado(s) e 1 papel(is) promovido(s) a refazer pela tela desde 2026-12-05 08:30 UTC.',
    );

    await restore(dump);
    await resetRedis();
    // Tudo voltou com o banco: o aprovador decidiria pelo link do e-mail.
    const roleOf = async (id: number) =>
      (await getDb().select().from(users).where(eq(users.id, id)))[0]?.role;
    expect(await roleOf(s.approver.id)).toBe(RoleName.ClientAdmin);
    expect(await roleOf(s.gestor.id)).toBe(RoleName.Gestor);

    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    // O link do aprovador sai junto com o rebaixamento (a regra do "Mudar papel"): na volta dos
    // links ele já está revogado.
    expect(after.out.find((line) => line.startsWith('Acessos retirados'))).toContain(
      'retirados de novo: 2 papel(is) rebaixado(s).',
    );
    expect(after.out).toContain(
      `${s.criador.ulid}  Carla Criadora  voltou a Criador de conteúdo com o banco (depois de 2026-12-05 08:30 UTC passou a Gestor de contas, um papel maior): se ainda deve ser Gestor de contas, mude o papel pela tela (em Configurações › "Usuários da agência" › "Mudar papel").`,
    );
    expect(await roleOf(s.approver.id)).toBe(RoleName.ClientViewer);
    expect(await roleOf(s.gestor.id)).toBe(RoleName.Criador);
    expect(await roleOf(s.criador.id)).toBe(RoleName.Criador);
    const links = await getDb().select().from(clientUser);
    expect(links.find((row) => row.userId === s.approver?.id)?.role).toBe(RoleName.ClientViewer);
    expect(links.find((row) => row.userId === s.gestor.id)?.role).toBe(RoleName.Criador);
    // O visualizador não decide pelo link que já tinha recebido.
    await expect(
      decideByMagicLink(token, { postUlid: awaiting.ulid, decision: 'approved' }, at('10:05')),
    ).rejects.toThrow();
    expect((await reloadPost(awaiting)).status).toBe(PostStatus.AwaitingClient);
    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.event, 'role_changed'));
    expect(
      audit
        .filter((row) => row.causerId === null)
        .map((row) => row.subjectId)
        .sort(),
    ).toEqual([s.gestor.id, s.approver.id].sort());

    // De novo: os rebaixamentos já estão aplicados; a promoção continua sendo da tela.
    const again = cli();
    expect(await again.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    expect(again.out.at(-1)).toContain('0 acesso(s) retirado(s) de novo');
    expect(await roleOf(s.criador.id)).toBe(RoleName.Criador);
  });

  it('o último proprietário ativo nunca perde o papel no after-restore: quem o rebaixou não existe no banco restaurado; a saída diz que ele continua proprietário e o que fazer', async () => {
    await approvalScenario();
    const first = await createUser({ name: 'Primeira Dona', role: RoleName.Owner });
    await getPool().query('update users set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    const second = await createUser({ name: 'Segunda Dona', role: RoleName.Owner });
    await changeUserRole(
      await contextFor(second),
      first.ulid,
      { role: RoleName.Admin },
      at('09:00'),
    );
    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out).toContain(
      `${first.ulid}  Primeira Dona  papel mudado desde 2026-12-05 08:30 UTC: Proprietário → Administrador. Com o banco, voltaria a ser Proprietário: o posts:after-restore o rebaixa de novo se outro proprietário continuar ativo no banco restaurado (se não, ele mostra para você mudar pela tela depois de cadastrar outro).`,
    );
    await restore(dump);
    await resetRedis();
    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out).toContain(
      `${first.ulid}  Primeira Dona  continua Proprietário: depois de 2026-12-05 08:30 UTC passou a Administrador, mas seria o último proprietário ativo — mude o papel pela tela (em Configurações › "Usuários da agência" › "Mudar papel") depois de cadastrar outro proprietário.`,
    );
    const [kept] = await getDb().select().from(users).where(eq(users.id, first.id));
    expect(kept).toMatchObject({ role: RoleName.Owner, isActive: true });
  });

  it('papel de pessoa do cliente promovido depois do backup (Visualizador → Aprovador): o after-restore manda refazer na página do cliente ("Mudar papel" em "Pessoas com acesso"), não em "Usuários da agência", que só lista a equipe', async () => {
    const s = await approvalScenario();
    const owner = await createUser({ name: 'Olga Dona', role: RoleName.Owner });
    const cora = await createUser({
      name: 'Cora do Cliente',
      role: RoleName.ClientViewer,
      clients: [{ client: s.client, role: RoleName.ClientViewer }],
    });
    await getPool().query('update users set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    await changeUserRole(
      await contextFor(owner),
      cora.ulid,
      { role: RoleName.ClientAdmin },
      at('09:00'),
    );
    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    expect(before.out).toContain(
      `${cora.ulid}  Cora do Cliente  papel mudado desde 2026-12-05 08:30 UTC: Visualizador do cliente → Aprovador do cliente. Com o banco, volta a Visualizador do cliente (menos acesso): o posts:after-restore mostra para você refazer pela tela.`,
    );
    await restore(dump);
    await resetRedis();
    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    expect(after.out).toContain(
      `${cora.ulid}  Cora do Cliente  voltou a Visualizador do cliente com o banco (depois de 2026-12-05 08:30 UTC passou a Aprovador do cliente, um papel maior): se ainda deve ser Aprovador do cliente, mude o papel pela tela (na página do cliente, em "Pessoas com acesso" › "Mudar papel").`,
    );
    expect(after.out.join('\n')).not.toContain(
      `${cora.ulid}  Cora do Cliente  voltou a Visualizador do cliente com o banco (depois de 2026-12-05 08:30 UTC passou a Aprovador do cliente, um papel maior): se ainda deve ser Aprovador do cliente, mude o papel pela tela (em Configurações`,
    );
  });

  it('dois proprietários rebaixados depois do backup: o before-restore promete o rebaixamento só se outro proprietário continuar ativo, e o after-restore rebaixa o primeiro e mantém o que seria o último', async () => {
    await approvalScenario();
    const olga = await createUser({ name: 'Olga Dona', role: RoleName.Owner });
    const otto = await createUser({ name: 'Otto Dono', role: RoleName.Owner });
    await getPool().query('update users set updated_at = $1', [at('07:30')]);
    const dump = await backupNow();
    // Depois do backup, Paula vira dona e rebaixa os dois (no banco restaurado ela não existe).
    const paula = await createUser({ name: 'Paula Nova', role: RoleName.Owner });
    const paulaCtx = await contextFor(paula);
    await changeUserRole(paulaCtx, olga.ulid, { role: RoleName.Admin }, at('09:00'));
    await changeUserRole(paulaCtx, otto.ulid, { role: RoleName.Admin }, at('09:05'));
    const before = cli();
    expect(await before.run('posts:before-restore', `--desde=${BACKUP}`), before.err.join()).toBe(
      EXIT.ok,
    );
    for (const [person, name] of [
      [olga, 'Olga Dona'],
      [otto, 'Otto Dono'],
    ] as const) {
      expect(before.out).toContain(
        `${person.ulid}  ${name}  papel mudado desde 2026-12-05 08:30 UTC: Proprietário → Administrador. Com o banco, voltaria a ser Proprietário: o posts:after-restore o rebaixa de novo se outro proprietário continuar ativo no banco restaurado (se não, ele mostra para você mudar pela tela depois de cadastrar outro).`,
      );
    }
    await restore(dump);
    await resetRedis();
    const after = cli();
    expect(await after.run('posts:after-restore', `--desde=${BACKUP}`), after.err.join()).toBe(
      EXIT.ok,
    );
    const roles = await getDb()
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(inArray(users.id, [olga.id, otto.id]));
    expect(roles.map((row) => row.role).sort()).toEqual([RoleName.Admin, RoleName.Owner].sort());
    const kept = roles.find((row) => row.role === RoleName.Owner);
    const keptUser = kept?.id === olga.id ? olga : otto;
    expect(after.out).toContain(
      `${keptUser.ulid}  ${keptUser.name}  continua Proprietário: depois de 2026-12-05 08:30 UTC passou a Administrador, mas seria o último proprietário ativo — mude o papel pela tela (em Configurações › "Usuários da agência" › "Mudar papel") depois de cadastrar outro proprietário.`,
    );
  });

  it('com a lista pendente o motor não publica nada (despachante e rede de segurança suspensos, com o que rodar no log) e o posts:due não libera o worker; aplicada, ou descartada com --descartar, a publicação volta', async () => {
    const s = await approvalScenario();
    const due = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'scheduled',
      scheduledAt: at('09:00'),
    });
    const listing = cli();
    expect(await listing.run('posts:before-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);

    const log = captureLogger();
    const suspended = await dispatchDuePosts({
      now: NOW,
      logger: log.logger,
      enqueue: async () => {
        throw new Error('nada deveria ser enfileirado');
      },
    });
    expect(suspended).toMatchObject({ suspended: true, dispatched: 0 });
    expect(suspended.summary).toContain('Publicação suspensa.');
    expect(suspended.summary).toContain(`posts:after-restore --desde=${BACKUP}`);
    expect(log.text()).toContain('Publicação suspensa.');
    const net = await checkContainers({
      now: NOW,
      logger: captureLogger().logger,
      enqueue: async () => {
        throw new Error('nada deveria ser enfileirado');
      },
    });
    expect(net).toMatchObject({ suspended: true, requeued: 0, resumed: 0 });
    const blocked = cli();
    expect(await blocked.run('posts:due')).toBe(EXIT.failed);
    expect(blocked.err[0]).toContain('Enquanto ela não for aplicada, o worker não publica nada.');
    expect(blocked.err[0]).toContain('posts:before-restore --descartar');

    // Desistiu de restaurar: descarta, e o post sai.
    const usage = cli();
    expect(await usage.run('posts:before-restore', '--descartar', `--desde=${BACKUP}`)).toBe(
      EXIT.usage,
    );
    const discard = cli();
    expect(await discard.run('posts:before-restore', '--descartar')).toBe(EXIT.ok);
    expect(discard.out[0]).toMatch(
      /^Lista descartada: a de 2026-12-05 08:30 UTC, feita em 2026-12-05 10:00 UTC \(0 post\(s\), 0 cliente\(s\) e 0 acesso\(s\) retirado\(s\)\)\. O worker volta a publicar\./,
    );
    const nothing = cli();
    expect(await nothing.run('posts:before-restore', '--descartar')).toBe(EXIT.ok);
    expect(nothing.out).toEqual(['Nenhuma lista pendente: nada a descartar.']);
    const released = await dispatchDuePosts({
      now: NOW,
      logger: captureLogger().logger,
      enqueue: async () => undefined,
    });
    expect(released.suspended).toBeUndefined();
    expect(released.dispatched).toBe(1);
    expect(released.lines[0]).toContain(`#${due.id} despachado`);

    // Aplicada, a lista não suspende mais.
    const again = cli();
    expect(await again.run('posts:before-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    const applied = cli();
    expect(await applied.run('posts:after-restore', `--desde=${BACKUP}`)).toBe(EXIT.ok);
    const free = await dispatchDuePosts({
      now: NOW,
      logger: captureLogger().logger,
      enqueue: async () => undefined,
    });
    expect(free.suspended).toBeUndefined();
  });

  it('banco antigo perdido (vazio, sem as tabelas ou apagado): o before-restore diz que não há como guardar a lista e o que conferir sem ela; a importação de um banco vazio guarda a lista vazia; com o worker batendo há pouco, before-restore, after-restore e laravel-rollback recusam e dizem a partir de quando', async () => {
    const empty = cli();
    expect(await empty.run('posts:before-restore', `--desde=${BACKUP}`)).toBe(EXIT.failed);
    expect(empty.err[0]).toContain('O banco atual não tem nenhum cliente nem post');
    expect(empty.err[0]).toContain(CLI_TEXT.noList);
    expect(empty.err[0]).toContain('cli posts:due --sem-lista');
    const imported = cli();
    expect(await imported.run('posts:before-restore', '--desde=importacao')).toBe(EXIT.ok);
    expect(imported.out.at(-1)).toMatch(/^Lista guardada \(vazia\)/);

    await approvalScenario();
    for (const [minutesAgo, refused] of [
      [2, true],
      [19, true],
      [21, false],
    ] as const) {
      await getPool().query(
        `insert into system_heartbeats (name, last_run_at) values ('scheduler', $1)
         on conflict (name) do update set last_run_at = excluded.last_run_at`,
        [new Date(NOW.getTime() - minutesAgo * 60_000)],
      );
      for (const argv of [
        ['posts:before-restore', `--desde=${BACKUP}`],
        ['posts:after-restore', `--desde=${BACKUP}`],
        ['posts:laravel-rollback'],
      ]) {
        const run = cli();
        const code = await run.run(...argv);
        if (refused) {
          expect(code, `${argv.join(' ')} ${minutesAgo} min`).toBe(EXIT.failed);
          expect(run.err[0]).toContain(`${CLI_TEXT.workerRunning} (último batimento em`);
          expect(run.err[0]).toContain('docker compose stop worker');
        } else {
          expect(run.err.join(), `${argv.join(' ')} ${minutesAgo} min`).not.toContain(
            CLI_TEXT.workerRunning,
          );
        }
      }
    }
    const refusal = cli();
    await getPool().query(
      "update system_heartbeats set last_run_at = $1 where name = 'scheduler'",
      [new Date('2026-12-05T09:55:30Z')],
    );
    expect(await refusal.run('posts:before-restore', `--desde=${BACKUP}`)).toBe(EXIT.failed);
    expect(refusal.err[0]).toContain(
      'último batimento em 2026-12-05 09:55 UTC, há menos de 20 min): ligado, ele publicaria e mudaria posts enquanto a lista é feita. Desligue-o (docker compose stop worker) e rode de novo a partir de 2026-12-05 10:16 UTC',
    );

    // O banco atual apagado (volume perdido): o comando não abre o banco.
    await getPool().query("delete from system_heartbeats where name = 'scheduler'");
    const dump = await backupNow();
    await closeDb();
    const url = getEnv().DATABASE_URL;
    const name = new URL(url).pathname.slice(1);
    const admin = new pg.Client({ connectionString: withDatabase(url, 'postgres') });
    await admin.connect();
    try {
      await admin.query(`drop database "${name}" with (force)`);
      const gone = cli();
      expect(await gone.run('posts:before-restore', `--desde=${BACKUP}`)).toBe(EXIT.failed);
      expect(gone.err[0]).toContain('O banco atual não existe ou não tem as tabelas do webapp');
      expect(gone.err[0]).toContain(CLI_TEXT.noList);
      await closeDb();
      await admin.query(`create database "${name}"`);
    } finally {
      await admin.end();
    }
    await restore(dump);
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
