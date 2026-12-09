import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSession } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { pushSubscriptions, sessions } from '@/server/db/schema';
import { getQueue, JobName, parseJobPayload, QueueName } from '@/server/jobs/queues';
import { schedulers, syncSchedulers } from '@/server/jobs/schedulers';
import { createLogger } from '@/server/lib/logger';
import { RoleName } from '@/shared/enums';
import { processors } from '@/worker/processors';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { subscribeDevice, useVapidKeys } from '../../helpers/push';

/**
 * Limpeza das sessões vencidas (pendência da Fase A): `purgeExpiredSessions`
 * existia sem nada que a chamasse. Agora é o agendamento diário
 * `limpar-sessoes` do worker; com a sessão saem, em cascata, as inscrições
 * de avisos presas a ela (seção 23).
 */

const DAY = 24 * 60 * 60 * 1000;
const log = createLogger({ component: 'teste' });

describe('agendamento "limpar-sessoes"', () => {
  useVapidKeys();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('está na lista do worker, diário em UTC, com o processador registrado e sincronizado no Redis', async () => {
    const definition = schedulers.find((item) => item.id === 'limpar-sessoes');
    expect(definition).toMatchObject({
      job: JobName.PurgeExpiredSessions,
      pattern: '40 2 * * *',
      payload: {},
    });
    expect(parseJobPayload(JobName.PurgeExpiredSessions, {})).toEqual({});
    expect(() => parseJobPayload(JobName.PurgeExpiredSessions, { x: 1 })).toThrow();
    expect(processors[JobName.PurgeExpiredSessions]).toBeTypeOf('function');
    await syncSchedulers();
    const registered = await getQueue(QueueName.Default).getJobSchedulers();
    expect(registered.find((item) => item.key === 'limpar-sessoes')).toMatchObject({
      pattern: '40 2 * * *',
      tz: 'UTC',
    });
  });

  it('o job apaga só as vencidas, leva junto as inscrições delas e é idempotente', async () => {
    const user = await createUser({ role: RoleName.ClientAdmin });
    const expired = await createSession(user.id, {});
    const alive = await createSession(user.id, {});
    const oldDevice = await subscribeDevice(user, undefined, { session: expired });
    const currentDevice = await subscribeDevice(user, undefined, { session: alive });
    // A pessoa nunca mais voltou naquele aparelho: a sessão venceu há um dia.
    await getDb()
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - DAY) })
      .where(eq(sessions.id, expired.session.id));

    const run = processors[JobName.PurgeExpiredSessions];
    if (run === undefined) throw new Error('sem processador');
    // biome-ignore lint/suspicious/noExplicitAny: o contexto do job não é usado aqui
    const context = { job: {} as any, logger: log };
    expect(await run({}, context)).toEqual({ removed: 1 });
    expect(await run({}, context)).toEqual({ removed: 0 });

    const left = await getDb().select().from(sessions).where(eq(sessions.userId, user.id));
    expect(left.map((row) => row.id)).toEqual([alive.session.id]);
    const devices = await getDb()
      .select({ endpoint: pushSubscriptions.endpoint })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, user.id));
    expect(devices).toEqual([{ endpoint: currentDevice.device.endpoint }]);
    expect(devices).not.toContainEqual({ endpoint: oldDevice.device.endpoint });
  });
});
