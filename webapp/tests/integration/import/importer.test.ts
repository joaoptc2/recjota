import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findUsableInvitation } from '@/server/auth/tokens';
import { getDb, getPool } from '@/server/db/client';
import {
  activityLog,
  approvals,
  clients,
  cloudConnections,
  financeEntries,
  galleries,
  invitations,
  mediaAssets,
  mediaFolders,
  metricsAccountDaily,
  metricsPost,
  notifications,
  posts,
  quotes,
  settings,
  socialAccounts,
  systemHeartbeats,
  users,
} from '@/server/db/schema';
import { getRedis } from '@/server/jobs/queues';
import { decryptSecret } from '@/server/lib/crypto';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { NotFoundError } from '@/server/lib/errors';
import { openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import {
  type ImportOptions,
  NEXT_STEP_AFTER_IMPORT,
  runImport,
  START_OVER,
  WORKER_AFTER_FILES,
} from '@/server/modules/import/importer';
import type { LaravelSource } from '@/server/modules/import/mysql-source';
import { openLaravelSource } from '@/server/modules/import/mysql-source';
import {
  APPROVAL_OTHER_VERSION_WARNING,
  formatImportReport,
  LARAVEL_QUEUED_JOBS,
} from '@/server/modules/import/report';
import { generateMediaDerivatives } from '@/server/modules/media/jobs';
import { agencySettingsCacheKey, getAgencyBranding } from '@/server/modules/settings/agency';
import { createFirstOwner } from '@/server/modules/users/actions/create-first-owner';
import { login } from '@/server/modules/users/actions/login';
import { RoleName } from '@/shared/enums';
import { FINANCE_DEFAULT_CATEGORIES } from '@/shared/rules/finance';
import { TEST_META } from '../../helpers/auth';
import { createLead, createQuote } from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import { createGallery, createUser } from '../../helpers/factories';
import { createFinanceEntry } from '../../helpers/finance';
import {
  createLaravelFixtureDb,
  type LaravelFixtureDb,
  laravelCrypto,
  laravelManifest as manifest,
  requireLaravelMysql,
  skipLaravelImportTests,
} from '../../helpers/laravel-mysql';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Importador do Laravel (ARQUITETURA §31) contra um MariaDB de verdade com o DDL do Laravel
 * (`tests/fixtures/laravel/schema.sql`) e linhas gravadas pelos models do Laravel (`data.sql`), e
 * o Postgres de teste deste arquivo. Os arquivos vêm de uma pasta `storage/app` montada aqui.
 */

const skip = await skipLaravelImportTests();
const NOW = new Date('2026-11-15T12:00:00Z');
const fx = (tag: string, n: number) => `01K${'0'.repeat(18)}${tag}${String(n).padStart(3, '0')}`;

const CONTENT: Record<string, string> = {
  [manifest.files.foto?.original ?? '']: 'jpeg do pão de queijo',
  [manifest.files.foto?.thumb ?? '']: 'webp miniatura',
  [manifest.files.foto?.preview ?? '']: 'webp preview',
  [manifest.files.video?.original ?? '']: 'mp4 dos bastidores',
  [manifest.files.relatorio?.pdf ?? '']: '%PDF-1.4 relatório de outubro',
  [manifest.files.logo?.logo ?? '']: 'webp da logo',
};

describe.skipIf(skip)('importador do Laravel', () => {
  const storage = setupTemporaryStorage('rj-import-');
  let laravel: LaravelFixtureDb;
  let filesDir: string;

  beforeAll(async () => {
    await requireLaravelMysql();
  });

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    for (const entry of readdirSync(storage.root())) {
      rmSync(path.join(storage.root(), entry), { recursive: true, force: true });
    }
    laravel = await createLaravelFixtureDb();
    filesDir = mkdtempSync(path.join(tmpdir(), 'rj-laravel-app-'));
    for (const [relative, content] of Object.entries(CONTENT)) {
      const absolute = path.join(filesDir, 'private', relative);
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, content);
    }
  });

  afterEach(async () => {
    await laravel.drop();
    rmSync(filesDir, { recursive: true, force: true });
  });

  function options(overrides: Partial<ImportOptions> = {}): ImportOptions {
    return {
      mode: 'import',
      databaseUrl: getEnv().DATABASE_URL,
      laravel: { url: laravel.url, appKey: manifest.app_key, timeZone: '+00:00' },
      filesDir,
      now: () => NOW,
      batchSize: 4, // lotes pequenos: exercita a leitura por chave e as referências entre lotes
      ...overrides,
    };
  }

  async function count(table: string): Promise<number> {
    const { rows } = await getPool().query<{ n: string }>(
      `select count(*)::text as n from "${table}"`,
    );
    return Number(rows[0]?.n ?? 0);
  }

  async function nothingImported(): Promise<void> {
    for (const table of [
      'users',
      'clients',
      'posts',
      'media_assets',
      'activity_log',
      'notifications',
    ]) {
      expect(await count(table), table).toBe(0);
    }
  }

  function stored(relative: string): string | null {
    try {
      return readFileSync(path.join(storage.root(), relative), 'utf8');
    } catch {
      return null;
    }
  }

  it('importa tudo: ids e ULIDs, papéis, tokens recifrados, pessoa removida pela LGPD e pedido repetido de fora, publish_unconfirmed, lock_version 0, sequências e arquivos', async () => {
    const report = await runImport(options());
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('ok');
    const db = getDb();

    // Pessoas: a removida pela exclusão LGPD do Laravel (soft delete, sem vínculo) não entra; a
    // da agência em soft delete entra com deleted_at; o papel é o primeiro do spatie.
    const people = await db.select().from(users).orderBy(asc(users.id));
    expect(people.map((row) => row.id)).toEqual([1, 2, 3, 4, 5, 6, 8, 9]);
    expect(people.find((row) => row.id === 1)).toMatchObject({
      ulid: fx('AA', 1),
      email: 'ana@agencia.test',
      role: 'owner',
      lastLoginAt: new Date('2026-11-09T18:30:00Z'),
      notificationPreferences: { email: true, resumo: 'diário' },
    });
    expect(people.find((row) => row.id === 2)?.role).toBe('admin');
    expect(people.find((row) => row.id === 9)?.role).toBeNull();
    expect(people.find((row) => row.id === 8)?.deletedAt).not.toBeNull();
    const criador = people.find((row) => row.id === 4);
    expect(criador).toMatchObject({
      twoFactorSecret: null,
      twoFactorRecoveryCodes: null,
      twoFactorConfirmedAt: null,
      rememberToken: null,
      isActive: false,
    });
    expect(people.every((row) => row.password.startsWith('$2y$12$'))).toBe(true);

    // Clientes, inclusive o arquivado (deleted_at) e o emoji no nome.
    const clientRows = await db.select().from(clients).orderBy(asc(clients.id));
    expect(clientRows.map((row) => [row.id, row.ulid, row.deletedAt !== null])).toEqual([
      [1, fx('CA', 1), false],
      [2, fx('CA', 2), true],
      [3, fx('CA', 3), false],
    ]);
    expect(clientRows[0]?.name).toBe('Padaria Pão & Café ☕');
    expect(clientRows[0]?.contractStart).toBe('2026-01-15');

    // Tokens: decifrados com a APP_KEY do Laravel e cifrados de novo com a do webapp.
    const accounts = await db.select().from(socialAccounts).orderBy(asc(socialAccounts.id));
    expect(accounts.map((row) => decryptSecret(row.accessToken ?? ''))).toEqual([
      manifest.tokens.social_a,
      manifest.tokens.social_c,
    ]);
    const clouds = await db.select().from(cloudConnections).orderBy(asc(cloudConnections.id));
    expect(decryptSecret(clouds[0]?.accessToken ?? '')).toBe(manifest.tokens.cloud_access);
    expect(decryptSecret(clouds[0]?.refreshToken ?? '')).toBe(manifest.tokens.cloud_refresh);
    expect(clouds[1]?.clientId).toBeNull();

    // Aprovação: dos dois pendentes da mesma versão fica o mais recente; o decidido fica.
    const approvalRows = await db
      .select({ id: approvals.id, status: approvals.status })
      .from(approvals)
      .orderBy(asc(approvals.id));
    expect(approvalRows).toEqual([
      { id: 1, status: 'changes_requested' },
      { id: 3, status: 'pending' },
    ]);

    // Posts: a marca (casos a e b), lock_version 0 em todos e o grupo de irmãos "para a frente".
    const postRows = await db.select().from(posts).orderBy(asc(posts.id));
    const marked = postRows
      .filter((row) => row.publishMeta?.publish_unconfirmed === true)
      .map((row) => row.id);
    expect(marked).toEqual([
      manifest.ids.posts.falha_rede,
      manifest.ids.posts.falha_sem_log,
      manifest.ids.posts.publicando_pronto,
      manifest.ids.posts.falha_codigo2,
    ]);
    expect(
      postRows.find((row) => row.id === manifest.ids.posts.publicando_processando)?.publishMeta,
    ).toEqual({
      children: ['1', '2'],
    });
    expect(postRows.every((row) => row.lockVersion === 0)).toBe(true);
    expect(postRows.find((row) => row.id === manifest.ids.posts.irmao_a)?.siblingGroupId).toBe(
      manifest.ids.posts.irmao_b,
    );
    expect(postRows.find((row) => row.id === manifest.ids.posts.lixeira)?.deletedAt).not.toBeNull();

    // Pasta filha criada antes da mãe.
    const folders = await db.select().from(mediaFolders).orderBy(asc(mediaFolders.id));
    expect(folders.map((row) => [row.id, row.parentId])).toEqual([
      [manifest.ids.pasta_filha, manifest.ids.pasta_raiz],
      [manifest.ids.pasta_raiz, null],
    ]);

    // Métricas: raw sem o token da URL de paginação; o dia sem alcance continua indisponível.
    const daily = await db.select().from(metricsAccountDaily).orderBy(asc(metricsAccountDaily.id));
    expect(daily.map((row) => [row.date, row.reach])).toEqual([
      ['2026-11-07', 300],
      ['2026-11-08', null],
      ['2026-11-09', 302],
    ]);
    expect(JSON.stringify(daily.map((row) => row.raw))).not.toContain(manifest.tokens.social_a);
    const [postMetric] = await db.select().from(metricsPost);
    expect(postMetric).toMatchObject({ engagementRate: 7.3333, impressions: null, reach: 1200 });
    expect(postMetric?.collectedAt).toEqual(new Date('2026-11-09T00:00:00Z'));

    // Notificações, auditoria, convites e ajustes.
    const notes = await db.select().from(notifications).orderBy(asc(notifications.id));
    expect(notes.map((row) => [row.type, row.notifiableType, row.notifiableId])).toEqual([
      ['PostAwaitingApproval', 'user', 5],
      ['SystemAlert', 'user', 1],
    ]);
    expect(notes[0]?.data).toMatchObject({ prazo: '2026-11-03T10:00:00+00:00' });
    const consent = await db.select().from(activityLog).where(eq(activityLog.event, 'consent'));
    expect(consent[0]?.properties).toEqual({
      provedor: 'google_drive',
      conta: 'midia@padaria.test',
      token_mascarado: 'ya29…gggg',
    });
    expect(consent[0]?.subjectType).toBe('cloud_connection');
    const erase = await db.select().from(activityLog).where(eq(activityLog.event, 'erase'));
    expect(erase[0]?.properties).toEqual({
      client_id: 99,
      nome: 'Cliente Excluído',
      pessoas_removidas: 1,
    });
    const aboutRemoved = await db
      .select({ id: activityLog.id })
      .from(activityLog)
      .where(
        sql`${activityLog.subjectType} = 'user' and ${activityLog.subjectId} = ${manifest.ids.apagada}`,
      );
    expect(aboutRemoved).toEqual([]);
    const invites = await db.select().from(invitations).orderBy(asc(invitations.id));
    expect(invites.map((row) => [row.invitedBy, row.acceptedUserId])).toEqual([
      [3, null],
      [null, 5], // convidada pela pessoa removida: a referência fica vazia
      [1, null],
    ]);
    const agencyName = await db.select().from(settings).where(eq(settings.key, 'agency.name'));
    expect(agencyName[0]?.value).toBe('Agência Fixture');

    // Sequências: o próximo id é o do AUTO_INCREMENT do Laravel (a pessoa 7, removida, nunca volta).
    const next = await createUser();
    expect(next.id).toBe(10);
    const { rows: seq } = await getPool().query<{ clients: string; posts: string }>(
      "select pg_sequence_last_value(pg_get_serial_sequence('clients','id'))::text as clients, pg_sequence_last_value(pg_get_serial_sequence('posts','id'))::text as posts",
    );
    expect(seq[0]).toEqual({ clients: '3', posts: '12' });

    // Arquivos: no mesmo caminho relativo; o que falta no Laravel só vai para o relatório.
    for (const [relative, content] of Object.entries(CONTENT)) {
      expect(stored(relative), relative).toBe(content);
    }
    // A mídia #4, excluída no Laravel (que apaga os arquivos junto), não é procurada: só contada.
    expect(report.files).toMatchObject({
      copied: 6,
      missing: 2,
      refused: 0,
      failed: 0,
      deletedMedia: 1,
    });
    expect(text).not.toContain('media_assets #4');
    expect(text).toContain(
      'Mídias excluídas no Laravel: 1 (os arquivos não são procurados nem copiados: o Laravel os apaga ao excluir a mídia).',
    );
    // Derivados: a foto tem miniatura e preview (ready); o vídeo e a mídia sem arquivo ficam
    // pending para o worker gerar.
    const media = await db
      .select({
        id: mediaAssets.id,
        status: mediaAssets.processingStatus,
        thumb: mediaAssets.localThumbPath,
      })
      .from(mediaAssets)
      .orderBy(asc(mediaAssets.id));
    expect(media).toEqual([
      { id: 1, status: 'ready', thumb: manifest.files.foto?.thumb },
      { id: 2, status: 'pending', thumb: null },
      { id: 3, status: 'pending', thumb: null },
      { id: 4, status: 'ready', thumb: null },
      { id: 5, status: 'ready', thumb: null },
    ]);

    expect(text).toContain(
      'users: 9 lida(s), 8 importada(s), puladas: 1 pessoa(s) do portal removida(s) por exclusão LGPD no Laravel',
    );
    expect(text).toContain('approvals: 3 lida(s), 2 importada(s)');
    expect(text).toContain('system_heartbeats (1 linha(s))');
    expect(text).toContain('Resultado: importação concluída.');
    // O próximo passo segue a ordem do DEPLOY.md (datas, DNS, trava, e o worker junto com o
    // Caddy e o backup), com os comandos completos do shell da VPS — nunca "ligue o worker".
    expect(report.notes.at(-1)).toBe(NEXT_STEP_AFTER_IMPORT);
    expect(text).toContain(
      'docker compose up -d caddy worker backup e docker compose exec worker node /app/worker/dist/cli.js media:derivatives',
    );
    expect(text).toContain('Não ligue o worker antes da trava do 6.11');
    expect(text).not.toMatch(/docker compose up -d worker\b/);
  });

  it('o usuário importado entra com a senha do Laravel e o hash vira argon2id; a senha errada continua recusada', async () => {
    expect((await runImport(options({ filesDir: null }))).outcome).toBe('ok');
    const [email, password] = Object.entries(manifest.passwords)[0] as [string, string];
    await expect(login({ email, password: `${password}x` }, TEST_META)).rejects.toThrow();
    const result = await login({ email, password }, TEST_META);
    expect(result.user.email).toBe(email);
    const [row] = await getDb().select().from(users).where(eq(users.email, email));
    expect(row?.password.startsWith('$argon2id$')).toBe(true);
    await resetRedis();
    expect((await login({ email, password }, TEST_META)).user.id).toBe(row?.id);
  });

  it('o link mágico e o convite pendentes do Laravel continuam abrindo (o mesmo SHA-256 do token)', async () => {
    expect((await runImport(options({ filesDir: null }))).outcome).toBe('ok');
    const view = await openMagicLinkPost(manifest.approval_link_token, {
      ip: '203.0.113.9',
      now: NOW,
    });
    expect(view.kind).toBe('post');
    const invitation = await findUsableInvitation(manifest.invitation_token, { now: NOW });
    expect(invitation?.ulid).toBe(fx('NV', 1));
  });

  it('--simular lê e confere tudo (inclusive os arquivos) e não grava nada', async () => {
    const report = await runImport(options({ mode: 'simulate' }));
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('ok');
    await nothingImported();
    expect(readdirSync(storage.root())).toEqual([]);
    expect(report.files).toMatchObject({ found: 6, missing: 2, copied: 0, deletedMedia: 1 });
    expect(text).toContain('importaria(m)');
    expect(text).toContain('Nada foi gravado');
  });

  it('Postgres com dados (proprietário criado pelo primeiro acesso): recusa, diz como recomeçar e não grava nada', async () => {
    const owner = await createUser({ role: 'owner' });
    const report = await runImport(options());
    expect(report.outcome).toBe('failed');
    expect(report.failure).toContain('O banco do webapp já tem dados (users)');
    expect(report.failure).toContain(START_OVER);
    // Recomeçar zera também o Redis e guarda, antes de apagar, a lista do que o sistema novo
    // publicou ou mudou, para aplicá-la depois da reimportação (ARQUITETURA §32).
    expect(START_OVER).toContain('docker compose exec redis redis-cli FLUSHALL');
    expect(START_OVER).toContain('posts:before-restore --desde=importacao');
    expect(START_OVER).toContain('posts:after-restore --desde=importacao');
    expect(START_OVER.indexOf('posts:before-restore')).toBeLessThan(START_OVER.indexOf('dropdb'));
    expect((await getDb().select({ id: users.id }).from(users)).map((row) => row.id)).toEqual([
      owner.id,
    ]);
    expect(await count('clients')).toBe(0);
    expect(readdirSync(storage.root())).toEqual([]);
  });

  it('importar num banco com galeria recusa: a galeria só existe com o cliente dela, que o assertEmpty já olha (ESPEC-FASES-2-4 A.16)', async () => {
    const gallery = await createGallery({ state: 'published' });
    const report = await runImport(options());
    expect(report.outcome).toBe('failed');
    expect(report.failure).toContain('O banco do webapp já tem dados (clients');
    expect(report.failure).toContain(START_OVER);
    expect(await count('galleries')).toBe(1);
    expect(await count('clients')).toBe(1);
    const [kept] = await getDb()
      .select({ id: galleries.id })
      .from(galleries)
      .where(eq(galleries.id, gallery.id));
    expect(kept?.id).toBe(gallery.id);
    expect(readdirSync(storage.root())).toEqual([]);
  });

  it('importar num banco com orçamento recusa: o de cliente pelo cliente, o de contato pela pessoa que o criou; nada sai (ESPEC-FASES-2-4 A.16, G.9)', async () => {
    const author = await createUser({ role: RoleName.Owner });
    const lead = await createLead({ createdBy: author.id, ownerUserId: author.id });
    const ofLead = await createQuote({
      leadId: lead.id,
      createdBy: author.id,
      ownerUserId: author.id,
    });
    const onlyLead = await runImport(options());
    expect(onlyLead.outcome).toBe('failed');
    expect(onlyLead.failure).toContain('O banco do webapp já tem dados (users');
    expect(onlyLead.failure).not.toContain('clients');
    expect(onlyLead.failure).toContain(START_OVER);

    const ofClient = await createQuote({ createdBy: author.id });
    const both = await runImport(options());
    expect(both.outcome).toBe('failed');
    expect(both.failure).toContain('clients');
    expect(
      (await getDb().select({ id: quotes.id }).from(quotes).orderBy(asc(quotes.id))).map(
        (row) => row.id,
      ),
    ).toEqual([ofLead.id, ofClient.id]);
    expect(await count('commercial_leads')).toBe(1);
    expect(await count('clients')).toBe(1);
    expect(await count('users')).toBe(1);
    expect(readdirSync(storage.root())).toEqual([]);
  });

  it('importar num banco com lançamento recusa: o a receber pelo cliente, o a pagar pela pessoa que o criou; nada sai (ESPEC-FASES-2-4 A.16, H)', async () => {
    const author = await createUser({ role: RoleName.Owner });
    const payable = await createFinanceEntry({ direction: 'payable', createdBy: author.id });
    const onlyPayable = await runImport(options());
    expect(onlyPayable.outcome).toBe('failed');
    expect(onlyPayable.failure).toContain('O banco do webapp já tem dados (users');
    expect(onlyPayable.failure).not.toContain('clients');
    expect(onlyPayable.failure).toContain(START_OVER);

    const receivable = await createFinanceEntry({ createdBy: author.id });
    const both = await runImport(options());
    expect(both.outcome).toBe('failed');
    expect(both.failure).toContain('clients');
    expect(
      (
        await getDb()
          .select({ id: financeEntries.id })
          .from(financeEntries)
          .orderBy(asc(financeEntries.id))
      ).map((row) => row.id),
    ).toEqual([payable.id, receivable.id]);
    expect(await count('finance_categories')).toBe(FINANCE_DEFAULT_CATEGORIES.length);
    expect(await count('clients')).toBe(1);
    expect(await count('users')).toBe(1);
    expect(readdirSync(storage.root())).toEqual([]);
  });

  it('chave errada: recusa logo na pré-checagem, com a mensagem do MAC, e não grava nada', async () => {
    const report = await runImport(
      options({ laravel: { url: laravel.url, appKey: manifest.previous_key } }),
    );
    expect(report.outcome).toBe('failed');
    expect(report.failure).toContain('não decifra os tokens do Laravel (o MAC não confere)');
    await nothingImported();
  });

  it('um valor cifrado adulterado no meio dos dados (MAC errado): erro no relatório, a importação inteira é desfeita', async () => {
    const [, second] = (
      await (
        await openLaravelSource(laravel.url, '+00:00')
      ).query<{ access_token: string }>('SELECT access_token FROM social_accounts ORDER BY id')
    ).map((row) => row.access_token);
    const decoded = JSON.parse(Buffer.from(second ?? '', 'base64').toString('utf8')) as {
      mac: string;
    };
    decoded.mac = `${decoded.mac.slice(0, -2)}00`;
    await laravel.exec('UPDATE social_accounts SET access_token = ? WHERE id = 2', [
      Buffer.from(JSON.stringify(decoded)).toString('base64'),
    ]);
    const report = await runImport(options());
    const text = formatImportReport(report);
    expect(report.outcome).toBe('failed');
    expect(text).toContain('social_accounts: access_token: o MAC do valor cifrado não confere');
    expect(report.failure).toContain('foi desfeita');
    await nothingImported();
    expect(readdirSync(storage.root())).toEqual([]);
  });

  it('importação interrompida no meio (a leitura do MySQL cai em publish_logs): nada fica no Postgres', async () => {
    const openSource = async (url: string, tz: string): Promise<LaravelSource> => {
      const real = await openLaravelSource(url, tz);
      return {
        ...real,
        async query(sqlText, params) {
          if (/FROM `publish_logs` WHERE/.test(sqlText)) {
            throw new Error('conexão perdida no meio da leitura');
          }
          return real.query(sqlText, params);
        },
      };
    };
    const report = await runImport(options({ openSource }));
    expect(report.outcome).toBe('failed');
    expect(report.failure).toContain('Nada foi gravado');
    expect(report.failure).not.toContain('conexão perdida');
    await nothingImported();
  });

  it('só arquivos (--so-arquivos) retoma a cópia: o igual é pulado, o que faltava é copiado e o diferente no destino é mantido', async () => {
    const video = manifest.files.video?.original ?? '';
    rmSync(path.join(filesDir, 'private', video));
    const first = await runImport(options());
    expect(first.outcome).toBe('ok');
    expect(first.files).toMatchObject({ copied: 5, missing: 3 });
    expect(stored(video)).toBeNull();

    writeFileSync(path.join(filesDir, 'private', video), CONTENT[video] ?? '');
    const logo = manifest.files.logo?.logo ?? '';
    writeFileSync(path.join(storage.root(), logo), 'logo trocada no webapp depois da importação');

    const resume = await runImport({
      mode: 'files-only',
      databaseUrl: getEnv().DATABASE_URL,
      filesDir,
      now: () => NOW,
    });
    expect(resume.outcome, formatImportReport(resume)).toBe('ok');
    expect(resume.files).toMatchObject({
      copied: 1,
      alreadyPresent: 4,
      conflict: 1,
      missing: 2,
      deletedMedia: 1,
    });
    expect(stored(video)).toBe(CONTENT[video]);
    expect(stored(logo)).toBe('logo trocada no webapp depois da importação');
    expect(
      readdirSync(path.join(storage.root(), 'clients', '1', 'midia')).some((name) =>
        name.endsWith('.part'),
      ),
    ).toBe(false);
  });

  it('caminho malicioso no banco (../, absoluto, de outro cliente) e link simbólico para fora: recusados, nada escrito fora do STORAGE_PATH', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'rj-fora-'));
    writeFileSync(path.join(outside, 'segredo.txt'), 'conteúdo de fora da pasta do Laravel');
    try {
      await laravel.exec(
        "UPDATE media_assets SET local_path = 'clients/1/../../../etc/passwd' WHERE id = 3",
      );
      await laravel.exec("UPDATE media_assets SET local_path = '/etc/passwd' WHERE id = 4");
      await laravel.exec(
        "UPDATE reports SET path = 'clients/2/relatorios/2026-09-x.pdf' WHERE id = 2",
      );
      // O vídeo vira link simbólico para fora; a pasta dos derivados também.
      const video = path.join(filesDir, 'private', manifest.files.video?.original ?? '');
      rmSync(video);
      symlinkSync(path.join(outside, 'segredo.txt'), video);
      const derivados = path.join(filesDir, 'private', 'clients', '1', 'derivados');
      rmSync(derivados, { recursive: true });
      mkdirSync(path.join(outside, 'derivados'));
      writeFileSync(
        path.join(outside, 'derivados', path.basename(manifest.files.foto?.thumb ?? '')),
        'fora',
      );
      symlinkSync(path.join(outside, 'derivados'), derivados);

      const report = await runImport(options());
      const text = formatImportReport(report);
      expect(report.outcome, text).toBe('ok');
      expect(text).toContain(
        'local_path: caminho de arquivo recusado (caminho com "..", "." ou segmento vazio)',
      );
      expect(text).toContain('local_path: caminho de arquivo recusado (caminho absoluto)');
      expect(text).toContain(
        'reports: 2 lida(s), 1 importada(s), puladas: 1 relatório(s) com caminho de arquivo recusado',
      );
      expect(report.files.refused).toBe(3); // o vídeo e os dois derivados
      const media = await getDb()
        .select({ id: mediaAssets.id, path: mediaAssets.localPath })
        .from(mediaAssets)
        .orderBy(asc(mediaAssets.id));
      expect(media.find((row) => row.id === 3)?.path).toBeNull();
      expect(media.find((row) => row.id === 4)?.path).toBeNull();
      expect(stored(manifest.files.video?.original ?? '')).toBeNull();
      expect(stored(manifest.files.foto?.thumb ?? '')).toBeNull();
      const everything = JSON.stringify(readdirSync(storage.root(), { recursive: true }));
      expect(everything).not.toContain('passwd');
      expect(everything).not.toContain('segredo');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('NUL em texto e JSON e data zerada: corrigidos com aviso; o resto (emoji) fica igual', async () => {
    await laravel.exec(
      "SET SESSION sql_mode = ''; UPDATE posts SET caption = CONCAT('a', CHAR(0), 'b 🎉'), published_at = '0000-00-00 00:00:00' WHERE id = 1; UPDATE media_assets SET tags = '[\"x\\\\u0000y\"]' WHERE id = 1",
    );
    const report = await runImport(options({ filesDir: null }));
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('ok');
    expect(text).toContain(
      'posts: caption: caractere NUL removido (o Postgres não aceita) — 1 linha(s) (#1)',
    );
    expect(text).toContain(
      'posts: published_at: data zerada ou inválida, gravada como vazia (nulo) — 1 linha(s) (#1)',
    );
    expect(text).toContain('media_assets: tags: caractere NUL removido do JSON');
    const [post] = await getDb().select().from(posts).where(eq(posts.id, 1));
    expect(post?.caption).toBe('ab 🎉');
    expect(post?.publishedAt).toBeNull();
    const [asset] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, 1));
    expect(asset?.tags).toEqual(['xy']);
  });

  it('enum desconhecido: recusa com o relatório (tabela, coluna, id e os valores aceitos) e nada gravado', async () => {
    await laravel.exec("UPDATE posts SET status = 'arquivado' WHERE id = 2");
    const report = await runImport(options());
    const text = formatImportReport(report);
    expect(report.outcome).toBe('failed');
    expect(text).toContain('posts: status: valor desconhecido (o webapp aceita draft');
    expect(text).toContain('(#2)');
    await nothingImported();
  });

  it('referência quebrada no Laravel: a coluna anulável fica vazia com aviso; a obrigatória recusa sem gravar', async () => {
    await laravel.exec(
      'SET FOREIGN_KEY_CHECKS = 0; UPDATE tasks SET assignee_id = 999 WHERE id = 1',
    );
    const ok = await runImport(options({ filesDir: null }));
    expect(ok.outcome).toBe('ok');
    expect(formatImportReport(ok)).toContain(
      'tasks: assignee_id: aponta para um registro de users que não existe no Laravel; gravado vazio',
    );

    await resetDb();
    await laravel.exec(
      'SET FOREIGN_KEY_CHECKS = 0; UPDATE post_media SET media_asset_id = 999 WHERE id = 1',
    );
    const refused = await runImport(options({ filesDir: null }));
    expect(refused.outcome).toBe('failed');
    expect(formatImportReport(refused)).toContain(
      'post_media: media_asset_id: aponta para um registro de media_assets que não existe no Laravel',
    );
    await nothingImported();
  });

  it('relatório e saída sem segredo: nem a chave, nem a senha da URL do MySQL, nem tokens, cifras ou hashes (também na falha)', async () => {
    const user = `rjimp${process.pid}`;
    const password = 'SenhaDoMysqlQueNaoPodeVazar';
    await laravel.exec(`CREATE USER IF NOT EXISTS '${user}'@'%' IDENTIFIED BY '${password}'`);
    await laravel.exec(`GRANT SELECT ON \`${laravel.name}\`.* TO '${user}'@'%'`);
    const url = new URL(laravel.url);
    url.username = user;
    url.password = password;
    const lines: string[] = [];
    try {
      const report = await runImport(
        options({
          laravel: { url: url.toString(), appKey: manifest.app_key },
          progress: (line) => lines.push(line),
        }),
      );
      expect(report.outcome).toBe('ok');
      lines.push(formatImportReport(report));
      await resetDb();
      const wrongPassword = new URL(url);
      wrongPassword.password = `${password}-errada`;
      const denied = await runImport(
        options({ laravel: { url: wrongPassword.toString(), appKey: manifest.app_key } }),
      );
      expect(denied.outcome).toBe('failed');
      expect(denied.failure).toContain('Não foi possível conectar ao MySQL do Laravel');
      lines.push(formatImportReport(denied));
      const wrongKey = await runImport(
        options({ laravel: { url: url.toString(), appKey: manifest.previous_key } }),
      );
      lines.push(formatImportReport(wrongKey));
    } finally {
      await laravel.exec(`DROP USER IF EXISTS '${user}'@'%'`);
    }
    const output = lines.join('\n');
    const source = await openLaravelSource(laravel.url, '+00:00');
    const secrets = [
      password,
      user,
      manifest.app_key.slice(7),
      manifest.previous_key.slice(7),
      manifest.approval_link_token,
      manifest.invitation_token,
      ...Object.values(manifest.tokens),
      ...Object.values(manifest.passwords),
      ...(await source.query<{ v: string }>('SELECT password AS v FROM users')).map((row) => row.v),
      ...(await source.query<{ v: string }>('SELECT token AS v FROM approval_links')).map(
        (row) => row.v,
      ),
      ...(await source.query<{ v: string }>('SELECT access_token AS v FROM social_accounts')).map(
        (row) => row.v.slice(0, 40),
      ),
    ];
    await source.close();
    for (const secret of secrets) {
      expect(output, secret.slice(0, 12)).not.toContain(secret);
    }
    expect(output).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/); // nenhum e-mail
  });

  it('duas importações ao mesmo tempo: uma importa, a outra recusa sem misturar nada', async () => {
    const results = await Promise.all([runImport(options()), runImport(options())]);
    const outcomes = results.map((report) => report.outcome).sort();
    expect(outcomes).toEqual(['failed', 'ok']);
    const refusal = results.find((report) => report.outcome === 'failed')?.failure ?? '';
    // Conforme a ordem: esperou a trava (outra importação em andamento) ou chegou depois do
    // commit (o banco já tem dados). Nos dois casos nada da segunda foi gravado.
    expect(refusal).toMatch(/Outra importação está em andamento|já tem dados/);
    expect(await count('users')).toBe(8);
    expect(await count('posts')).toBe(12);
  });

  it('worker ligado (batimento há menos de 20 min): recusa; batimento velho não impede', async () => {
    await getDb()
      .insert(systemHeartbeats)
      .values({
        name: 'scheduler',
        lastRunAt: new Date(NOW.getTime() - 5 * 60_000),
        lastStatus: 'ok',
      });
    const refused = await runImport(options());
    expect(refused.outcome).toBe('failed');
    expect(refused.failure).toContain('O worker do webapp está ligado');
    // Recém-desligado, ele não repete só "desligue-o": diz a partir de quando (UTC) a importação
    // é aceita — o último batimento mais 20 min.
    expect(refused.failure).toContain('último batimento em 2026-11-15 11:55 UTC');
    expect(refused.failure).toContain('rode de novo a partir de 2026-11-15 12:15 UTC');
    await nothingImported();
    await getDb()
      .update(systemHeartbeats)
      .set({ lastRunAt: new Date(NOW.getTime() - 3 * 60 * 60_000) });
    expect((await runImport(options({ filesDir: null }))).outcome).toBe('ok');
  });

  it('o horário de aceite arredonda para o minuto seguinte e só os dados (sem --arquivos) dizem para não ligar o worker antes dos arquivos', async () => {
    await getDb()
      .insert(systemHeartbeats)
      .values({
        name: 'scheduler',
        lastRunAt: new Date(NOW.getTime() - 3 * 60_000 - 30_000), // 11:56:30
        lastStatus: 'ok',
      });
    const refused = await runImport(options({ filesDir: null }));
    expect(refused.failure).toContain('último batimento em 2026-11-15 11:56 UTC');
    expect(refused.failure).toContain('rode de novo a partir de 2026-11-15 12:17 UTC');
    // 20 min depois do último batimento (12:16:30), a importação é aceita.
    const accepted = await runImport(
      options({ filesDir: null, now: () => new Date('2026-11-15T12:16:31Z') }),
    );
    const text = formatImportReport(accepted);
    expect(accepted.outcome, text).toBe('ok');
    expect(text).toContain('Nenhum arquivo copiado (--arquivos não informado)');
    expect(text).toContain(WORKER_AFTER_FILES);
  });

  it('--so-arquivos com o worker ligado: recusa; a mídia que o worker marcou falha porque o original não tinha chegado volta a pending quando o original é copiado', async () => {
    const video = manifest.files.video?.original ?? '';
    rmSync(path.join(filesDir, 'private', video));
    expect((await runImport(options())).outcome).toBe('ok');
    // O worker ligado antes dos arquivos: procurou o original do vídeo, não achou e marcou falha.
    await getDb()
      .update(mediaAssets)
      .set({ processingStatus: 'failed' })
      .where(eq(mediaAssets.localPath, video));
    await getDb()
      .insert(systemHeartbeats)
      .values({
        name: 'scheduler',
        lastRunAt: new Date(NOW.getTime() - 2 * 60_000),
        lastStatus: 'ok',
      });
    writeFileSync(path.join(filesDir, 'private', video), CONTENT[video] ?? '');
    const filesOnly = () =>
      runImport({
        mode: 'files-only',
        databaseUrl: getEnv().DATABASE_URL,
        filesDir,
        now: () => NOW,
      });

    const refused = await filesOnly();
    expect(refused.outcome).toBe('failed');
    expect(refused.failure).toContain('O worker do webapp está ligado');
    expect(refused.failure).toContain('rode de novo a partir de 2026-11-15 12:18 UTC');
    expect(stored(video)).toBeNull();

    await getDb()
      .update(systemHeartbeats)
      .set({ lastRunAt: new Date(NOW.getTime() - 25 * 60_000) });
    const resume = await filesOnly();
    const text = formatImportReport(resume);
    expect(resume.outcome, text).toBe('ok');
    expect(resume.files).toMatchObject({ copied: 1, pendingDerivatives: 1 });
    expect(text).toContain('Miniaturas: 1 mídia(s) ficaram para o worker gerar');
    expect(stored(video)).toBe(CONTENT[video]);
    const [asset] = await getDb()
      .select({ status: mediaAssets.processingStatus, thumb: mediaAssets.localThumbPath })
      .from(mediaAssets)
      .where(eq(mediaAssets.localPath, video));
    expect(asset).toEqual({ status: 'pending', thumb: null });
    // A foto, que já tinha os derivados, continua pronta.
    const [photo] = await getDb()
      .select({ status: mediaAssets.processingStatus })
      .from(mediaAssets)
      .where(eq(mediaAssets.localPath, manifest.files.foto?.original ?? ''));
    expect(photo?.status).toBe('ready');
  });

  async function videoAsset() {
    const [asset] = await getDb()
      .select({
        id: mediaAssets.id,
        status: mediaAssets.processingStatus,
        thumb: mediaAssets.localThumbPath,
        preview: mediaAssets.localPreviewPath,
      })
      .from(mediaAssets)
      .where(eq(mediaAssets.localPath, manifest.files.video?.original ?? ''));
    return asset;
  }

  const filesOnlyRun = (overrides: Partial<ImportOptions> = {}) =>
    runImport({
      mode: 'files-only',
      databaseUrl: getEnv().DATABASE_URL,
      filesDir,
      now: () => NOW,
      ...overrides,
    });

  it('corrida: o worker ligado com a cópia em andamento marca falha a mídia que o lote leu pendente; o original chega na mesma execução e ela volta a pending', async () => {
    const video = manifest.files.video?.original ?? '';
    let workerOutcome: string | null = null;
    // O job real do worker roda no meio da cópia: depois da leitura do lote (a linha foi lida
    // `pending`) e antes de o original chegar — ele não acha o arquivo e marca a mídia falha.
    const report = await runImport(
      options({
        beforeFileCopy: async (ref) => {
          if (ref.table === 'media_assets' && ref.column === 'local_path' && ref.path === video) {
            workerOutcome = await generateMediaDerivatives(ref.id);
          }
        },
      }),
    );
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('ok');
    expect(workerOutcome).toBe('failed');
    expect(stored(video)).toBe(CONTENT[video]);
    expect(await videoAsset()).toMatchObject({ status: 'pending', thumb: null, preview: null });
    expect(report.files.pendingDerivatives).toBe(1);
  });

  it('--so-arquivos com o original já presente: a mídia que o worker marcou falha (o original chegou depois da marca) volta a pending', async () => {
    expect((await runImport(options())).outcome).toBe('ok');
    // O worker marcou a falha numa execução anterior; o original já está no volume.
    await getDb()
      .update(mediaAssets)
      .set({ processingStatus: 'failed' })
      .where(eq(mediaAssets.localPath, manifest.files.video?.original ?? ''));
    const resume = await filesOnlyRun();
    const text = formatImportReport(resume);
    expect(resume.outcome, text).toBe('ok');
    expect(resume.files).toMatchObject({ copied: 0, pendingDerivatives: 1 });
    expect(resume.files.alreadyPresent).toBeGreaterThan(0);
    expect(await videoAsset()).toMatchObject({ status: 'pending', thumb: null, preview: null });
    // Rodar de novo não mexe na que já está pendente (nem a conta de novo).
    const again = await filesOnlyRun();
    expect(again.files.pendingDerivatives).toBe(0);
    expect((await videoAsset())?.status).toBe('pending');
  });

  it('condição otimista: a mídia que o worker resolveu (pronta com miniatura, ou com um derivado) entre a leitura do lote e o UPDATE não volta a pending', async () => {
    expect((await runImport(options())).outcome).toBe('ok');
    const video = manifest.files.video?.original ?? '';
    const asset = await videoAsset();
    const thumb = `clients/1/derivados/${fx('MA', 2)}-thumb.webp`;
    const preview = `clients/1/derivados/${fx('MA', 2)}-preview.webp`;
    const markFailed = () =>
      getDb()
        .update(mediaAssets)
        .set({ processingStatus: 'failed', localThumbPath: null, localPreviewPath: null })
        .where(eq(mediaAssets.id, asset?.id ?? 0));
    const onVideo =
      (change: Partial<typeof mediaAssets.$inferInsert>) =>
      async (ref: { table: string; column: string; path: string }) => {
        if (ref.table === 'media_assets' && ref.column === 'local_path' && ref.path === video) {
          await getDb()
            .update(mediaAssets)
            .set(change)
            .where(eq(mediaAssets.id, asset?.id ?? 0));
        }
      };

    // (1) O lote leu a mídia falha; antes do UPDATE o worker gerou a miniatura e a marcou pronta.
    await markFailed();
    const ready = await filesOnlyRun({
      beforeFileCopy: onVideo({
        processingStatus: 'ready',
        localThumbPath: thumb,
        localPreviewPath: preview,
      }),
    });
    expect(ready.outcome, formatImportReport(ready)).toBe('ok');
    expect(ready.files.pendingDerivatives).toBe(0);
    expect(await videoAsset()).toMatchObject({ status: 'ready', thumb, preview });

    // (2) Continua falha, mas ganhou um derivado no meio: também não volta a pending.
    await markFailed();
    const withDerivative = await filesOnlyRun({
      beforeFileCopy: onVideo({ localPreviewPath: preview }),
    });
    expect(withDerivative.outcome, formatImportReport(withDerivative)).toBe('ok');
    expect(withDerivative.files.pendingDerivatives).toBe(0);
    expect(await videoAsset()).toMatchObject({ status: 'failed', thumb: null, preview });
  });

  it('STORAGE_PATH que não existe, não é pasta ou não aceita gravação: a importação e o --simular recusam antes de ler o MySQL, dizendo o problema', async () => {
    const original = process.env.STORAGE_PATH;
    const missing = path.join(tmpdir(), `rj-sem-storage-${Date.now()}`);
    const asFile = path.join(filesDir, 'nao-e-pasta');
    writeFileSync(asFile, 'um arquivo no lugar da pasta');
    // /sys (sysfs) recusa criar arquivo até para o root: o caso "não aceita gravação".
    const cases: Array<[string, string]> = [
      [missing, 'não existe ou não pode ser lida'],
      [asFile, 'não é uma pasta'],
      ['/sys', 'não aceita gravação'],
    ];
    try {
      for (const [target, problem] of cases) {
        process.env.STORAGE_PATH = target;
        resetEnvCache();
        for (const mode of ['import', 'simulate'] as const) {
          let opened = false;
          const openSource = async (url: string, tz: string) => {
            opened = true;
            return openLaravelSource(url, tz);
          };
          const report = await runImport(options({ mode, openSource }));
          expect(report.outcome, `${mode} ${target}`).toBe('failed');
          expect(report.failure).toContain(
            `A pasta de arquivos do webapp (STORAGE_PATH, ${target}) ${problem}`,
          );
          expect(report.failure).toContain('volume storage');
          expect(report.failure).toContain('Nada foi gravado');
          expect(opened, `${mode} ${target}`).toBe(false);
        }
      }
      await nothingImported();
    } finally {
      process.env.STORAGE_PATH = original;
      resetEnvCache();
    }
  });

  it('a tela de primeiro acesso usada durante a importação espera e, depois do commit, recusa (sem proprietário a mais)', async () => {
    let firstAccess: Promise<unknown> | null = null;
    const openSource = async (url: string, tz: string): Promise<LaravelSource> => {
      const real = await openLaravelSource(url, tz);
      return {
        ...real,
        async query(sqlText, params) {
          if (firstAccess === null && /FROM `posts` WHERE/.test(sqlText)) {
            firstAccess = createFirstOwner({
              name: 'Dono Por Engano',
              email: 'engano@agencia.test',
              password: 'senha-forte-1234',
              passwordConfirmation: 'senha-forte-1234',
            }).then(
              () => 'criou',
              (error: unknown) => error,
            );
            // Espera o primeiro acesso parar na trava da importação (sem depender de tempo).
            for (let attempt = 0; attempt < 200; attempt++) {
              const { rows } = await getPool().query<{ n: string }>(
                "select count(*)::text as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%pg_advisory_xact_lock%'",
              );
              if (Number(rows[0]?.n ?? 0) > 0) break;
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
          }
          return real.query(sqlText, params);
        },
      };
    };
    const report = await runImport(options({ openSource, filesDir: null }));
    expect(report.outcome, formatImportReport(report)).toBe('ok');
    expect(firstAccess).not.toBeNull();
    const outcome = await (firstAccess as unknown as Promise<unknown>);
    expect(outcome).toBeInstanceOf(NotFoundError);
    expect(await count('users')).toBe(8);
    expect(
      (await getDb().select().from(users).where(eq(users.email, 'engano@agencia.test'))).length,
    ).toBe(0);
  });
  it('ajuste da agência repetido no Laravel (mesma chave, sem cliente): a simulação avisa e a importação fica com o de maior id, sem erro', async () => {
    // Dois salvamentos ao mesmo tempo no Settings::set (updateOrCreate sem trava) gravam duas
    // linhas (agency.name, NULL); o único do MySQL aceita, o NULLS NOT DISTINCT do webapp não.
    await laravel.exec(
      "INSERT INTO settings (`key`, value, client_id, created_at, updated_at) VALUES ('agency.name', '\"Agência Repetida\"', NULL, '2026-11-11 12:00:00', '2026-11-11 12:00:00')",
    );
    const simulated = await runImport(options({ mode: 'simulate', filesDir: null }));
    const simulatedText = formatImportReport(simulated);
    expect(simulated.outcome, simulatedText).toBe('ok');
    expect(simulatedText).toContain(
      'settings: 4 lida(s), 3 importaria(m), puladas: 1 ajuste(s) da agência repetido(s) (fica o de maior id, o que o Laravel mostrava)',
    );
    expect(simulatedText).toContain('settings: ajuste da agência repetido no Laravel');
    expect(simulatedText).toContain('(#1)');

    const report = await runImport(options({ filesDir: null }));
    expect(report.outcome, formatImportReport(report)).toBe('ok');
    const rows = await getDb()
      .select({ id: settings.id, value: settings.value })
      .from(settings)
      .where(eq(settings.key, 'agency.name'));
    expect(rows).toEqual([{ id: 4, value: 'Agência Repetida' }]);
  });

  it('linha órfã de post_media e metrics_post (post apagado com as chaves do MySQL desligadas): lida, contada e recusada nos dois modos', async () => {
    await laravel.exec(
      "SET FOREIGN_KEY_CHECKS = 0; INSERT INTO post_media (post_id, media_asset_id, position, created_at, updated_at) VALUES (9999, 1, 0, '2026-11-10 12:00:00', '2026-11-10 12:00:00'); INSERT INTO metrics_post (post_id, collected_at, reach, raw, created_at, updated_at) VALUES (8888, '2026-11-09', 10, NULL, '2026-11-10 12:00:00', '2026-11-10 12:00:00')",
    );
    for (const mode of ['simulate', 'import'] as const) {
      await resetDb();
      const report = await runImport(options({ mode, filesDir: null }));
      const text = formatImportReport(report);
      expect(report.outcome, text).toBe('failed');
      expect(text).toMatch(/post_media: \d+ lida\(s\)/);
      expect(text).toContain(
        'post_media: post_id: aponta para um registro de posts que não existe no Laravel (chave estrangeira quebrada)',
      );
      expect(text).toContain(
        'metrics_post: post_id: aponta para um registro de posts que não existe no Laravel (chave estrangeira quebrada)',
      );
      await nothingImported();
    }
  });

  it('controles de terminal e de direção no texto do Laravel (ESC, BEL, U+202E): removidos com aviso; tabulação, quebra de linha e emoji ficam', async () => {
    await laravel.exec(
      "UPDATE clients SET name = CONCAT('Padaria ', CHAR(27), '[2J', CHAR(27), ']0;HACK', CHAR(7), ' Sul') WHERE id = 3; UPDATE posts SET caption = CONCAT('linha 1', CHAR(10), 'linha 2', CHAR(9), 'fim ', _utf8mb4 X'E280AE', '🎉') WHERE id = 1",
    );
    const report = await runImport(options({ filesDir: null }));
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('ok');
    expect(text).toContain('clients: name: caracteres de controle removidos');
    expect(text).toContain('posts: caption: caracteres de controle removidos');
    const [client] = await getDb().select().from(clients).where(eq(clients.id, 3));
    expect(client?.name).toBe('Padaria [2J]0;HACK Sul');
    const [post] = await getDb().select().from(posts).where(eq(posts.id, 1));
    expect(post?.caption).toBe('linha 1\nlinha 2\tfim 🎉');
  });

  it('a marca da agência lida antes da importação (cache de 1 h no Redis) dá lugar à importada logo depois do commit', async () => {
    const before = await getAgencyBranding();
    expect(before.name).not.toBe('Agência Fixture');
    expect(await getRedis().exists(agencySettingsCacheKey())).toBe(1);
    const report = await runImport(options({ filesDir: null }));
    expect(report.outcome, formatImportReport(report)).toBe('ok');
    expect(formatImportReport(report)).toContain('Cache da marca da agência no Redis limpo');
    expect((await getAgencyBranding()).name).toBe('Agência Fixture');
  });

  it('Redis fora na limpeza do cache da marca: a importação fica (os dados já estão gravados) e o relatório diz como limpar', async () => {
    const report = await runImport(
      options({
        filesDir: null,
        invalidateBrandingCache: async () => {
          throw new Error('Redis fora do ar');
        },
      }),
    );
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('ok');
    expect(text).toContain('O cache da marca da agência no Redis não pôde ser limpo');
    expect(text).toContain(`redis-cli DEL ${agencySettingsCacheKey()}`);
    expect(await count('users')).toBe(8);
  });

  it('falha de cópia no meio (pasta de destino bloqueada): os dados ficam, sai com falha e a instrução do --so-arquivos, que retoma depois', async () => {
    // Um arquivo comum no lugar da pasta clients/1/midia: a cópia dos originais falha (ENOTDIR),
    // como disco cheio ou permissão.
    mkdirSync(path.join(storage.root(), 'clients', '1'), { recursive: true });
    writeFileSync(path.join(storage.root(), 'clients', '1', 'midia'), 'não é uma pasta');
    const report = await runImport(options());
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('failed');
    expect(report.files.failed).toBe(2); // a foto e o vídeo
    expect(text).toContain('2 com falha na cópia');
    expect(report.failure).toContain(
      'Os dados já estão gravados: corrija e rode de novo com --so-arquivos --arquivos=<pasta>',
    );
    expect(report.failure).toContain(WORKER_AFTER_FILES);
    expect(await count('users')).toBe(8);
    expect(stored(manifest.files.logo?.logo ?? '')).toBe(CONTENT[manifest.files.logo?.logo ?? '']);

    rmSync(path.join(storage.root(), 'clients', '1', 'midia'));
    const resume = await runImport({
      mode: 'files-only',
      databaseUrl: getEnv().DATABASE_URL,
      filesDir,
      now: () => NOW,
    });
    expect(resume.outcome, formatImportReport(resume)).toBe('ok');
    expect(resume.files).toMatchObject({ copied: 2, alreadyPresent: 4, failed: 0 });
    for (const [relative, content] of Object.entries(CONTENT)) {
      expect(stored(relative), relative).toBe(content);
    }
  });

  it('temporários de uma cópia interrompida (processo morto) ao lado do destino: o --so-arquivos os apaga antes de copiar', async () => {
    const video = manifest.files.video?.original ?? '';
    rmSync(path.join(filesDir, 'private', video));
    expect((await runImport(options())).outcome).toBe('ok');
    // O que um kill -9 no meio da cópia deixa: <destino>.<ulid>.importacao.part, sem o destino.
    const leftover = path.join(
      storage.root(),
      `${video}.01M9M34Y7F934FNJ5B313GVESJ.importacao.part`,
    );
    writeFileSync(leftover, 'metade do vídeo');
    // Um .part do armazenamento do webapp (outro sufixo) e um arquivo qualquer não são tocados.
    const webappPartial = path.join(storage.root(), `${video}.01M9M34Y7F934FNJ5B313GVESK.part`);
    writeFileSync(webappPartial, 'gravação do worker');
    writeFileSync(path.join(filesDir, 'private', video), CONTENT[video] ?? '');

    const resume = await runImport({
      mode: 'files-only',
      databaseUrl: getEnv().DATABASE_URL,
      filesDir,
      now: () => NOW,
    });
    const text = formatImportReport(resume);
    expect(resume.outcome, text).toBe('ok');
    expect(resume.files).toMatchObject({ copied: 1, partialsRemoved: 1 });
    expect(text).toContain('Temporários de uma cópia interrompida apagados: 1');
    expect(stored(video)).toBe(CONTENT[video]);
    expect(stored(path.relative(storage.root(), leftover))).toBeNull();
    expect(stored(path.relative(storage.root(), webappPartial))).toBe('gravação do worker');
  });

  it('a conexão com o MySQL cai no meio da leitura (KILL): a mensagem diz o que houve e o que fazer, e nada fica gravado', async () => {
    const openSource = async (url: string, tz: string): Promise<LaravelSource> => {
      const real = await openLaravelSource(url, tz);
      const [row] = await real.query<{ id: number | string }>('SELECT CONNECTION_ID() AS id');
      let killed = false;
      return {
        ...real,
        async query(sqlText, params) {
          if (!killed && /FROM `publish_logs` WHERE/.test(sqlText)) {
            killed = true;
            await laravel.exec(`KILL ${Number(row?.id)}`);
          }
          return real.query(sqlText, params);
        },
      };
    };
    const report = await runImport(options({ openSource, filesDir: null }));
    expect(report.outcome).toBe('failed');
    expect(report.failure).toContain('A conexão com o MySQL do Laravel caiu no meio da leitura');
    expect(report.failure).toContain('Confira se o banco temporário continua no ar');
    expect(report.failure).toContain('Nada foi gravado');
    await nothingImported();
  });

  it('senha bcrypt malformada e token gravado com Crypt::encrypt (serializado): entram com aviso, sem erro', async () => {
    await laravel.exec("UPDATE users SET password = '$2y$12$curto' WHERE id = 2");
    await laravel.exec('UPDATE social_accounts SET access_token = ? WHERE id = 1', [
      laravelCrypto.serialized.payload,
    ]);
    const report = await runImport(options({ filesDir: null }));
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('ok');
    expect(text).toContain('users: senha bcrypt malformada');
    expect(text).toContain('(#2)');
    expect(text).toContain(
      'social_accounts: access_token: o valor decifrado é uma serialização do PHP',
    );
    expect(text).not.toContain(laravelCrypto.serialized.plaintext);
  });

  it('fila do Laravel com e-mails que não saíram (tabela jobs): o relatório agrupa por tipo e diz o que refazer depois da troca, sem nada do payload; com a fila vazia, só a linha neutra', async () => {
    // O payload de verdade traz a notificação serializada (destinatário, token do convite em
    // claro, link): nada disso pode ir para o relatório, só o nome da classe.
    const payload = (name: string) =>
      JSON.stringify({
        uuid: 'f2b1c0de-0000-4000-8000-000000000001',
        displayName: `App\\Notifications\\${name}`,
        job: 'Illuminate\\Queue\\CallQueuedHandler@call',
        data: {
          commandName: 'Illuminate\\Notifications\\SendQueuedNotifications',
          command: 'O:48:"SendQueuedNotifications" convidado@cliente.test token-em-claro-123',
        },
      });
    await laravel.exec('DELETE FROM jobs');
    for (const name of ['PostAwaitingApproval', 'UserInvited', 'PostAwaitingApproval']) {
      await laravel.exec(
        'INSERT INTO jobs (queue, payload, attempts, available_at, created_at) VALUES (?, ?, 0, 1794312000, 1794312000)',
        ['default', payload(name)],
      );
    }
    await laravel.exec(
      "INSERT INTO jobs (queue, payload, attempts, available_at, created_at) VALUES ('default', 'não é JSON {', 0, 1, 1)",
    );
    const report = await runImport(options({ mode: 'simulate', batchSize: 2 }));
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('ok');
    expect(text).toContain('  - jobs (4 linha(s)): fila do Laravel — veja abaixo.');
    expect(text).not.toContain('fila do Laravel (o webapp usa o BullMQ)');
    expect(text).toContain(
      'Fila do Laravel não processada: 4 job(s) que nunca rodaram. O webapp não traz a fila do Laravel: os e-mails dela não saíram e não saem.',
    );
    expect(text).toContain(
      `  - PostAwaitingApproval: 2 — ${LARAVEL_QUEUED_JOBS.PostAwaitingApproval}.`,
    );
    expect(text).toContain(`  - UserInvited: 1 — ${LARAVEL_QUEUED_JOBS.UserInvited}.`);
    expect(text).toContain(
      '  - desconhecido: 1 — job que o importador não reconhece — se era um e-mail, ele não saiu.',
    );
    expect(text).toContain('"Reenviar link"');
    expect(text).toContain('Configurações › "Convites pendentes"');
    expect(text).toContain('DEPLOY.md 6.3: "Processar a fila agora"');
    expect(text).not.toContain('convidado@cliente.test');
    expect(text).not.toContain('token-em-claro-123');

    await laravel.exec('DELETE FROM jobs');
    const empty = formatImportReport(await runImport(options({ mode: 'simulate' })));
    expect(empty).toContain('  - jobs (0 linha(s)): fila do Laravel (o webapp usa o BullMQ)');
    expect(empty).not.toContain('Fila do Laravel não processada');
  });

  it('post agendado ou aprovado no Laravel com a aprovação de outra versão (INSTAGRAM-228): o relatório lista o ULID e o que fazer, e o post entra como está; o sem aprovação exigida fica de fora', async () => {
    await laravel.exec(
      "UPDATE posts SET status = 'scheduled', approval_status = 'approved', current_version = 2, approved_version = 1 WHERE id = 1",
    );
    await laravel.exec(
      "UPDATE posts SET status = 'approved', approval_status = 'approved', current_version = 3, approved_version = NULL WHERE id = 10",
    );
    // Sem aprovação exigida: a versão não importa.
    await laravel.exec(
      "UPDATE posts SET status = 'scheduled', approval_status = 'not_required', current_version = 2, approved_version = NULL WHERE id = 11",
    );
    const report = await runImport(options());
    const text = formatImportReport(report);
    expect(report.outcome, text).toBe('ok');
    expect(text).toContain(
      `  - posts: ${APPROVAL_OTHER_VERSION_WARNING} — 2 linha(s) (${fx('PP', 1)}, ${fx('PP', 10)})`,
    );
    const [stuck] = await getDb().select().from(posts).where(eq(posts.id, 1));
    expect(stuck).toMatchObject({ status: 'scheduled', currentVersion: 2, approvedVersion: 1 });
  });

  it('o relatório mostra o fuso da sessão do MySQL usado na leitura (para conferir com o de produção)', async () => {
    const report = await runImport(
      options({
        mode: 'simulate',
        filesDir: null,
        laravel: { url: laravel.url, appKey: manifest.app_key, timeZone: '-03:00' },
      }),
    );
    expect(formatImportReport(report)).toContain(
      'Fuso da sessão do MySQL (LARAVEL_DB_TIME_ZONE): -03:00',
    );
  });
});
