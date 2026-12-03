import 'server-only';
import { and, inArray, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { settings } from '@/server/db/schema';
import { getRedis, whenRedisReady, withTimeout } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';

/**
 * Configurações da agência (`App\Support\Settings` do Laravel, CLIENTES-040 a
 * CLIENTES-044): só três chaves, guardadas em `settings` com `client_id`
 * nulo, cada uma sobrescrevendo a variável `AGENCY_*` do `.env`. Valor salvo
 * nulo ou vazio é ignorado e vale a reserva.
 *
 * Cache (adaptação 6 da lista de paridade): as linhas salvas ficam no Redis
 * em `<REDIS_PREFIX>:settings:agency` por 3600 s, lidas pelo web **e** pelo
 * worker (e-mails da fila usam o nome salvo; no Laravel usavam o `.env`,
 * CLIENTES-202). Redis fora do ar na leitura → lê direto do banco (o branding
 * não é segurança; a tela não pode esperar o Redis).
 *
 * Corrida leitura × gravação: quem lê o banco antes do commit e grava o
 * cache depois deixaria o valor antigo valendo por 1 h. Por isso o cache só é
 * preenchido com um tíquete (a versão em `:version`, lida antes do banco) e
 * por script atômico, que recusa se a versão mudou ou se há gravação em
 * andamento (`:writing`). Quem grava, antes do commit, sobe a versão, marca a
 * gravação (vence sozinha em `AGENCY_SETTINGS_WRITE_GUARD_MS`) e apaga o
 * cache; depois do commit, sobe a versão de novo, desmarca e apaga. Se essa
 * segunda etapa falhar, a marca impede preencher o cache até vencer: depois
 * disso, quem lê o banco já vê o commit.
 */

export const AGENCY_SETTING_KEYS = Object.freeze({
  name: 'agency.name',
  supportEmail: 'agency.support_email',
  primaryColor: 'agency.primary_color',
} as const);

export type AgencySettingKey = (typeof AGENCY_SETTING_KEYS)[keyof typeof AGENCY_SETTING_KEYS];

const KNOWN_KEYS: ReadonlySet<string> = new Set(Object.values(AGENCY_SETTING_KEYS));

export const AGENCY_SETTINGS_CACHE_TTL_SECONDS = 3600;
/** Validade da marca de gravação em andamento (sobra se a limpeza depois do commit falhar). */
export const AGENCY_SETTINGS_WRITE_GUARD_MS = 60_000;
/** Quanto a leitura espera o Redis ficar pronto antes de ir direto ao banco. */
const CACHE_READ_WAIT_MS = 250;

/** Lança para chave fora das três conhecidas (`InvalidArgumentException` do Laravel). */
export function assertKnownSettingKey(key: string): asserts key is AgencySettingKey {
  if (!KNOWN_KEYS.has(key)) {
    throw new Error(`Configuração desconhecida: ${key}`);
  }
}

export interface AgencyBranding {
  name: string;
  primaryColor: string;
  /** E-mail de suporte (salvo em Configurações ou `AGENCY_SUPPORT_EMAIL`); `null` sem nenhum. */
  supportEmail: string | null;
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}){1,2}$/;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Só o `.env` (reserva de cada chave). */
export function defaultBranding(): AgencyBranding {
  const env = getEnv();
  return {
    name: env.AGENCY_NAME,
    primaryColor: env.AGENCY_PRIMARY_COLOR,
    supportEmail: text(env.AGENCY_SUPPORT_EMAIL),
  };
}

export function agencySettingsCacheKey(): string {
  return `${getEnv().REDIS_PREFIX}:settings:agency`;
}

/** Chaves do cache: valores, versão e marca de gravação em andamento. */
function cacheKeys(): [cache: string, version: string, writing: string] {
  const cache = agencySettingsCacheKey();
  return [cache, `${cache}:version`, `${cache}:writing`];
}

/** Preenche o cache só se a versão é a do tíquete e ninguém está gravando. */
const FILL_CACHE_SCRIPT = `
if (redis.call('GET', KEYS[2]) or '') ~= ARGV[1] then return 0 end
if redis.call('EXISTS', KEYS[3]) == 1 then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1`;

/** Antes do commit: sobe a versão, marca a gravação e apaga o cache. */
const BEGIN_WRITE_SCRIPT = `
redis.call('INCR', KEYS[2])
redis.call('INCR', KEYS[3])
redis.call('PEXPIRE', KEYS[3], ARGV[1])
redis.call('DEL', KEYS[1])
return 1`;

