import 'server-only';
import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { clients, financeRecurrences, systemHeartbeats } from '@/server/db/schema';
import type { Logger } from '@/server/lib/logger';
import {
  restoreInvalidMessage,
  restoreListState,
  restorePendingMessage,
} from '@/server/modules/publishing/restore-list';
import { withTryAdvisoryLock } from '@/server/modules/publishing/step-lock';
import { FinanceEventSource, FinanceRecurrenceStatus } from '@/shared/enums';
import {
  countIssuesByKind,
  FINANCE_DAILY_BATCH,
  FINANCE_DAILY_LOCK_KEY,
  FINANCE_HEARTBEAT_NAME,
  type FinanceDailyCounts,
  type FinanceDailyStatus,
  financeDailyStatus,
  financeDailySummary,
  financeDailyToday,
} from '@/shared/rules/finance-daily';
import { checkFinanceIntegrity } from './check';
import { financeActor } from './events';
import { findUnmaterializedQuotes, materializeReleasedQuote } from './from-quote';
import { generateRecurrenceEntries } from './generator';
import { sendRecurrenceAlerts } from './recurrence-alerts';

/**
 * Rotina diária do financeiro (ESPEC-FASES-2-4, A.11 e H.8; passo F4-5): o agendador
 * `financeiro-diario` (09:17 UTC = 06:17 em Recife), job `run-finance-daily` na fila `default`, e o
 * `cli finance:daily`, com a **mesma trava** (advisory lock de sessão `finance-daily`: uma passada por
 * vez; a segunda sai sem fazer nada). Passos, na ordem de H.8:
 *
 * 1. **pula** enquanto a lista do `posts:before-restore` estiver pendente ou ilegível (o banco pode
 *    ter voltado sem o `posts:after-restore`), com o motivo no log, sem tocar no batimento (a Saúde
 *    passa a dizer "não roda desde …", que é o que está acontecendo);
 * 2. gera os meses dos fees ativos (`generateRecurrenceEntries`, um fee por transação,
 *    `FOR UPDATE SKIP LOCKED`; o que um caso de uso segura agora fica para amanhã);
 * 3. avisos de reajuste e de fim 30 dias antes (`sendRecurrenceAlerts`, reivindicados uma vez só);
 * 4. rede de segurança da materialização do comercial (F4-8): os orçamentos liberados, de cliente
 *    ativo, que ficaram sem título ou sem fee (`findUnmaterializedQuotes` →
 *    `materializeReleasedQuote`, um orçamento por transação, `SKIP LOCKED`);
 * 5. `checkFinanceIntegrity`: divergência vira log `error` (só tipos, contagens e ULIDs) e a
 *    situação `divergencia` do batimento;
 * 6. batimento `financeiro` em `system_heartbeats` (hora, duração, situação e o resumo só com
 *    contagens), que a linha "Rotina do financeiro" da Saúde lê (passo F4-9).
 *
 * "Hoje" é o dia de Recife no instante da execução (`agencyToday`, A.8). O resultado guardado no job
 * tem só contagens (`withoutClientText` do contrato das rotinas): nome de cliente nunca sai daqui.
 */

export type FinanceDailyResult =
  | { ran: false; suspended: 'pending' | 'invalid' }
  | { ran: false; busy: true }
  | ({
      ran: true;
      today: string;
      status: FinanceDailyStatus;
      durationMs: number;
      summary: string;
    } & FinanceDailyCounts);

export interface FinanceDailyOptions {
  now?: Date;
  logger: Logger;
  /** De onde veio a execução (o histórico das parcelas geradas diz `rotina` ou `cli`). */
  source?: typeof FinanceEventSource.Rotina | typeof FinanceEventSource.Cli;
}

/** O motivo da parada (a lista do `posts:before-restore`), ou `null` para seguir. */
async function restoreSuspension(logger: Logger): Promise<'pending' | 'invalid' | null> {
  const state = await restoreListState();
  if (state.kind === 'none') {
    return null;
  }
  const why =
    state.kind === 'pending' ? restorePendingMessage(state.list) : restoreInvalidMessage();
  logger.warn(
    state.kind === 'pending'
      ? { rotina: 'financeiro-diario', ponto: state.list.pointLabel }
      : { rotina: 'financeiro-diario' },
    `Rotina do financeiro parada (fees, avisos e conferência esperam). ${why}`,
  );
  return state.kind;
}

/** Passo 2: as parcelas dos fees ativos cuja janela já alcança o cursor. */
async function generateDueRecurrences(
  today: string,
  source: FinanceEventSource,
  logger: Logger,
): Promise<Pick<FinanceDailyCounts, 'generated' | 'recurrences' | 'locked' | 'failed'>> {
  const horizon = sql`(date_trunc('month', ${today}::date) + make_interval(months => ${financeRecurrences.monthsAhead}::int))::date`;
  const candidates = await getDb()
    .select({ id: financeRecurrences.id, ulid: financeRecurrences.ulid })
    .from(financeRecurrences)
    .innerJoin(clients, and(eq(clients.id, financeRecurrences.clientId), isNull(clients.deletedAt)))
    .where(
      and(
        tenantScope(systemContext(), financeRecurrences.clientId),
        eq(financeRecurrences.status, FinanceRecurrenceStatus.Active),
        lte(financeRecurrences.nextCompetence, horizon),
        or(
          isNull(financeRecurrences.endsOn),
          lte(financeRecurrences.nextCompetence, financeRecurrences.endsOn),
        ),
      ),
    )
    .orderBy(asc(financeRecurrences.id))
    .limit(FINANCE_DAILY_BATCH);
  const counts = { generated: 0, recurrences: 0, locked: 0, failed: 0 };
  const actor = financeActor(systemContext(), source);
  for (const candidate of candidates) {
    try {
      const result = await withTransaction((tx) =>
        generateRecurrenceEntries(tx, candidate.id, today, {
          actor,
          createdBy: null,
          skipLocked: true,
        }),
      );
      if (result.status === 'locked') {
        counts.locked += 1;
      } else if (result.status === 'done' && result.entries.length > 0) {
        counts.generated += result.entries.length;
        counts.recurrences += 1;
      }
    } catch (error) {
      counts.failed += 1;
      logger.warn(
        { err: error, recurrence_ulid: candidate.ulid },
        'Rotina do financeiro: um fee ficou para a próxima execução',
      );
    }
  }
  return counts;
}

