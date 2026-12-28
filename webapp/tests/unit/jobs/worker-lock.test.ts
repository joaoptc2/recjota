import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHUTDOWN_TIMINGS,
  JOB_LOCK_MARGIN_MS,
  JOB_LOCK_RENEW_MS,
  jobLockOptions,
  SHUTDOWN_TIMEOUT_MS,
} from '@/worker/main';

/**
 * O BullMQ renova o lock de um job quando a última renovação passou de metade
 * do `lockRenewTime`, conferindo a cada metade: entre duas renovações passa no
 * máximo um `lockRenewTime` inteiro. Quando o Redis cai, o lock ainda vale
 * pelo menos `lockDuration - lockRenewTime`, e é isso que precisa cobrir a
 * queda mais longa que termina dentro do prazo do encerramento.
 */
const minRemaining = ({ lockDuration, lockRenewTime }: ReturnType<typeof jobLockOptions>) =>
  lockDuration - lockRenewTime;

describe('jobLockOptions (lock do job dimensionado pelo prazo do encerramento)', () => {
  it('com os prazos padrão: lock de 70 s renovado a cada 10 s', () => {
    expect(jobLockOptions(DEFAULT_SHUTDOWN_TIMINGS)).toEqual({
      lockDuration: 70_000,
      lockRenewTime: 10_000,
    });
  });

  it('o lock que resta numa queda cobre o prazo dos jobs mais a folga, em qualquer prazo', () => {
    for (const jobsTimeoutMs of [1_000, 9_500, DEFAULT_SHUTDOWN_TIMINGS.jobsTimeoutMs, 120_000]) {
      const lock = jobLockOptions({ jobsTimeoutMs });
      expect(minRemaining(lock)).toBe(jobsTimeoutMs + JOB_LOCK_MARGIN_MS);
      expect(lock.lockRenewTime).toBe(JOB_LOCK_RENEW_MS);
    }
  });

  it('com os prazos padrão o resto cobre também o tempo limite do processo, e passa do padrão do BullMQ', () => {
    const lock = jobLockOptions(DEFAULT_SHUTDOWN_TIMINGS);
    // Uma queda que começa no SIGTERM nunca dura mais que o tempo limite.
    expect(minRemaining(lock)).toBeGreaterThanOrEqual(SHUTDOWN_TIMEOUT_MS);
    // Padrão do BullMQ: 30 s renovado a cada 15 s, resto de só 15 s.
    expect(minRemaining(lock)).toBeGreaterThan(30_000 - 15_000);
  });
});
