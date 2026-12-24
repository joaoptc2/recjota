import 'server-only';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { PASSWORD_RESET_TTL_MS } from '@/server/auth/tokens';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  commercialOtpChallenges,
  passwordResetTokens,
  publishLogs,
  ReportRequestStatus,
  reportRequests,
} from '@/server/db/schema';
import type { Logger } from '@/server/lib/logger';
import { COMMERCIAL_OTP_RETENTION_DAYS } from '@/shared/rules/commercial/routines';
import {
  AUDIT_RETENTION_DAYS,
  FAILED_REPORT_REQUEST_RETENTION_DAYS,
  PUBLISH_LOG_RETENTION_DAYS,
  RETENTION_BATCH_SIZE,
  RETENTION_MAX_BATCHES,
  retentionCutoff,
} from '@/shared/rules/system-health';

/**
 * Retenção dos logs (agendador `limpar-logs`, diário às 02:50 UTC; ARQUITETURA §29):
 *
 * - `publish_logs` com mais de 90 dias (`PublishLog::prunable`, CLIENTES-074, CLIENTES-170);
 * - `activity_log` com mais de 365 dias (`config/activitylog.php`, o `activitylog:clean` do
 *   agendador `limpar-auditoria`). Decisão: no mesmo agendador diário, não no dia 2 de cada mês
 *   como no Laravel — cada execução apaga cerca de um dia de linhas, e nenhuma linha passa de
 *   365 dias (no Laravel podia chegar a ~396);
 * - `report_requests` falhos com mais de 7 dias (o expurgo opcional da §28): a lista do PDF só
 *   mostra a falha dos últimos 7 dias;
 * - pedidos de redefinição de senha vencidos (mais de 60 minutos, `password_reset_tokens`): o
 *   Laravel só os apagava no `auth:clear-resets`, que nunca foi agendado; aqui o e-mail de quem
 *   pediu e não usou não fica guardado para sempre (LGPD; a exclusão definitiva do cliente apaga
 *   os da pessoa removida na hora, §30). Uma linha por e-mail: um comando só, sem lotes;
 * - desafios de código do comercial (`commercial_otp_challenges`) com mais de 30 dias (Fase 3,
 *   A.11 e G.7; passo C8): o desafio só serve na hora do aceite ou da assinatura. Não toca em
 *   eventos nem em aceites — a prova fica no aceite, no signatário e na trilha; a FK
 *   `otp_challenge_id` deles vira nulo (`on delete set null`, permitido pelos gatilhos).
 *
 * Tudo em lotes de 1.000 linhas por comando (`DELETE … WHERE id IN (SELECT … LIMIT 1000 FOR
 * UPDATE SKIP LOCKED)`), cada um na própria transação curta: nada de trava longa nem transação
 * gigante, e duas execuções ao mesmo tempo dividem as linhas em vez de esperar uma pela outra.
 * Idempotente: rodar de novo não apaga nada além do que já passou do corte; linhas gravadas
 * durante a limpeza (agora) nunca passam do corte. O corte é o `<` do Laravel: a linha de
 * exatamente 90 (ou 365) dias fica. As contagens vão para o log.
 */

interface PrunableTable {
  table: PgTable;
  id: AnyPgColumn;
  createdAt: AnyPgColumn;
}

export interface BatchPruneOptions {
  batchSize?: number;
  maxBatches?: number;
}

/** Apaga, em lotes, as linhas com `created_at` antes de `cutoff`; devolve quantas saíram. */
async function pruneInBatches(
  target: PrunableTable,
  cutoff: Date,
  options: BatchPruneOptions = {},
  extra?: ReturnType<typeof eq>,
): Promise<{ deleted: number; batches: number; complete: boolean }> {
  const batchSize = options.batchSize ?? RETENTION_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? RETENTION_MAX_BATCHES;
  const db = getDb();
  let deleted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const condition =
      extra === undefined ? lt(target.createdAt, cutoff) : and(lt(target.createdAt, cutoff), extra);
    const batch = db
      .select({ id: target.id })
      .from(target.table)
      .where(condition)
      .orderBy(asc(target.id))
      .limit(batchSize)
      .for('update', { skipLocked: true });
    const result = await db.delete(target.table).where(inArray(target.id, batch));
    const count = result.rowCount ?? 0;
    batches += 1;
    deleted += count;
    if (count < batchSize) {
      return { deleted, batches, complete: true };
    }
  }
  return { deleted, batches, complete: false };
}

/** `publish_logs` com mais de 90 dias. */
export async function prunePublishLogsBatched(
  now: Date,
  options: BatchPruneOptions = {},
): Promise<{ deleted: number; batches: number; complete: boolean }> {
  return pruneInBatches(
    { table: publishLogs, id: publishLogs.id, createdAt: publishLogs.createdAt },
    retentionCutoff(now, PUBLISH_LOG_RETENTION_DAYS),
    options,
  );
}

