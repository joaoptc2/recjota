import 'server-only';
import { getPool } from '@/server/db/client';
import { getRedis, withTimeout } from '@/server/jobs/queues';
import { logger } from './logger';

/**
 * Saúde do processo web para o healthcheck do compose (`/api/health`, timeout
 * de 5 s): `select 1` no Postgres e `PING` no Redis, em paralelo, cada um com
 * até 1,5 s. Sem detalhe de erro na resposta (vai para o log).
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
    probe('redis', () => getRedis().ping()),
  ]);
  return {
    status: database === 'ok' && redis === 'ok' ? 'ok' : 'degraded',
    checks: { database, redis },
  };
}
