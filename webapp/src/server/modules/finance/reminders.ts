import 'server-only';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import {
  clients,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
} from '@/server/db/schema';
import type { Logger } from '@/server/lib/logger';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import {
  restoreInvalidMessage,
  restoreListState,
  restorePendingMessage,
} from '@/server/modules/publishing/restore-list';
import {
  FinanceChargeChannel,
  FinanceChargeLinkRevokedReason,
  FinanceCollectionKind,
  FinanceCollectionOutcome,
  FinanceDirection,
  FinanceEntryStatus,
} from '@/shared/enums';
import { agencyToday } from '@/shared/rules/agency-time';
import {
  chargeLinkExpiresOn,
  collectibleBalance,
  type DueFinanceReminder,
  dueFinanceReminder,
  financeReminderSkip,
} from '@/shared/rules/finance';
import {
  FINANCE_REMINDERS_BATCH,
  FINANCE_REMINDERS_SCHEDULER_ID,
  reminderDueWindow,
} from '@/shared/rules/finance-charge';
import { insertChargeLink, revokeValidChargeLinks } from './charge-links';
import type { FinanceEntryRow } from './records';
import { getFinanceSettings } from './settings';

/**
 * Régua de cobrança (ESPEC-FASES-2-4, A.11 e H.8; decisão F-D20; passo F4-6): o agendador
 * `lembrar-cobrancas` (`10 12 * * *` UTC = 09:10 em Recife), job `dispatch-finance-reminders` na
 * fila `default` (o envio vai para a `mail`). Estágios −3, 0, +3 e +10 dias do vencimento
 * (os ligados em Configurações › Financeiro), com 2 dias de atraso aceito: uma fila parada não
 * manda lembrete velho nem dois de uma vez.
 *
 * Passos, no padrão das rotinas (A.11):
 *
 * 1. **pula** enquanto a lista do `posts:before-restore` estiver pendente ou ilegível (a rotina
 *    reemite links: o banco pode ter voltado sem o `posts:after-restore`), com o motivo no log;
 * 2. régua desligada nas configurações → nada;
 * 3. candidatos sem trava: a receber `open`, cliente ativo (não arquivado), perfil com e-mail e
 *    lembretes ligados, título sem pausa e fora da pausa por data, vencimento na janela em que
 *    algum estágio pode estar devido hoje (`reminderDueWindow`);
 * 4. por título, uma transação: `FOR UPDATE SKIP LOCKED` (o que um caso de uso segura agora fica
 *    para a próxima), confere tudo de novo com o título travado (inclusive os estágios já
 *    mandados para este vencimento), revoga **só o link de lembrete** anterior do título, emite o
 *    link novo (`channel = 'reminder'`) e reivindica o estágio com
 *    `INSERT INTO finance_collection_events … ON CONFLICT DO NOTHING RETURNING` (índice único
 *    `entry_id + offset_days + stage_due_on` do `reminder_email`) — na ordem global título → link →
 *    evento de cobrança;
 * 5. o e-mail `finance-charge-reminder` (com `clientUlid`, `entryUlid` e `linkUlid`) sai pelo
 *    `MailOutbox` depois do commit; não entrou na fila → o registro vira `not_queued` ("Não
 *    enviado" no histórico; o estágio não volta: a agência cobra pela folha **Cobrar**). O
 *    `processSendMail` relê título e link antes de entregar (`staleChargeMail`): quem pagou entre
 *    as 09:10 e o envio não recebe.
 *
 * O resultado guardado no job tem **só contagens** (`withoutClientText`): nome de cliente, e-mail,
 * valor e link nunca saem daqui; o log leva ULIDs.
 */

export interface FinanceRemindersCounts {
  /** Títulos na janela de hoje (antes da conferência de cada um). */
  candidates: number;
  /** Lembretes que entraram na fila de e-mail. */
  queued: number;
  /** Reivindicados, mas o e-mail não entrou na fila (Redis fora): "Não enviado" no histórico. */
  notQueued: number;
  /** Nenhum estágio devido agora (já mandado, ainda não começou ou atraso maior que o aceito). */
  notDue: number;
  /** Saíram da régua na conferência com o título travado (pago, pausado, sem e-mail…). */
  skipped: number;
  /** Seguros por outra transação agora (ficam para a próxima execução). */
  locked: number;
  /** Outra execução reivindicou o mesmo estágio antes. */
  alreadyClaimed: number;
  /** Erro só desse título (o log diz qual); os outros seguem. */
  failed: number;
}

