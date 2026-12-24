import 'server-only';
import { getPool } from '@/server/db/client';
import { getRedis, whenRedisReady, withTimeout } from '@/server/jobs/queues';
import { logger } from './logger';

/**
 * Vida do processo web para o healthcheck do compose (`/api/health/live`,
 * timeout de 5 s): `select 1` no Postgres e `PING` no Redis, em paralelo, cada
 * um com até 1,5 s. Sem detalhe de erro na resposta (vai para o log). Não olha
 * o worker: a saúde completa, com o batimento, é o `/api/health`
 * (`src/server/modules/system/health.ts`, ARQUITETURA §29).
 */

export const HEALTH_CHECK_TIMEOUT_MS = 1_500;

export type CheckStatus = 'ok' | 'indisponível';

export interface HealthReport {
  status: 'ok' | 'degraded';
  checks: { database: CheckStatus; redis: CheckStatus };
}

async function probe(name: string, check: () => Promise<unknown>): Promise<CheckStatus> {
  try {
    await withTimeout(check(), HEALTH_CHECK_TIMEOUT_MS);
    return 'ok';
  } catch (error) {
    logger.warn({ err: error, check: name }, 'Checagem de saúde falhou');
    return 'indisponível';
  }
}

export async function checkHealth(): Promise<HealthReport> {
  const [database, redis] = await Promise.all([
    probe('database', () => getPool().query('select 1')),
    probe('redis', async () => {
      // A conexão não guarda comando: espera ficar pronta (ex.: logo depois do start).
      const redis = getRedis();
      await whenRedisReady(redis, HEALTH_CHECK_TIMEOUT_MS);
      return redis.ping();
    }),
  ]);
  return {
    status: database === 'ok' && redis === 'ok' ? 'ok' : 'degraded',
    checks: { database, redis },
  };
}