/** `activity_log` com mais de 365 dias. */
export async function pruneAuditLog(
  now: Date,
  options: BatchPruneOptions = {},
): Promise<{ deleted: number; batches: number; complete: boolean }> {
  return pruneInBatches(
    { table: activityLog, id: activityLog.id, createdAt: activityLog.createdAt },
    retentionCutoff(now, AUDIT_RETENTION_DAYS),
    options,
  );
}

/** `report_requests` falhos parados há mais de 7 dias (pela última mudança, `updated_at`). */
export async function pruneFailedReportRequests(
  now: Date,
  options: BatchPruneOptions = {},
): Promise<{ deleted: number; batches: number; complete: boolean }> {
  return pruneInBatches(
    { table: reportRequests, id: reportRequests.id, createdAt: reportRequests.updatedAt },
    retentionCutoff(now, FAILED_REPORT_REQUEST_RETENTION_DAYS),
    options,
    eq(reportRequests.status, ReportRequestStatus.Failed),
  );
}

/** Desafios de código do comercial com mais de 30 dias (Fase 3, passo C8). */
export async function pruneCommercialOtpChallenges(
  now: Date,
  options: BatchPruneOptions = {},
): Promise<{ deleted: number; batches: number; complete: boolean }> {
  return pruneInBatches(
    {
      table: commercialOtpChallenges,
      id: commercialOtpChallenges.id,
      createdAt: commercialOtpChallenges.createdAt,
    },
    retentionCutoff(now, COMMERCIAL_OTP_RETENTION_DAYS),
    options,
  );
}

/** Pedidos de redefinição de senha que já não valem (o corte é a validade do token). */
export async function pruneExpiredPasswordResets(now: Date): Promise<number> {
  const deleted = await getDb()
    .delete(passwordResetTokens)
    .where(lt(passwordResetTokens.createdAt, new Date(now.getTime() - PASSWORD_RESET_TTL_MS)))
    .returning({ email: passwordResetTokens.email });
  return deleted.length;
}

export interface RetentionOutcome {
  publishLogs: number;
  auditLog: number;
  failedReportRequests: number;
  expiredPasswordResets: number;
  /** Desafios de código do comercial com mais de 30 dias (Fase 3, passo C8). */
  commercialOtpChallenges: number;
  /** Alguma tabela parou no teto de lotes (o resto sai no próximo disparo). */
  incomplete: string[];
}

/** O job `cleanup-logs` (agendador `limpar-logs`). */
export async function runLogRetention(deps: {
  now: Date;
  logger: Logger;
  batch?: BatchPruneOptions;
}): Promise<RetentionOutcome> {
  const publish = await prunePublishLogsBatched(deps.now, deps.batch);
  deps.logger.info(
    { removidos: publish.deleted, lotes: publish.batches },
    'Limpeza: log de publicação com mais de 90 dias',
  );
  const audit = await pruneAuditLog(deps.now, deps.batch);
  deps.logger.info(
    { removidos: audit.deleted, lotes: audit.batches },
    'Limpeza: auditoria com mais de 365 dias',
  );
  const requests = await pruneFailedReportRequests(deps.now, deps.batch);
  deps.logger.info(
    { removidos: requests.deleted, lotes: requests.batches },
    'Limpeza: pedidos de PDF falhos com mais de 7 dias',
  );
  const resets = await pruneExpiredPasswordResets(deps.now);
  deps.logger.info({ removidos: resets }, 'Limpeza: pedidos de redefinição de senha vencidos');
  const challenges = await pruneCommercialOtpChallenges(deps.now, deps.batch);
  deps.logger.info(
    { removidos: challenges.deleted, lotes: challenges.batches },
    'Limpeza: desafios de código do comercial com mais de 30 dias',
  );
  const incomplete = [
    publish.complete ? null : 'publish_logs',
    audit.complete ? null : 'activity_log',
    requests.complete ? null : 'report_requests',
    challenges.complete ? null : 'commercial_otp_challenges',
  ].filter((name): name is string => name !== null);
  if (incomplete.length > 0) {
    deps.logger.warn(
      { tabelas: incomplete },
      'Limpeza: o teto de lotes desta execução foi atingido; o restante sai no próximo disparo',
    );
  }
  return {
    publishLogs: publish.deleted,
    auditLog: audit.deleted,
    failedReportRequests: requests.deleted,
    expiredPasswordResets: resets,
    commercialOtpChallenges: challenges.deleted,
    incomplete,
  };
}
