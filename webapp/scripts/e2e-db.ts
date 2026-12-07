import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Redis } from 'ioredis';
import pg from 'pg';
import { hashPassword } from '@/server/auth/password';
import { closeDb, getDb } from '@/server/db/client';
import { runMigrations } from '@/server/db/migrate';
import { users } from '@/server/db/schema';
import { DEMO_PASSWORD, seedDemo } from '@/server/db/seed';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';

/**
 * Prepara o banco dos testes e2e (chamado pelo webServer do
 * playwright.config.ts antes do `next start`): recria do zero o banco de
 * DATABASE_URL (que precisa terminar em "_e2e", para nunca apagar outro),
 * aplica as migrations, roda o seed de demonstração, limpa as chaves do
 * Redis com o REDIS_PREFIX (limites de tentativas de execuções anteriores) e
 * esvazia a pasta de arquivos do e2e (STORAGE_PATH, logos enviadas).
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
      `DATABASE_URL aponta para "${name}". O banco dos testes e2e precisa terminar em "_e2e" (ele é apagado a cada execução).`,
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
 * Usuários só do e2e (fora do seed de demonstração), para fluxos que mudam
 * estado sem disputar registro com os testes paralelos: um alvo de
 * desativar/reativar por projeto do Playwright, um admin (o seed não tem) e
 * uma pessoa com nome e e-mail longos sem espaço (telas que não podem
 * alargar a 390 px). Os mesmos dados ficam em tests/e2e/fixtures.ts.
 */
export const E2E_USERS = [
  { name: 'Alvo Mobile', email: 'alvo-mobile@agencia.test', role: 'criador' },
  { name: 'Alvo Desktop', email: 'alvo-desktop@agencia.test', role: 'criador' },
  { name: 'Alice Admin', email: 'admin@agencia.test', role: 'admin' },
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

async function main(): Promise<void> {
  const env = getEnv();
  await recreateDatabase(env.DATABASE_URL);
  await runMigrations(env.DATABASE_URL);
  await seedDemo();
  await createE2eUsers();
  await clearRedis(env.REDIS_URL, env.REDIS_PREFIX);
  await resetStorage(env.STORAGE_PATH);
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