export type FinanceRemindersResult =
  | { ran: false; suspended: 'pending' | 'invalid' }
  | ({ ran: true; today: string; enabled: boolean } & FinanceRemindersCounts);

export interface FinanceRemindersOptions {
  now?: Date;
  logger: Logger;
}

function emptyCounts(): FinanceRemindersCounts {
  return {
    candidates: 0,
    queued: 0,
    notQueued: 0,
    notDue: 0,
    skipped: 0,
    locked: 0,
    alreadyClaimed: 0,
    failed: 0,
  };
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
      ? { rotina: FINANCE_REMINDERS_SCHEDULER_ID, ponto: state.list.pointLabel }
      : { rotina: FINANCE_REMINDERS_SCHEDULER_ID },
    `Lembretes de cobrança parados (nenhum link é emitido). ${why}`,
  );
  return state.kind;
}

interface ReminderCandidate {
  id: number;
  ulid: string;
  dueOn: string;
}

async function reminderCandidates(
  today: string,
  window: { from: string; to: string },
): Promise<ReminderCandidate[]> {
  return getDb()
    .select({ id: financeEntries.id, ulid: financeEntries.ulid, dueOn: financeEntries.dueOn })
    .from(financeEntries)
    .innerJoin(clients, and(eq(clients.id, financeEntries.clientId), isNull(clients.deletedAt)))
    .innerJoin(
      financeClientProfiles,
      and(
        eq(financeClientProfiles.clientId, financeEntries.clientId),
        eq(financeClientProfiles.remindersEnabled, true),
        isNotNull(financeClientProfiles.contactEmail),
        ne(financeClientProfiles.contactEmail, ''),
      ),
    )
    .where(
      and(
        tenantScope(systemContext(), financeEntries.clientId),
        eq(financeEntries.direction, FinanceDirection.Receivable),
        eq(financeEntries.status, FinanceEntryStatus.Open),
        eq(financeEntries.remindersPaused, false),
        or(
          isNull(financeEntries.remindersSnoozedUntil),
          lt(financeEntries.remindersSnoozedUntil, today),
        ),
        gte(financeEntries.dueOn, window.from),
        lte(financeEntries.dueOn, window.to),
      ),
    )
    .orderBy(asc(financeEntries.dueOn), asc(financeEntries.id))
    .limit(FINANCE_REMINDERS_BATCH);
}

/** Os estágios já reivindicados de cada título, por vencimento (mudar o vencimento reabre a régua). */
async function sentOffsetsOf(
  db: DbOrTx,
  entryIds: readonly number[],
): Promise<Map<number, { offsetDays: number; stageDueOn: string }[]>> {
  const sent = new Map<number, { offsetDays: number; stageDueOn: string }[]>();
  if (entryIds.length === 0) {
    return sent;
  }
  const rows = await db
    .select({
      entryId: financeCollectionEvents.entryId,
      offsetDays: financeCollectionEvents.offsetDays,
      stageDueOn: financeCollectionEvents.stageDueOn,
    })
    .from(financeCollectionEvents)
    .where(
      and(
        eq(financeCollectionEvents.kind, FinanceCollectionKind.ReminderEmail),
        inArray(financeCollectionEvents.entryId, [...entryIds]),
      ),
    );
  for (const row of rows) {
    if (row.offsetDays === null || row.stageDueOn === null) {
      continue;
    }
    const list = sent.get(row.entryId) ?? [];
    list.push({ offsetDays: row.offsetDays, stageDueOn: row.stageDueOn });
    sent.set(row.entryId, list);
  }
  return sent;
}

