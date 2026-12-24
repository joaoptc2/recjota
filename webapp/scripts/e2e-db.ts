import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import { Redis } from 'ioredis';
import pg from 'pg';
import { hashPassword } from '@/server/auth/password';
import { closeDb, getDb } from '@/server/db/client';
import { runMigrations } from '@/server/db/migrate';
import { ensureRuntimeRole } from '@/server/db/runtime-role';
import { clients, hashtagSets, socialAccounts, users } from '@/server/db/schema';
import { DEMO_PASSWORD, seedDemo } from '@/server/db/seed';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';

/**
 * Prepara o banco dos testes e2e (chamado pelo webServer do
 * playwright.config.ts antes do `next start`), do jeito do serviço `migrate` do compose
 * (scripts/migrate.ts): com o dono (MIGRATION_DATABASE_URL), recria do zero o banco (que precisa
 * terminar em "_e2e", para nunca apagar outro), aplica as migrations e garante o papel do app do
 * DATABASE_URL só com leitura e escrita (`ensureRuntimeRole`, achado AUD-05). Depois, já como o
 * papel do app (o pool da aplicação, DATABASE_URL), roda o seed de demonstração e os dados só do
 * e2e; limpa as chaves do Redis com o REDIS_PREFIX (limites de tentativas de execuções
 * anteriores) e esvazia as pastas de arquivos (STORAGE_PATH, logos enviadas) e de backups
 * (BACKUP_PATH) do e2e. O servidor e o worker (scripts/e2e-server.mjs) recebem só o DATABASE_URL.
 */
const log = logger.child({ component: 'e2e-db' });

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

async function recreateDatabase(databaseUrl: string): Promise<void> {
  const url = new URL(databaseUrl);
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!name.endsWith('_e2e')) {
    throw new Error(
      `MIGRATION_DATABASE_URL (E2E_OWNER_DATABASE_URL) aponta para "${name}". O banco dos testes e2e precisa terminar em "_e2e" (ele é apagado a cada execução).`,
    );
  }
  url.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${quoteIdent(name)} with (force)`);
    await admin.query(`create database ${quoteIdent(name)}`);
  } finally {
    await admin.end();
  }
}

async function clearRedis(redisUrl: string, prefix: string): Promise<void> {
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, lazyConnect: true });
  await redis.connect();
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}:*`, 'COUNT', 500);
      cursor = next;
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } while (cursor !== '0');
  } finally {
    redis.disconnect();
  }
}

/**
 * Usuários só do e2e (fora do seed de demonstração): um admin (o seed não
 * tem), um criador sem cliente e uma pessoa com nome e e-mail longos sem
 * espaço (telas que não podem alargar a 390 px). Os mesmos dados ficam em
 * tests/e2e/fixtures.ts. O alvo de desativar/reativar é criado por cada teste
 * (`agencyMemberOfTest`, tests/e2e/planning-helpers.ts).
 */
export const E2E_USERS = [
  { name: 'Alice Admin', email: 'admin@agencia.test', role: 'admin' },
  // Nunca é vinculada a cliente nenhum (o "Novo post" sem cliente e o 403 do post alheio).
  { name: 'Criador Sem Cliente', email: 'sem-cliente@agencia.test', role: 'criador' },
  {
    name: 'Zz_Pessoa_Com_Nome_Longo_'.padEnd(120, 'n'),
    email:
      'pessoa.com.um.endereco.de.email.bem.comprido@agencia-de-marketing-com-dominio-longo.test',
    role: 'criador',
  },
] as const;

async function createE2eUsers(): Promise<void> {
  const password = await hashPassword(DEMO_PASSWORD);
  const now = new Date();
  await getDb()
    .insert(users)
    .values(
      E2E_USERS.map((user) => ({
        ...user,
        password,
        type: 'agency' as const,
        timezone: 'America/Sao_Paulo',
        locale: 'pt_BR',
        isActive: true,
        emailVerifiedAt: now,
      })),
    );
}

/**
 * Dados do composer só do e2e (o seed, como o `DemoSeeder`, não cria
 * conjuntos de hashtags, POSTS-086): uma segunda conta do Acme Café, para
 * "Publicar também em", e um conjunto de hashtags. Os mesmos dados ficam em
 * `E2E_POSTS` (tests/e2e/fixtures.ts).
 */
