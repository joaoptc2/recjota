import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { passwordResetTokens } from '@/server/db/schema';
import { getQueue, JobName, QueueName } from '@/server/jobs/queues';
import { setMailDispatcher } from '@/server/mail/send';
import {
  processPasswordResetRequest,
  requestPasswordReset,
} from '@/server/modules/users/actions/request-password-reset';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

/**
 * SEC-04 (ARQUITETURA §15): o "esqueci a senha" responde no mesmo tempo para e-mail com conta e
 * sem conta. Antes, o e-mail existente fazia mais três idas ao banco (o token) e uma ao Redis (o
 * e-mail) dentro da requisição, e o inexistente parava na primeira consulta: a diferença de tempo
 * dizia quem tinha conta. Agora os dois caminhos fazem o mesmo trabalho síncrono — validar e
 * enfileirar um `request-password-reset` — e o resto roda no worker.
 *
 * Como o `password-timing.test.ts`: medianas de várias rodadas intercaladas e uma faixa larga
 * (a mais rápida tem de chegar à metade da mais lenta), sem depender de máquina rápida. Cada
 * rodada do e-mail existente usa uma pessoa nova (sem a trava de 60 s do token, que encurtaria o
 * caminho antigo e esconderia a diferença).
 */

const ROUNDS = 21;

async function elapsed(fn: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

async function queuedRequests(): Promise<Array<{ name: string; data: unknown }>> {
  const jobs = await getQueue(QueueName.Mail).getJobs(['waiting', 'delayed', 'prioritized']);
  return jobs.map((job) => ({ name: job.name, data: job.data }));
}

describe('esqueci a senha: mesmo trabalho e mesmo tempo com e sem conta (SEC-04)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    setMailDispatcher(null);
  });

  it('a requisição só enfileira o pedido, igual nos dois caminhos: nada gravado no banco antes do worker, e o worker manda o e-mail só para quem tem conta', async () => {
    await createUser({ role: RoleName.Gestor, email: 'existe@agencia.test' });

    await requestPasswordReset({ email: ' Existe@Agencia.test ' });
    await requestPasswordReset({ email: 'ninguem@agencia.test' });

    // Nenhum token na requisição: quem procura a pessoa e grava é o worker.
    expect(await getDb().select().from(passwordResetTokens)).toHaveLength(0);
    const queued = await queuedRequests();
    expect(queued).toHaveLength(2);
    expect(queued.map((job) => job.name)).toEqual([
      JobName.RequestPasswordReset,
      JobName.RequestPasswordReset,
    ]);
    expect(queued.map((job) => job.data)).toEqual(
      expect.arrayContaining([{ email: 'existe@agencia.test' }, { email: 'ninguem@agencia.test' }]),
    );

    // O worker: só o e-mail com conta gera token e e-mail (enfileirado na fila `mail`).
    expect(await processPasswordResetRequest({ email: 'ninguem@agencia.test' })).toEqual({
      status: 'none',
    });
    expect(await processPasswordResetRequest({ email: 'existe@agencia.test' })).toEqual({
      status: 'sent',
    });
    expect(await getDb().select().from(passwordResetTokens)).toHaveLength(1);
    // Idempotente pela trava de 60 s: rodar de novo não gera outro token nem outro e-mail.
    expect(await processPasswordResetRequest({ email: 'existe@agencia.test' })).toEqual({
      status: 'throttled',
    });
    const mails = (await queuedRequests()).filter((job) => job.name === JobName.SendMail);
    expect(mails).toHaveLength(1);
  });

  it('e-mail com conta e sem conta levam tempos parecidos (medianas de várias rodadas, faixa larga)', async () => {
    const existing: string[] = [];
    for (let i = 0; i < ROUNDS + 1; i++) {
      const user = await createUser({ role: RoleName.Gestor, email: `pessoa-${i}@agencia.test` });
      existing.push(user.email);
    }
    // Aquece (conexões, filas e o caminho do zod).
    await requestPasswordReset({ email: existing[ROUNDS] ?? '' });
    await requestPasswordReset({ email: 'aquecimento@agencia.test' });

    const withAccount: number[] = [];
    const withoutAccount: number[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      withAccount.push(await elapsed(() => requestPasswordReset({ email: existing[i] ?? '' })));
      withoutAccount.push(
        await elapsed(() => requestPasswordReset({ email: `ninguem-${i}@agencia.test` })),
      );
    }
    const a = median(withAccount);
    const b = median(withoutAccount);
    expect(Math.min(a, b) / Math.max(a, b), `com conta ${a} ms, sem conta ${b} ms`).toBeGreaterThan(
      0.5,
    );
  }, 60_000);
});
