import { describe, expect, it, vi } from 'vitest';
import { getRedis, QueueName, queuePrefix } from '@/server/jobs/queues';
import { DEFAULT_SHUTDOWN_TIMINGS, JOB_LOCK_MARGIN_MS, jobLockOptions } from '@/worker/main';
import { jobState, sleep, startMailWorker, useRedisProxy } from '../../helpers/worker-shutdown';

/**
 * Lock do job no Redis e quedas longas durante o encerramento, com os prazos
 * de produção (por isso os testes são longos; ficam fora de
 * worker-shutdown.test.ts para rodar em paralelo com ele).
 *
 * O Redis continua contando o lock durante a queda: se ele expira antes da
 * volta, a gravação do resultado é recusada (`moveToFinished` devolve -2) e o
 * job fica `active`, rodando de novo como travado. Com o lock padrão do BullMQ
 * (30 s, renovado a cada 7,5–15 s), uma queda de mais de 15–30 s que
 * terminava dentro do prazo do encerramento (48 s) perdia a gravação.
 */

describe('lock do job e quedas longas do Redis no encerramento', () => {
  const proxy = useRedisProxy();

  it('com o Redis no ar, o lock do job nunca fica abaixo do prazo do encerramento mais a folga', async () => {
    const { handle, jobId, state } = await startMailWorker(13_000);
    const lockKey = `${queuePrefix()}:${QueueName.Mail}:${jobId}:lock`;
    // Mais que um intervalo de renovação inteiro (10 s), para pegar o lock no
    // ponto mais baixo, logo antes de uma renovação.
    let minPttl = Number.POSITIVE_INFINITY;
    let lostWhileRunning: number | undefined;
    while (!state.finished) {
      const pttl = await getRedis().pttl(lockKey);
      if (pttl >= 0) {
        minPttl = Math.min(minPttl, pttl);
      } else if (!state.finished) {
        lostWhileRunning = pttl;
      }
      await sleep(100);
    }
    await handle.stop();
    expect(lostWhileRunning).toBeUndefined();
    // Uma queda que começa agora e termina dentro do prazo (até 48 s, mais a
    // tentativa de reconexão seguinte) ainda encontra o lock; sobra folga para
    // uma queda que já tinha começado.
    expect(minPttl).toBeGreaterThanOrEqual(
      DEFAULT_SHUTDOWN_TIMINGS.jobsTimeoutMs + JOB_LOCK_MARGIN_MS - 1_000,
    );
    expect(handle.workers[0]?.opts).toMatchObject(jobLockOptions(DEFAULT_SHUTDOWN_TIMINGS));
    expect(await jobState(jobId)).toBe('completed');
  }, 30_000);

  it('queda de mais de 30 s que começa no SIGTERM e termina dentro da espera: a conclusão é gravada', async () => {
    // Prazos de produção. O lock foi gravado quando o job começou e ainda não
    // foi renovado no corte: com o padrão do BullMQ (30 s) ele expiraria
    // ~1,5 s antes da volta do Redis e o job ficaria `active`.
    const { handle, jobId, state } = await startMailWorker(25_000);
    const stopping = handle.stop();
    await sleep(200);
    await proxy().cut();
    await vi.waitFor(() => expect(state.finished).toBe(true), { timeout: 30_000, interval: 50 });
    // Dentro da espera pela reconexão (10 s depois do fim do processador).
    await sleep(6_500);
    await proxy().restore();
    const restoredAt = Date.now();
    await stopping;
    const stoppedAt = Date.now();
    // A queda passou do lock padrão do BullMQ (gravado no início do job).
    expect(restoredAt - state.startedAt).toBeGreaterThan(31_000);
    expect(await jobState(jobId)).toBe('completed');
    // Gravou na volta do Redis, não desistiu no fim da espera.
    expect(stoppedAt).toBeLessThan(state.finishedAt + DEFAULT_SHUTDOWN_TIMINGS.reconnectGraceMs);
  }, 60_000);
});