function offsetsFor(
  sent: readonly { offsetDays: number; stageDueOn: string }[] | undefined,
  dueOn: string,
): number[] {
  return (sent ?? []).filter((row) => row.stageDueOn === dueOn).map((row) => row.offsetDays);
}

/** A reivindicação perdeu para outra execução: desfaz o link emitido nesta transação. */
class StageAlreadyClaimed extends Error {}

type ReminderOutcome =
  | { kind: 'locked' | 'skipped' | 'not_due' }
  | { kind: 'claimed'; eventId: number; outbox: MailOutbox; entryUlid: string; linkUlid: string };

async function claimReminder(
  candidate: ReminderCandidate,
  now: Date,
  offsets: readonly number[],
): Promise<ReminderOutcome> {
  return withTransaction(async (tx) => {
    const [entry] = await tx
      .select()
      .from(financeEntries)
      .where(eq(financeEntries.id, candidate.id))
      .for('update', { skipLocked: true })
      .limit(1);
    if (entry === undefined) {
      return { kind: 'locked' };
    }
    if (entry.clientId === null) {
      return { kind: 'skipped' };
    }
    const [client] = await tx
      .select({
        ulid: clients.ulid,
        name: clients.name,
        deletedAt: clients.deletedAt,
        contactName: financeClientProfiles.contactName,
        contactEmail: financeClientProfiles.contactEmail,
        profileRemindersEnabled: financeClientProfiles.remindersEnabled,
      })
      .from(clients)
      .leftJoin(financeClientProfiles, eq(financeClientProfiles.clientId, clients.id))
      .where(eq(clients.id, entry.clientId))
      .limit(1);
    const today = agencyToday(now);
    const skip = financeReminderSkip({
      direction: entry.direction,
      status: entry.status,
      clientActive: client !== undefined && client.deletedAt === null,
      remindersEnabled: true,
      contactEmail: client?.contactEmail ?? null,
      profileRemindersEnabled: client?.profileRemindersEnabled ?? false,
      remindersPaused: entry.remindersPaused,
      snoozedUntil: entry.remindersSnoozedUntil,
      today,
    });
    const balance = collectibleBalance({
      status: entry.status,
      amountCents: Number(entry.amountCents),
      paidCents: Number(entry.paidCents),
    });
    if (skip !== null || balance === null || client === undefined || client.contactEmail === null) {
      return { kind: 'skipped' };
    }
    // Com o título travado: os estágios já mandados para o vencimento de agora (ele pode ter
    // mudado depois da lista de candidatos).
    const sent = await sentOffsetsOf(tx, [entry.id]);
    const due: DueFinanceReminder | null = dueFinanceReminder({
      now,
      dueOn: entry.dueOn,
      offsets,
      sentOffsets: offsetsFor(sent.get(entry.id), entry.dueOn),
    });
    if (due === null) {
      return { kind: 'not_due' };
    }
    // Título → link → evento de cobrança (a ordem global das travas).
    await revokeValidChargeLinks(tx, {
      entryId: entry.id,
      channel: FinanceChargeChannel.Reminder,
      reason: FinanceChargeLinkRevokedReason.Reissued,
      revokedBy: null,
      now,
    });
    const issued = await insertChargeLink(tx, {
      entry: entry as FinanceEntryRow,
      channel: FinanceChargeChannel.Reminder,
      createdBy: null,
      now,
    });
    const [claimed] = await tx
      .insert(financeCollectionEvents)
      .values({
        entryId: entry.id,
        clientId: entry.clientId,
        kind: FinanceCollectionKind.ReminderEmail,
        offsetDays: due.offsetDays,
        stageDueOn: due.stageDueOn,
        outcome: FinanceCollectionOutcome.Queued,
        chargeLinkId: issued.link.id,
      })
      .onConflictDoNothing()
      .returning({ id: financeCollectionEvents.id });
    if (claimed === undefined) {
      throw new StageAlreadyClaimed();
    }
    const outbox = new MailOutbox();
    outbox.add(
      'finance-charge-reminder',
      client.contactEmail,
      {
        recipientName: client.contactName,
        clientName: client.name,
        code: entry.code ?? '',
        description: entry.description,
        balanceCents: balance,
        dueOn: entry.dueOn,
        linkExpiresOn: chargeLinkExpiresOn(entry.dueOn, today),
        payUrl: issued.url,
        entryUlid: entry.ulid,
        linkUlid: issued.link.ulid,
        offsetDays: due.offsetDays,
      },
      { clientUlid: client.ulid },
    );
    return {
      kind: 'claimed',
      eventId: claimed.id,
      outbox,
      entryUlid: entry.ulid,
      linkUlid: issued.link.ulid,
    };
  });
}

