import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getQueue, JobName, jobDefinitions, QUEUE_NAMES, QueueName } from '@/server/jobs/queues';
import { retryFailedJob } from '@/server/modules/system/actions/retry-failed-job';
import { readQueueHealth } from '@/server/modules/system/failed-jobs';
import { queuePushes } from '@/server/push/queue';
import { RoleName } from '@/shared/enums';
import { failedJobRef } from '@/shared/rules/system-health';
import { QUEUE_CONCURRENCY, startWorker, type WorkerHandle } from '@/worker/main';
import type { ProcessorRegistry } from '@/worker/processors';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { createFailedJobs, obliterateQueues } from '../../helpers/failed-jobs';
import { subscribeDevice, useVapidKeys } from '../../helpers/push';

/**
 * Fila própria do push (Fase E, ARQUITETURA §8.1): o `send-push` sai da fila `mail`, onde um SMTP
 * lento ocupava as 5 vagas e atrasava os avisos no aparelho. Confere a fila do job, o worker que a
 * escuta (sem depender da `mail`), a contagem de falhados da Saúde (§29) e o "Tentar de novo".
 */

let handle: WorkerHandle | undefined;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await obliterateQueues(QUEUE_NAMES);
});

afterEach(async () => {
  await handle?.stop();
  handle = undefined;
});

describe('push na fila própria (§8.1)', () => {
  useVapidKeys();

  it('o send-push entra na fila `push` (nunca na `mail`), que o worker escuta com 5 vagas', async () => {
    expect(jobDefinitions[JobName.SendPush].queue).toBe(QueueName.Push);
    expect(QUEUE_NAMES).toContain(QueueName.Push);
    expect(QUEUE_CONCURRENCY.push).toBe(5);
    // O e-mail continua na `mail`, com as mesmas vagas.
    expect(jobDefinitions[JobName.SendMail].queue).toBe(QueueName.Mail);
    expect(QUEUE_CONCURRENCY.mail).toBe(5);

    const user = await createUser({ role: RoleName.Gestor });
    await subscribeDevice(user);
    const message = { title: 'Título', body: 'Texto', url: '/painel', tag: 'teste-fila' };
    expect(await queuePushes([{ userId: user.id, message }])).toBe(1);
    expect(await getQueue(QueueName.Mail).getJobCounts('waiting', 'delayed')).toEqual({
      waiting: 0,
      delayed: 0,
    });

    // Um worker só da fila `push` (a `mail` parada, como com o SMTP preso) entrega o aviso.
    const delivered: number[] = [];
    const processors: ProcessorRegistry = {
      [JobName.SendPush]: async (data) => {
        delivered.push(data.userId);
        return { sent: 1 };
      },
    };
    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Push] });
    await vi.waitFor(() => expect(delivered).toEqual([user.id]), {
      timeout: 10_000,
      interval: 50,
    });
  });

  it('o send-push que falha conta na Saúde do sistema e volta pela fila `push` no "Tentar de novo"', async () => {
    const [failed] = await createFailedJobs([
      {
        name: JobName.SendPush,
        payload: { userId: 1, title: 't', body: 'b', url: '/painel', tag: 'x' },
        message: 'Serviço de push fora',
      },
    ]);
    const health = await readQueueHealth();
    expect(health.status).toBe('ok');
    if (health.status !== 'ok') return;
    expect(health.failedTotal).toBe(1);
    expect(health.failed[0]).toMatchObject({ queue: QueueName.Push, name: JobName.SendPush });

    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const result = await retryFailedJob(owner, {
      ref: failedJobRef(QueueName.Push, String(failed?.id)),
    });
    expect(result).toMatchObject({ queue: QueueName.Push, name: JobName.SendPush });
    expect(await getQueue(QueueName.Push).getJobState(String(failed?.id))).toBe('waiting');
  });
});
