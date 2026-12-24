import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  passwordResetTokens,
  publishLogs,
  ReportRequestStatus,
  reportRequests,
} from '@/server/db/schema';
import { JobName } from '@/server/jobs/queues';
import { schedulers } from '@/server/jobs/schedulers';
import { runLogRetention } from '@/server/modules/system/retention';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createPost } from '../../helpers/factories';
import { captureLogger } from '../../helpers/log-capture';

/**
 * Retenção dos logs (agendador `limpar-logs`; `PublishLog::prunable` e `activitylog:clean` do
 * Laravel; ARQUITETURA §29): cortes exatos, lotes, teto por execução e corrida com gravações e
 * com outra limpeza. Relógio parado em 11/12/2026 02:50 UTC.
 */

const NOW = new Date('2026-12-11T02:50:00.000Z');
const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

async function seedAudit(createdAt: Date, description = 'updated') {
  const [row] = await getDb()
    .insert(activityLog)
    .values({ logName: 'Post', description, event: 'updated', createdAt, updatedAt: createdAt })
    .returning({ id: activityLog.id });
  return row?.id;
}

async function seedPublishLog(postId: number, createdAt: Date) {
  const [row] = await getDb()
    .insert(publishLogs)
    .values({ postId, stage: 'container', createdAt })
    .returning({ id: publishLogs.id });
  return row?.id;
}

async function auditIds() {
  return (
    await getDb().select({ id: activityLog.id }).from(activityLog).orderBy(asc(activityLog.id))
  ).map((row) => row.id);
}