/** Depois do commit (ou da falha): sobe a versão, desmarca e apaga o cache. */
const FINISH_WRITE_SCRIPT = `
redis.call('INCR', KEYS[2])
if redis.call('DECR', KEYS[3]) <= 0 then redis.call('DEL', KEYS[3]) end
redis.call('DEL', KEYS[1])
return 1`;

type SavedValues = Partial<Record<AgencySettingKey, unknown>>;

async function readSavedFromDb(db: DbOrTx): Promise<SavedValues> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(and(isNull(settings.clientId), inArray(settings.key, [...KNOWN_KEYS])));
  const saved: SavedValues = {};
  for (const row of rows) {
    saved[row.key as AgencySettingKey] = row.value;
  }
  return saved;
}

async function readSavedCached(): Promise<SavedValues> {
  const redis = getRedis();
  const [cacheKey, versionKey, writingKey] = cacheKeys();
  let ticket: string;
  try {
    await whenRedisReady(redis, CACHE_READ_WAIT_MS);
    // A versão é lida antes do banco: é o tíquete para preencher o cache.
    const [cached, version] = await withTimeout(redis.mget(cacheKey, versionKey), 1_000);
    if (cached !== null && cached !== undefined) {
      const parsed: unknown = JSON.parse(cached);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as SavedValues;
      }
    }
    ticket = version ?? '';
  } catch (error) {
    logger.warn({ err: error }, 'Cache das configurações da agência indisponível; lendo do banco.');
    return readSavedFromDb(getDb());
  }
  const saved = await readSavedFromDb(getDb());
  try {
    await withTimeout(
      redis.eval(
        FILL_CACHE_SCRIPT,
        3,
        cacheKey,
        versionKey,
        writingKey,
        ticket,
        JSON.stringify(saved),
        AGENCY_SETTINGS_CACHE_TTL_SECONDS,
      ),
      1_000,
    );
  } catch (error) {
    logger.warn({ err: error }, 'Não foi possível guardar as configurações da agência no cache.');
  }
  return saved;
}

/**
 * Valores efetivos (salvo ou `.env`). Com `db` (transação), lê direto do
 * banco, sem cache.
 */
export async function getAgencyBranding(options: { db?: DbOrTx } = {}): Promise<AgencyBranding> {
  const fallback = defaultBranding();
  const saved =
    options.db === undefined ? await readSavedCached() : await readSavedFromDb(options.db);
  const color = text(saved[AGENCY_SETTING_KEYS.primaryColor]);
  return {
    name: text(saved[AGENCY_SETTING_KEYS.name]) ?? fallback.name,
    primaryColor: color !== null && HEX_COLOR.test(color) ? color : fallback.primaryColor,
    supportEmail: text(saved[AGENCY_SETTING_KEYS.supportEmail]) ?? fallback.supportEmail,
  };
}

async function runCacheScript(script: string, ...args: Array<string | number>): Promise<void> {
  const redis = getRedis();
  await whenRedisReady(redis);
  await withTimeout(redis.eval(script, 3, ...cacheKeys(), ...args), 2_000);
}

/**
 * Antes do commit de uma gravação: sobe a versão, marca a gravação em
 * andamento e apaga o cache (web e worker passam a ler o banco e não o
 * preenchem até `finishAgencySettingsWrite`). Lança `ServiceUnavailableError`
 * se o Redis não responde: quem grava desfaz a transação em vez de deixar o
 * cache antigo valendo por até 1 h.
 */
export async function beginAgencySettingsWrite(): Promise<void> {
  await runCacheScript(BEGIN_WRITE_SCRIPT, AGENCY_SETTINGS_WRITE_GUARD_MS);
}

/** Depois do commit (ou da falha dele): sobe a versão, desmarca e apaga o cache. */
export async function finishAgencySettingsWrite(): Promise<void> {
  await runCacheScript(FINISH_WRITE_SCRIPT);
}

/** Apaga o cache e invalida tíquetes de leituras em andamento (sem marcar gravação). */
export async function invalidateAgencySettingsCache(): Promise<void> {
  const redis = getRedis();
  const [cacheKey, versionKey] = cacheKeys();
  await whenRedisReady(redis);
  await withTimeout(redis.multi().incr(versionKey).del(cacheKey).exec(), 2_000);
}

/** Upsert de uma chave da agência (`client_id` nulo), sem mexer no cache. */
export async function writeAgencySetting(
  db: DbOrTx,
  key: string,
  value: string | null,
): Promise<void> {
  assertKnownSettingKey(key);
  await db
    .insert(settings)
    .values({ key, value, clientId: null })
    .onConflictDoUpdate({
      target: [settings.key, settings.clientId],
      set: { value, updatedAt: new Date() },
    });
}