async function remindOne(
  candidate: ReminderCandidate,
  now: Date,
  offsets: readonly number[],
  counts: FinanceRemindersCounts,
  logger: Logger,
): Promise<void> {
  let outcome: ReminderOutcome;
  try {
    outcome = await claimReminder(candidate, now, offsets);
  } catch (error) {
    if (error instanceof StageAlreadyClaimed) {
      counts.alreadyClaimed += 1;
      return;
    }
    counts.failed += 1;
    logger.error(
      { err: error, rotina: FINANCE_REMINDERS_SCHEDULER_ID, entry_ulid: candidate.ulid },
      'Lembrete de cobrança não reivindicado (erro só deste título; fica para a próxima execução)',
    );
    return;
  }
  if (outcome.kind !== 'claimed') {
    if (outcome.kind === 'locked') {
      counts.locked += 1;
    } else if (outcome.kind === 'skipped') {
      counts.skipped += 1;
    } else {
      counts.notDue += 1;
    }
    return;
  }
  const flushed = await outcome.outbox.flush();
  if (flushed.mails.queued > 0) {
    counts.queued += 1;
    return;
  }
  counts.notQueued += 1;
  try {
    await getDb()
      .update(financeCollectionEvents)
      .set({ outcome: FinanceCollectionOutcome.NotQueued })
      .where(eq(financeCollectionEvents.id, outcome.eventId));
  } catch (error) {
    logger.error(
      { err: error, entry_ulid: outcome.entryUlid },
      'Não foi possível marcar o lembrete como não enviado',
    );
  }
  logger.warn(
    {
      rotina: FINANCE_REMINDERS_SCHEDULER_ID,
      entry_ulid: outcome.entryUlid,
      link_ulid: outcome.linkUlid,
    },
    'Lembrete de cobrança não entrou na fila de e-mail (marcado como não enviado)',
  );
}

export async function dispatchFinanceReminders(
  options: FinanceRemindersOptions,
): Promise<FinanceRemindersResult> {
  const now = options.now ?? new Date();
  const suspended = await restoreSuspension(options.logger);
  if (suspended !== null) {
    return { ran: false, suspended };
  }
  const today = agencyToday(now);
  const counts = emptyCounts();
  const settings = await getFinanceSettings();
  if (!settings.reminders.enabled) {
    options.logger.info(
      { rotina: FINANCE_REMINDERS_SCHEDULER_ID },
      'Lembretes de cobrança desligados nas configurações: nada a enviar',
    );
    return { ran: true, today, enabled: false, ...counts };
  }
  const offsets = settings.reminders.offsets;
  const window = reminderDueWindow(today, offsets);
  if (window === null) {
    return { ran: true, today, enabled: true, ...counts };
  }
  const candidates = await reminderCandidates(today, window);
  counts.candidates = candidates.length;
  const sent = await sentOffsetsOf(
    getDb(),
    candidates.map((candidate) => candidate.id),
  );
  for (const candidate of candidates) {
    const due = dueFinanceReminder({
      now,
      dueOn: candidate.dueOn,
      offsets,
      sentOffsets: offsetsFor(sent.get(candidate.id), candidate.dueOn),
    });
    if (due === null) {
      counts.notDue += 1;
      continue;
    }
    await remindOne(candidate, now, offsets, counts, options.logger);
  }
  options.logger.info(
    { rotina: FINANCE_REMINDERS_SCHEDULER_ID, today, ...counts },
    'Lembretes de cobrança concluídos',
  );
  return { ran: true, today, enabled: true, ...counts };
}