describe('limpar-logs', () => {
  it('agendado todo dia às 02:50 UTC com o job de limpeza', () => {
    expect(schedulers.find((entry) => entry.id === 'limpar-logs')).toMatchObject({
      job: JobName.CleanupLogs,
      pattern: '50 2 * * *',
    });
  });

  it('cortes do Laravel: publish_logs com mais de 90 dias, auditoria com mais de 365 e pedidos de PDF falhos com mais de 7; a linha no limite exato fica; contagens no log (CLIENTES-074, CLIENTES-170)', async () => {
    const post = await createPost();
    const keepLog = await seedPublishLog(post.id, ago(90 * DAY));
    await seedPublishLog(post.id, ago(90 * DAY + 1_000));
    const recentLog = await seedPublishLog(post.id, ago(DAY));
    const keepAudit = await seedAudit(ago(365 * DAY));
    await seedAudit(ago(365 * DAY + 1));
    await seedAudit(ago(400 * DAY));
    const recentAudit = await seedAudit(ago(100 * DAY));
    const client = await createClient();
    const requests = await getDb()
      .insert(reportRequests)
      .values([
        {
          clientId: client.id,
          periodStart: '2026-01-01',
          status: ReportRequestStatus.Failed,
          createdAt: ago(9 * DAY),
          updatedAt: ago(8 * DAY),
        },
        {
          clientId: client.id,
          periodStart: '2026-02-01',
          status: ReportRequestStatus.Failed,
          createdAt: ago(9 * DAY),
          updatedAt: ago(7 * DAY),
        },
        {
          clientId: client.id,
          periodStart: '2026-03-01',
          status: ReportRequestStatus.Pending,
          createdAt: ago(30 * DAY),
          updatedAt: ago(30 * DAY),
        },
      ])
      .returning({ id: reportRequests.id, period: reportRequests.periodStart });
    const log = captureLogger();

    const outcome = await runLogRetention({ now: NOW, logger: log.logger });
    expect(outcome).toEqual({
      publishLogs: 1,
      auditLog: 2,
      failedReportRequests: 1,
      expiredPasswordResets: 0,
      commercialOtpChallenges: 0,
      incomplete: [],
    });
    const logs = await getDb().select({ id: publishLogs.id }).from(publishLogs);
    expect(logs.map((row) => row.id).sort()).toEqual([keepLog, recentLog].sort());
    expect(await auditIds()).toEqual([keepAudit, recentAudit]);
    const left = await getDb()
      .select({ period: reportRequests.periodStart })
      .from(reportRequests)
      .orderBy(asc(reportRequests.periodStart));
    expect(left.map((row) => row.period)).toEqual(['2026-02-01', '2026-03-01']);
    expect(requests).toHaveLength(3);
    expect(log.withMessage('Limpeza: log de publicação com mais de 90 dias')[0]).toMatchObject({
      removidos: 1,
    });
    expect(log.withMessage('Limpeza: auditoria com mais de 365 dias')[0]).toMatchObject({
      removidos: 2,
    });
    expect(log.withMessage('Limpeza: pedidos de PDF falhos com mais de 7 dias')[0]).toMatchObject({
      removidos: 1,
    });

    // Idempotente: rodar de novo não apaga mais nada.
    expect(await runLogRetention({ now: NOW, logger: log.logger })).toEqual({
      publishLogs: 0,
      auditLog: 0,
      failedReportRequests: 0,
      expiredPasswordResets: 0,
      commercialOtpChallenges: 0,
      incomplete: [],
    });
  });

  it('pedidos de redefinição de senha vencidos (mais de 60 minutos) saem; o ainda válido e o do limite exato ficam; contagem no log', async () => {
    const MINUTE = 60_000;
    await getDb()
      .insert(passwordResetTokens)
      .values([
        { email: 'vencido@exemplo.test', token: 'hash-vencido', createdAt: ago(61 * MINUTE) },
        { email: 'antigo@exemplo.test', token: 'hash-antigo', createdAt: ago(40 * DAY) },
        { email: 'limite@exemplo.test', token: 'hash-limite', createdAt: ago(60 * MINUTE) },
        { email: 'valido@exemplo.test', token: 'hash-valido', createdAt: ago(5 * MINUTE) },
      ]);
    const log = captureLogger();

    const outcome = await runLogRetention({ now: NOW, logger: log.logger });

    expect(outcome.expiredPasswordResets).toBe(2);
    const left = await getDb()
      .select({ email: passwordResetTokens.email })
      .from(passwordResetTokens)
      .orderBy(asc(passwordResetTokens.email));
    expect(left.map((row) => row.email)).toEqual(['limite@exemplo.test', 'valido@exemplo.test']);
    expect(log.withMessage('Limpeza: pedidos de redefinição de senha vencidos')[0]).toMatchObject({
      removidos: 2,
    });
  });

  it('apaga em lotes; com o teto de lotes atingido, o resto sai na execução seguinte e o log avisa', async () => {
    for (let i = 0; i < 25; i += 1) {
      await seedAudit(ago(400 * DAY + i * 1_000));
    }
    const kept = await seedAudit(ago(DAY));
    const log = captureLogger();
    const first = await runLogRetention({
      now: NOW,
      logger: log.logger,
      batch: { batchSize: 10, maxBatches: 2 },
    });
    expect(first.auditLog).toBe(20);
    expect(first.incomplete).toEqual(['activity_log']);
    expect(log.withMessage('Limpeza: auditoria com mais de 365 dias')[0]).toMatchObject({
      removidos: 20,
      lotes: 2,
    });
    expect(
      log.withMessage(
        'Limpeza: o teto de lotes desta execução foi atingido; o restante sai no próximo disparo',
      )[0],
    ).toMatchObject({ tabelas: ['activity_log'] });

    const second = await runLogRetention({
      now: NOW,
      logger: log.logger,
      batch: { batchSize: 10, maxBatches: 2 },
    });
    expect(second).toMatchObject({ auditLog: 5, incomplete: [] });
    expect(await auditIds()).toEqual([kept]);
  });

  it('duas limpezas ao mesmo tempo dividem as linhas (SKIP LOCKED) sem erro, e o que é gravado durante a limpeza fica', async () => {
    for (let i = 0; i < 60; i += 1) {
      await seedAudit(ago(370 * DAY + i * 1_000));
    }
    const log = captureLogger();
    const writes = Array.from({ length: 20 }, (_, i) => seedAudit(new Date(), `nova ${i}`));
    const results = await Promise.allSettled([
      runLogRetention({ now: NOW, logger: log.logger, batch: { batchSize: 7 } }),
      runLogRetention({ now: NOW, logger: log.logger, batch: { batchSize: 7 } }),
      ...writes,
    ]);
    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    const [a, b] = results as PromiseFulfilledResult<{ auditLog: number }>[];
    expect((a?.value.auditLog ?? 0) + (b?.value.auditLog ?? 0)).toBe(60);
    const left = await getDb()
      .select({ description: activityLog.description })
      .from(activityLog)
      .where(eq(activityLog.logName, 'Post'));
    expect(left).toHaveLength(20);
    expect(left.every((row) => row.description.startsWith('nova '))).toBe(true);
  });
});
