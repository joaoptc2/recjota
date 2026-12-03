import { afterEach, beforeEach, expect, vi } from 'vitest';
import { getPool } from '@/server/db/client';
import { closeQueues, enqueue, getQueue, getRedis, JobName, QueueName } from '@/server/jobs/queues';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { type StartWorkerOptions, startWorker } from '@/worker/main';
import { resetRedis } from './db';
import { startTcpProxy, type TcpProxy } from './tcp-proxy';

/**
 * Apoio dos testes de encerramento do worker com o Redis instável: proxy TCP
 * entre o worker e o Redis de teste e um worker só da fila de e-mail com um
 * processador controlado.
 */

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function timed<T>(promise: Promise<T>): Promise<{ elapsed: number; error: unknown }> {
  const start = Date.now();
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  return { elapsed: Date.now() - start, error };
}

/**
 * Registra os ganchos que põem um proxy TCP entre a aplicação e o Redis de
 * teste em cada teste (`REDIS_URL` aponta para ele) e devolve o proxy atual.
 */
export function useRedisProxy(): () => TcpProxy {
  let proxy: TcpProxy | undefined;

  beforeEach(async () => {
    await resetRedis();
    proxy = await startTcpProxy(getEnv().REDIS_URL);
    vi.stubEnv('REDIS_URL', proxy.url);
    resetEnvCache();
  });

  afterEach(async () => {
    await proxy?.restore();
    await closeQueues();
    await proxy?.close();
    proxy = undefined;
    vi.unstubAllEnvs();
    resetEnvCache();
    await resetRedis();
  });

  return () => {
    if (proxy === undefined) {
      throw new Error('O proxy do Redis só existe durante o teste.');
    }
    return proxy;
  };
}

/**
 * Worker só da fila de e-mail com um processador SendMail controlado: dura
 * `ms` ou até `release()`. `finished` diz se ele já terminou (`startedAt` e
 * `finishedAt`, quando). Com `holdDbConnection`, segura uma conexão do pool do
 * Postgres enquanto roda (como um processador no meio de uma transação).
 */
export async function startMailWorker(
  ms: number,
  shutdown: StartWorkerOptions['shutdown'] = {},
  { holdDbConnection = false } = {},
) {
  let markStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { finished: false, startedAt: 0, finishedAt: 0 };
  const handle = await startWorker({
    processors: {
      [JobName.SendMail]: async () => {
        const client = holdDbConnection ? await getPool().connect() : undefined;
        try {
          await client?.query('select 1');
          state.startedAt = Date.now();
          markStarted();
          await Promise.race([sleep(ms), released]);
        } finally {
          client?.release();
        }
        state.finished = true;
        state.finishedAt = Date.now();
        return {};
      },
    },
    schedulers: [],
    queues: [QueueName.Mail],
    shutdown,
  });
  const job = await enqueue(JobName.SendMail, { template: 'convite', to: ['ana@agencia.test'] });
  await started;
  return { handle, jobId: job.id as string, state, release };
}

/** Espera a conexão compartilhada voltar (reconexão com espera de até ~5 s). */
export async function waitUntilRedisBack(): Promise<void> {
  await vi.waitFor(() => expect(getRedis().status).toBe('ready'), {
    timeout: 12_000,
    interval: 50,
  });
}

/** Estado do job da fila de e-mail no Redis (com o proxy restaurado). */
export async function jobState(jobId: string): Promise<string> {
  await waitUntilRedisBack();
  return getQueue(QueueName.Mail).getJobState(jobId);
}