async function createE2ePostFixtures(): Promise<void> {
  const db = getDb();
  const [acme] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.name, 'Acme Café'), isNull(clients.deletedAt)))
    .limit(1);
  if (acme === undefined) {
    throw new Error('O seed não criou o cliente "Acme Café".');
  }
  await db.insert(socialAccounts).values({
    clientId: acme.id,
    platform: 'instagram',
    externalId: '17841400000000999',
    username: 'acmecafe_loja',
    displayName: 'Acme Café Loja',
    accountType: 'business',
    connectionStatus: 'connected',
    scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
  });
  await db.insert(hashtagSets).values({
    clientId: acme.id,
    name: 'Café da manhã',
    hashtags: ['#cafe', '#manha', '#acme'],
  });
}

/** Esvazia a pasta de arquivos do e2e; recusa qualquer outra (nunca apaga a mídia real). */
async function resetStorage(storagePath: string): Promise<void> {
  if (!/^e2e-storage(-\d+)?$/.test(path.basename(storagePath))) {
    throw new Error(
      `STORAGE_PATH aponta para "${storagePath}". A pasta dos testes e2e precisa se chamar "e2e-storage-<porta>" (ela é apagada a cada execução).`,
    );
  }
  await rm(storagePath, { recursive: true, force: true });
  await mkdir(storagePath, { recursive: true });
}

/** Esvazia a pasta de backups do e2e (`BACKUP_PATH`); recusa qualquer outra. */
async function resetBackups(backupPath: string): Promise<void> {
  if (!/^e2e-backups(-\d+)?$/.test(path.basename(backupPath))) {
    throw new Error(
      `BACKUP_PATH aponta para "${backupPath}". A pasta dos testes e2e precisa se chamar "e2e-backups-<porta>" (ela é apagada a cada execução).`,
    );
  }
  await rm(backupPath, { recursive: true, force: true });
  await mkdir(backupPath, { recursive: true });
}

/**
 * Como o `migrate.js`: migrations e papel do app com o dono. Recusa rodar o e2e com o app no
 * mesmo papel do dono (superusuário): foi esse atalho que escondeu o VER-01 (a exclusão LGPD com
 * UPDATE numa tabela que o papel do app não pode mudar).
 */
async function prepareAsOwner(ownerUrl: string, appUrl: string): Promise<void> {
  const owner = new URL(ownerUrl);
  const app = new URL(appUrl);
  if (owner.host !== app.host || owner.pathname !== app.pathname) {
    throw new Error(
      'E2E_APP_DATABASE_URL e E2E_OWNER_DATABASE_URL apontam para servidores ou bancos diferentes: o papel do app recebe as permissões no banco que o dono recria. Use o mesmo host, porta e banco nas duas.',
    );
  }
  await recreateDatabase(ownerUrl);
  await runMigrations(ownerUrl);
  const runtime = await ensureRuntimeRole(ownerUrl, appUrl);
  if (!runtime.separated) {
    throw new Error(
      'O e2e precisa do app com um papel próprio, só de leitura e escrita: DATABASE_URL (E2E_APP_DATABASE_URL) e MIGRATION_DATABASE_URL (E2E_OWNER_DATABASE_URL) usam o mesmo usuário. Deixe E2E_APP_DATABASE_URL sem definir (o papel padrão é o do tests/e2e/run-env.ts) ou use outro usuário nela.',
    );
  }
  log.info({ papel: runtime.role }, 'Papel do app do e2e conferido (só leitura e escrita)');
}

async function main(): Promise<void> {
  const env = getEnv();
  if (env.MIGRATION_DATABASE_URL === undefined) {
    throw new Error(
      'Falta MIGRATION_DATABASE_URL (o dono do banco do e2e): o playwright.config.ts a passa com E2E_OWNER_DATABASE_URL.',
    );
  }
  await prepareAsOwner(env.MIGRATION_DATABASE_URL, env.DATABASE_URL);
  await seedDemo();
  await createE2eUsers();
  await createE2ePostFixtures();
  await clearRedis(env.REDIS_URL, env.REDIS_PREFIX);
  await resetStorage(env.STORAGE_PATH);
  await resetBackups(env.BACKUP_PATH);
  log.info('Banco dos testes e2e pronto (migrations + seed de demonstração).');
}

main()
  .catch((error: unknown) => {
    log.fatal(
      { err: error },
      'Falha ao preparar o banco dos testes e2e. Rode `npm run services:up` e tente de novo.',
    );
    process.exitCode = 1;
  })
  .finally(() => closeDb());