/**
 * Passo 4 (F4-8): a rede de segurança. O gancho do aceite, da assinatura e da conversão já cria a
 * cobrança na mesma transação; aqui só entra o que escapou (a materialização falhou e voltou ao
 * ponto de salvamento, ou o orçamento foi liberado antes do F4-8). Um orçamento por transação; o
 * que outra transação segura agora fica para amanhã.
 */
async function materializeMissedQuotes(
  source: FinanceEventSource,
  logger: Logger,
): Promise<{ materialized: number; locked: number; failed: number }> {
  const counts = { materialized: 0, locked: 0, failed: 0 };
  const actor = financeActor(systemContext(), source);
  for (const candidate of await findUnmaterializedQuotes(getDb(), FINANCE_DAILY_BATCH)) {
    try {
      const result = await withTransaction((tx) =>
        materializeReleasedQuote(tx, candidate.id, { actor, skipLocked: true }),
      );
      if (result.status === 'skipped' && result.reason === 'locked') {
        counts.locked += 1;
      } else if (
        result.status === 'done' &&
        (result.entries.length > 0 || result.recurrenceCreated)
      ) {
        counts.materialized += 1;
      }
    } catch (error) {
      counts.failed += 1;
      logger.warn(
        { err: error, quote_ulid: candidate.ulid },
        'Rotina do financeiro: a cobrança de um orçamento liberado ficou para a próxima execução',
      );
    }
  }
  return counts;
}

/** Passo 6: grava o batimento `financeiro` (nunca anda para trás). */
async function recordFinanceHeartbeat(
  now: Date,
  durationMs: number,
  status: FinanceDailyStatus,
  message: string,
): Promise<void> {
  const values = {
    lastRunAt: now,
    lastDurationMs: durationMs,
    lastStatus: status,
    lastMessage: message,
  };
  await getDb()
    .insert(systemHeartbeats)
    .values({ name: FINANCE_HEARTBEAT_NAME, ...values })
    .onConflictDoUpdate({
      target: systemHeartbeats.name,
      set: { ...values, updatedAt: sql`now()` },
      setWhere: sql`${systemHeartbeats.lastRunAt} is null or ${systemHeartbeats.lastRunAt} <= excluded.last_run_at`,
    });
}

async function runSteps(
  now: Date,
  source: FinanceEventSource,
  logger: Logger,
): Promise<Extract<FinanceDailyResult, { ran: true }>> {
  const startedAt = Date.now();
  const today = financeDailyToday(now);
  const generation = await generateDueRecurrences(today, source, logger);
  const alerts = await sendRecurrenceAlerts({ today, logger });
  const safetyNet = await materializeMissedQuotes(source, logger);
  const check = await checkFinanceIntegrity(getDb());
  if (!check.ok) {
    logger.error(
      {
        divergencias: check.total,
        tipos: countIssuesByKind(check.issues),
        titulos: check.issues.flatMap((issue) => issue.entryUlid ?? []).slice(0, 50),
        anos: check.issues.flatMap((issue) => issue.year ?? []),
      },
      'Conferência do financeiro achou divergências. Rode "cli finance:check" para ver quais.',
    );
  }
  const counts: FinanceDailyCounts = {
    ...generation,
    failed: generation.failed + alerts.failed + safetyNet.failed,
    locked: generation.locked + safetyNet.locked,
    adjustmentAlerts: alerts.adjustment,
    endAlerts: alerts.end,
    issues: check.total,
    materialized: safetyNet.materialized,
  };
  const status = financeDailyStatus(counts);
  const summary = financeDailySummary(counts);
  const durationMs = Date.now() - startedAt;
  await recordFinanceHeartbeat(now, durationMs, status, summary);
  const result = { ran: true as const, today, status, durationMs, summary, ...counts };
  logger.info(
    {
      today,
      status,
      generated: counts.generated,
      recurrences: counts.recurrences,
      locked: counts.locked,
      failed: counts.failed,
      adjustmentAlerts: counts.adjustmentAlerts,
      endAlerts: counts.endAlerts,
      issues: counts.issues,
      materialized: counts.materialized,
    },
    'Rotina do financeiro concluída',
  );
  return result;
}

export async function runFinanceDaily(options: FinanceDailyOptions): Promise<FinanceDailyResult> {
  const now = options.now ?? new Date();
  const source = options.source ?? FinanceEventSource.Rotina;
  const suspended = await restoreSuspension(options.logger);
  if (suspended !== null) {
    return { ran: false, suspended };
  }
  const locked = await withTryAdvisoryLock(FINANCE_DAILY_LOCK_KEY, () =>
    runSteps(now, source, options.logger),
  );
  if (!locked.acquired) {
    options.logger.info(
      { rotina: 'financeiro-diario' },
      'Rotina do financeiro já está rodando em outra execução: esta saiu sem fazer nada',
    );
    return { ran: false, busy: true };
  }
  return locked.value;
}
