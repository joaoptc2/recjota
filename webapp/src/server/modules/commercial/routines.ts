import 'server-only';
import { and, asc, eq, gt, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  commercialLinks,
  contractSigners,
  contracts,
  contractVersions,
  NotificationType,
  quotes,
  quoteVersions,
  systemHeartbeats,
} from '@/server/db/schema';
import type { Logger } from '@/server/lib/logger';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import {
  restoreInvalidMessage,
  restoreListState,
  restorePendingMessage,
} from '@/server/modules/publishing/restore-list';
import {
  CommercialActorKind,
  CommercialEventType,
  CommercialLinkPurpose,
  CommercialLinkRevokedReason,
  ContractStatus,
  ContractVersionStatus,
  QuoteStatus,
  QuoteVersionStatus,
  SignerParty,
  SignerStatus,
} from '@/shared/enums';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import {
  COMMERCIAL_REMINDER_CATCH_UP_DAYS,
  COMMERCIAL_ROUTINE_BATCH,
  CONTRACT_REMINDER_STAGES,
  EXPIRE_QUOTES_HEARTBEAT_NAME,
  QUOTE_REMINDER_STAGES,
  quoteExpiringStage,
  REMIND_COMMERCIAL_HEARTBEAT_NAME,
} from '@/shared/rules/commercial/routines';
import { quoteLinkExpiresAt } from '@/shared/rules/commercial/validity';
import { maskEmail } from '@/shared/rules/evidence';
import { dueReminderStage } from '@/shared/rules/reminders';
import { lockVersionSigners } from './contract-data';
import { issueSignerLink, queueSignatureRequestMail } from './contract-notify';
import {
  appendCommercialEvent,
  type CommercialEventActor,
  contractDocumentKey,
  quoteDocumentKey,
} from './events';
import { issueCommercialLink, revokeCommercialLinks } from './links';
import { notifyQuoteTeam, quoteNotificationData, quoteTeam } from './notify';
import { documentNumberOf } from './numbering';
import { loadQuoteParty } from './quote-data';
import {
  type ContractRow,
  lockContract,
  lockContractSigner,
  lockContractVersion,
  lockQuoteVersion,
  type QuoteRow,
} from './records';

/**
 * Rotinas do comercial (ESPEC-FASES-2-4, A.11 e G.7; passo C8), no padrão de toda rotina nova:
 *
 * 1. candidatos lidos sem trava; por documento, uma transação que trava o orçamento
 *    `FOR NO KEY UPDATE SKIP LOCKED` (o que um caso de uso segura agora — um aceite, um envio —
 *    fica para a próxima passada), segue a ordem global (orçamento → versão → contrato → versão
 *    do contrato → signatários → links), confere tudo de novo e **reivindica o estágio**
 *    (`UPDATE … SET reminder_stage = n WHERE reminder_stage = o lido`): duas execuções ao mesmo
 *    tempo, ou a mesma de novo, nunca mandam o mesmo lembrete duas vezes;
 * 2. e-mail pela `MailOutbox`, com `flush()` depois do commit e sempre com o `clientUlid` (o
 *    orçamento de contato, ainda sem cliente, leva o ULID do orçamento nos dados);
 * 3. o resultado guardado no job tem **só contagens** (`withoutClientText`); número, cliente e
 *    e-mail vão só para o log e para os avisos;
 * 4. **param enquanto a lista do `posts:before-restore` estiver pendente ou ilegível**: com o
 *    banco de volta a um ponto antigo, o lembrete reemitiria link de um orçamento aceito depois do
 *    ponto (A.11, C-10), com o motivo no log;
 * 5. a execução que rodou grava a última vez em `system_heartbeats` (linha "Documentos comerciais"
 *    da Saúde); a que parou pela lista não grava.
 *
 * `expirar-orcamentos` vence o orçamento enviado cuja validade passou: `quotes.status` vai para
 * `expired` (a versão continua `sent`, como manda `QuoteVersionStatus`), evento `quote.expired` e
 * notificação à equipe. Os links não são revogados: abrem em modo leitura por mais 30 dias
 * ("Este orçamento venceu em …"). Cliente arquivado vence sem aviso.
 *
 * `lembrar-comercial` manda, às 09:20 de Recife, o lembrete do orçamento (3 dias antes e no
 * último dia da validade) e o do contrato (ao contratante, 3 e 7 dias depois de chegar a vez
 * dele). Cada lembrete leva **link novo**: reemite e revoga o anterior do mesmo e-mail
 * (`reissued`). Não manda para cliente arquivado nem para documento marcado pela restauração
 * (`restore_attention_at`). O estágio é gravado antes do e-mail: e-mail que não entrou na fila fica
 * no log e não é tentado de novo no mesmo dia.
 */

const SYSTEM_ACTOR: CommercialEventActor = Object.freeze({
  kind: CommercialActorKind.System,
  label: 'Sistema',
});

export type RoutineSuspension = 'pending' | 'invalid';

export type ExpireQuotesResult =
  | { ran: false; suspended: RoutineSuspension }
  | { ran: true; expired: number; skipped: number; failed: number; durationMs: number };

export type CommercialRemindersResult =
  | { ran: false; suspended: RoutineSuspension }
  | {
      ran: true;
      quoteReminders: number;
      contractReminders: number;
      linksIssued: number;
      skipped: number;
      failed: number;
      mailsFailed: number;
      durationMs: number;
    };

export interface CommercialRoutineOptions {
  logger: Logger;
  /** Instante da passada (injetável nos testes); padrão: agora. */
  now?: Date;
}

/** O motivo da parada (a lista do `posts:before-restore`), ou `null` para seguir. */
async function restoreSuspension(
  routine: string,
  logger: Logger,
): Promise<RoutineSuspension | null> {
  const state = await restoreListState();
  if (state.kind === 'none') {
    return null;
  }
  const why =
    state.kind === 'pending' ? restorePendingMessage(state.list) : restoreInvalidMessage();
  logger.warn(
    state.kind === 'pending'
      ? { rotina: routine, ponto: state.list.pointLabel }
      : { rotina: routine },
    `Rotina do comercial parada (vencimentos e lembretes esperam). ${why}`,
  );
  return state.kind;
}

/** A última execução da rotina (nunca anda para trás; a Saúde mostra). */
async function recordRoutineRun(
  name: string,
  now: Date,
  durationMs: number,
  failed: number,
  message: string,
): Promise<void> {
  const values = {
    lastRunAt: now,
    lastDurationMs: durationMs,
    lastStatus: failed > 0 ? 'parcial' : 'ok',
    lastMessage: message,
  };
  await getDb()
    .insert(systemHeartbeats)
    .values({ name, ...values })
    .onConflictDoUpdate({
      target: systemHeartbeats.name,
      set: { ...values, updatedAt: sql`now()` },
      setWhere: sql`${systemHeartbeats.lastRunAt} is null or ${systemHeartbeats.lastRunAt} <= excluded.last_run_at`,
    });
}

/** Trava o orçamento para a rotina, pulando o que um caso de uso segura agora. */
async function lockQuoteForRoutine(tx: Transaction, quoteId: number): Promise<QuoteRow | null> {
  const [row] = await tx
    .select()
    .from(quotes)
    .where(eq(quotes.id, quoteId))
    .for('no key update', { skipLocked: true })
    .limit(1);
  return row ?? null;
}

/** Reivindica o estágio do lembrete (só quem leu o estágio anterior grava). */
async function claimQuoteStage(
  tx: Transaction,
  quoteId: number,
  from: number,
  to: number,
): Promise<boolean> {
  const rows = await tx
    .update(quotes)
    .set({ reminderStage: to })
    .where(and(eq(quotes.id, quoteId), eq(quotes.reminderStage, from)))
    .returning({ id: quotes.id });
  return rows.length > 0;
}

async function claimContractStage(
  tx: Transaction,
  contractId: number,
  from: number,
  to: number,
): Promise<boolean> {
  const rows = await tx
    .update(contracts)
    .set({ reminderStage: to })
    .where(and(eq(contracts.id, contractId), eq(contracts.reminderStage, from)))
    .returning({ id: contracts.id });
  return rows.length > 0;
}

type Outcome = 'done' | 'skipped';

/** Um documento de cada vez: a falha de um (cliente excluído no meio) não para os outros. */
async function eachCandidate<T extends { id: number }>(
  candidates: readonly T[],
  label: string,
  logger: Logger,
  run: (candidate: T) => Promise<Outcome>,
): Promise<{ done: number; skipped: number; failed: number }> {
  let done = 0;
  let skipped = 0;
  let failed = 0;
  for (const candidate of candidates) {
    try {
      if ((await run(candidate)) === 'done') {
        done += 1;
      } else {
        skipped += 1;
      }
    } catch (error) {
      failed += 1;
      logger.warn(
        { err: error, documento_id: candidate.id, etapa: label },
        'Rotina do comercial: um documento ficou para a próxima passada',
      );
    }
  }
  return { done, skipped, failed };
}

// ---------------------------------------------------------------------------
// expirar-orcamentos

/** Vence um orçamento (na transação, com a trava). `false`: não era mais para vencer. */
async function expireOne(tx: Transaction, quoteId: number, now: Date): Promise<Outcome> {
  const quote = await lockQuoteForRoutine(tx, quoteId);
  if (
    quote === null ||
    quote.status !== QuoteStatus.Sent ||
    quote.expiresAt === null ||
    quote.expiresAt.getTime() >= now.getTime()
  ) {
    return 'skipped';
  }
  QuoteStatus.assertCanTransitionTo(quote.status, QuoteStatus.Expired);
  const [updated] = await tx
    .update(quotes)
    .set({ status: QuoteStatus.Expired, expiredAt: now })
    .where(and(eq(quotes.id, quote.id), eq(quotes.status, QuoteStatus.Sent)))
    .returning({ id: quotes.id });
  if (updated === undefined) {
    return 'skipped';
  }
  const number = documentNumberOf('quote', quote) ?? '';
  await appendCommercialEvent(tx, {
    documentKey: quoteDocumentKey(quote.ulid),
    type: CommercialEventType.QuoteExpired,
    actor: SYSTEM_ACTOR,
    data: { version: quote.currentVersion, expiresAt: quote.expiresAt.toISOString() },
    refs: { quoteId: quote.id },
  });
  const party = await loadQuoteParty(tx, quote);
  if (party.client?.archived === true) {
    // Cliente arquivado: vence em silêncio (ninguém deve ser chamado a renovar).
    return 'done';
  }
  const team = await quoteTeam(tx, quote, party);
  await notifyQuoteTeam(
    tx,
    NotificationType.QuoteExpired,
    team,
    quoteNotificationData(quote, party, {
      number,
      message: COMMERCIAL_MESSAGES.quote.expired(number),
    }),
  );
  return 'done';
}

export async function runExpireQuotes(
  options: CommercialRoutineOptions,
): Promise<ExpireQuotesResult> {
  const { logger } = options;
  const suspended = await restoreSuspension('expirar-orcamentos', logger);
  if (suspended !== null) {
    return { ran: false, suspended };
  }
  const now = options.now ?? new Date();
  const started = Date.now();
  const candidates = await getDb()
    .select({ id: quotes.id })
    .from(quotes)
    .where(
      and(
        eq(quotes.status, QuoteStatus.Sent),
        isNotNull(quotes.expiresAt),
        lt(quotes.expiresAt, now),
      ),
    )
    .orderBy(asc(quotes.expiresAt), asc(quotes.id))
    .limit(COMMERCIAL_ROUTINE_BATCH);
  const counts = await eachCandidate(candidates, 'vencimento', logger, (candidate) =>
    withTransaction((tx) => expireOne(tx, candidate.id, now)),
  );
  const durationMs = Date.now() - started;
  await recordRoutineRun(
    EXPIRE_QUOTES_HEARTBEAT_NAME,
    now,
    durationMs,
    counts.failed,
    `vencidos ${counts.done}, pulados ${counts.skipped}, com erro ${counts.failed}`,
  );
  const result = {
    ran: true as const,
    expired: counts.done,
    skipped: counts.skipped,
    failed: counts.failed,
    durationMs,
  };
  logger.info(result, 'Rotina expirar-orcamentos concluída');
  return result;
}

// ---------------------------------------------------------------------------
// lembrar-comercial: orçamento

interface QuoteReminderCandidate {
  id: number;
  versionId: number;
  expiresAt: Date;
  stage: number;
}

/** Orçamentos enviados, sem marca da restauração, com lembrete ainda por mandar. */
async function quoteReminderCandidates(now: Date): Promise<QuoteReminderCandidate[]> {
  // A validade cabe na janela dos lembretes: termina daqui a no máximo 4 dias e ainda não passou.
  const horizon = new Date(now.getTime() + 4 * 86_400_000);
  const rows = await getDb()
    .select({
      id: quotes.id,
      versionId: quoteVersions.id,
      expiresAt: quoteVersions.expiresAt,
      stage: quotes.reminderStage,
    })
    .from(quotes)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.quoteId, quotes.id), eq(quoteVersions.version, quotes.currentVersion)),
    )
    .where(
      and(
        eq(quotes.status, QuoteStatus.Sent),
        eq(quoteVersions.status, QuoteVersionStatus.Sent),
        isNull(quotes.restoreAttentionAt),
        lt(quotes.reminderStage, QUOTE_REMINDER_STAGES.length),
        gt(quoteVersions.expiresAt, now),
        lte(quoteVersions.expiresAt, horizon),
      ),
    )
    .orderBy(asc(quoteVersions.expiresAt), asc(quotes.id))
    .limit(COMMERCIAL_ROUTINE_BATCH);
  return rows.flatMap((row) =>
    row.expiresAt === null ? [] : [{ ...row, expiresAt: row.expiresAt }],
  );
}

function quoteStageDue(expiresAt: Date, currentStage: number, now: Date): number | null {
  return dueReminderStage({
    now,
    dueAt: expiresAt,
    stages: QUOTE_REMINDER_STAGES,
    currentStage,
    timeZone: AGENCY_TIMEZONE,
    catchUpDays: COMMERCIAL_REMINDER_CATCH_UP_DAYS,
  });
}

interface ReminderTally {
  linksIssued: number;
}

async function remindQuote(
  candidate: QuoteReminderCandidate,
  now: Date,
  outbox: MailOutbox,
  tally: ReminderTally,
): Promise<Outcome> {
  if (quoteStageDue(candidate.expiresAt, candidate.stage, now) === null) {
    return 'skipped';
  }
  return withTransaction(async (tx) => {
    const quote = await lockQuoteForRoutine(tx, candidate.id);
    if (quote === null || quote.status !== QuoteStatus.Sent || quote.restoreAttentionAt !== null) {
      return 'skipped';
    }
    const version = await lockQuoteVersion(tx, candidate.versionId);
    if (
      version.quoteId !== quote.id ||
      version.version !== quote.currentVersion ||
      version.status !== QuoteVersionStatus.Sent ||
      version.expiresAt === null ||
      version.validUntil === null
    ) {
      return 'skipped';
    }
    const stage = quoteStageDue(version.expiresAt, quote.reminderStage, now);
    if (stage === null) {
      return 'skipped';
    }
    const party = await loadQuoteParty(tx, quote);
    if (party.client?.archived === true) {
      return 'skipped';
    }
    // O estágio vai antes do e-mail: a mesma rodada (ou outra ao mesmo tempo) não manda de novo.
    if (!(await claimQuoteStage(tx, quote.id, quote.reminderStage, stage))) {
      return 'skipped';
    }
    const links = await tx
      .select()
      .from(commercialLinks)
      .where(
        and(
          eq(commercialLinks.quoteVersionId, version.id),
          eq(commercialLinks.purpose, CommercialLinkPurpose.QuoteAcceptance),
          isNull(commercialLinks.revokedAt),
          gt(commercialLinks.expiresAt, now),
          isNotNull(commercialLinks.recipientEmail),
        ),
      )
      .orderBy(asc(commercialLinks.id))
      .for('no key update');
    const byEmail = new Map<string, (typeof links)[number]>();
    for (const link of links) {
      const email = link.recipientEmail?.trim().toLowerCase();
      if (email) {
        byEmail.set(email, link);
      }
    }
    const number = documentNumberOf('quote', quote) ?? '';
    const documentKey = quoteDocumentKey(quote.ulid);
    for (const [email, previous] of byEmail) {
      const revoked = await revokeCommercialLinks(
        tx,
        { quoteVersionId: version.id, recipientEmail: email },
        CommercialLinkRevokedReason.Reissued,
        now,
      );
      const issued = await issueCommercialLink(
        tx,
        {
          purpose: CommercialLinkPurpose.QuoteAcceptance,
          quoteId: quote.id,
          quoteVersionId: version.id,
        },
        { name: previous.recipientName, email, phone: previous.recipientPhone },
        quoteLinkExpiresAt(version.expiresAt),
        null,
      );
      await appendCommercialEvent(tx, {
        documentKey,
        type: CommercialEventType.QuoteLinkRevoked,
        actor: SYSTEM_ACTOR,
        data: {
          link: previous.ulid,
          reason: CommercialLinkRevokedReason.Reissued,
          count: revoked,
          reminder: true,
        },
        refs: { quoteId: quote.id },
      });
      await appendCommercialEvent(tx, {
        documentKey,
        type: CommercialEventType.QuoteLinkIssued,
        actor: SYSTEM_ACTOR,
        data: {
          link: issued.link.ulid,
          version: version.version,
          email: maskEmail(email),
          reminder: true,
          stage,
        },
        refs: { quoteId: quote.id },
      });
      outbox.add(
        'quote-expiring',
        email,
        {
          clientName: party.client?.name ?? null,
          quoteUlid: quote.ulid,
          number,
          recipientName: issued.link.recipientName,
          title: version.title,
          version: version.version,
          validUntil: version.validUntil,
          stage: quoteExpiringStage(stage),
          quoteUrl: issued.url,
        },
        { clientUlid: party.client?.ulid ?? null },
      );
      tally.linksIssued += 1;
    }
    return 'done';
  });
}

// ---------------------------------------------------------------------------
// lembrar-comercial: contrato

interface ContractReminderCandidate {
  id: number;
  quoteId: number;
  versionId: number;
  stage: number;
}

async function contractReminderCandidates(now: Date): Promise<ContractReminderCandidate[]> {
  return getDb()
    .select({
      id: contracts.id,
      quoteId: contracts.quoteId,
      versionId: contractVersions.id,
      stage: contracts.reminderStage,
    })
    .from(contracts)
    .innerJoin(
      contractVersions,
      and(
        eq(contractVersions.contractId, contracts.id),
        eq(contractVersions.version, contracts.currentVersion),
      ),
    )
    .where(
      and(
        eq(contracts.status, ContractStatus.AwaitingSignatures),
        eq(contractVersions.status, ContractVersionStatus.Sent),
        isNull(contracts.restoreAttentionAt),
        lt(contracts.reminderStage, CONTRACT_REMINDER_STAGES.length),
        gt(contractVersions.signingDeadlineAt, now),
        // Só quem tem contratante pendente na vez dele (conferido de novo na trava).
        sql`exists (select 1 from ${contractSigners} s where s.contract_version_id = ${contractVersions.id} and s.party = ${SignerParty.Contratante} and s.status = ${SignerStatus.Pending})`,
      ),
    )
    .orderBy(asc(contracts.id))
    .limit(COMMERCIAL_ROUTINE_BATCH);
}

/**
 * O contratante na vez dele: o primeiro pendente cujas assinaturas anteriores estão todas feitas,
 * e desde quando é a vez dele (a última assinatura anterior; sem nenhuma, o envio da versão).
 */
function contratanteTurn(
  signers: readonly (typeof contractSigners.$inferSelect)[],
  sentAt: Date | null,
): { signer: typeof contractSigners.$inferSelect; since: Date } | null {
  const signer = signers.find(
    (row) => row.party === SignerParty.Contratante && row.status === SignerStatus.Pending,
  );
  if (signer === undefined) {
    return null;
  }
  const before = signers.filter((row) => row.signOrder < signer.signOrder);
  if (before.some((row) => row.status !== SignerStatus.Signed)) {
    return null;
  }
  const signedAt = before
    .map((row) => row.signedAt)
    .filter((date): date is Date => date !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  const since = signedAt ?? sentAt;
  return since === null || since === undefined ? null : { signer, since };
}

function contractStageDue(since: Date, currentStage: number, now: Date): number | null {
  return dueReminderStage({
    now,
    dueAt: since,
    stages: CONTRACT_REMINDER_STAGES,
    currentStage,
    timeZone: AGENCY_TIMEZONE,
    catchUpDays: COMMERCIAL_REMINDER_CATCH_UP_DAYS,
  });
}

async function remindContract(
  candidate: ContractReminderCandidate,
  now: Date,
  outbox: MailOutbox,
  tally: ReminderTally,
): Promise<Outcome> {
  return withTransaction(async (tx) => {
    const quote = await lockQuoteForRoutine(tx, candidate.quoteId);
    if (quote === null) {
      return 'skipped';
    }
    const contract: ContractRow = await lockContract(tx, candidate.id);
    if (
      contract.quoteId !== quote.id ||
      contract.status !== ContractStatus.AwaitingSignatures ||
      contract.restoreAttentionAt !== null
    ) {
      return 'skipped';
    }
    const version = await lockContractVersion(tx, candidate.versionId);
    if (
      version.contractId !== contract.id ||
      version.version !== contract.currentVersion ||
      version.status !== ContractVersionStatus.Sent ||
      version.signingDeadlineAt === null ||
      version.signingDeadlineAt.getTime() <= now.getTime()
    ) {
      return 'skipped';
    }
    const signers = await lockVersionSigners(tx, version.id);
    const turn = contratanteTurn(signers, version.sentAt);
    if (turn === null) {
      return 'skipped';
    }
    const stage = contractStageDue(turn.since, contract.reminderStage, now);
    if (stage === null) {
      return 'skipped';
    }
    const party = await loadQuoteParty(tx, quote);
    if (party.client === null || party.client.archived) {
      return 'skipped';
    }
    if (!(await claimContractStage(tx, contract.id, contract.reminderStage, stage))) {
      return 'skipped';
    }
    const signer = await lockContractSigner(tx, turn.signer.id);
    const number = documentNumberOf('contract', contract) ?? '';
    const issued = await issueSignerLink(tx, { signer, version, createdBy: null, now });
    await appendCommercialEvent(tx, {
      documentKey: contractDocumentKey(contract.ulid),
      type: CommercialEventType.ContractSignerLinkIssued,
      actor: SYSTEM_ACTOR,
      data: {
        signer: signer.ulid,
        link: issued.link.ulid,
        email: maskEmail(signer.email),
        reminder: true,
        stage,
      },
      refs: { contractId: contract.id },
    });
    queueSignatureRequestMail(outbox, {
      kind: 'reminder',
      party,
      contract,
      number,
      version,
      signer,
      agencySigner: signers.find((row) => row.party === SignerParty.Contratada) ?? null,
      url: issued.url,
    });
    tally.linksIssued += 1;
    return 'done';
  });
}

export async function runCommercialReminders(
  options: CommercialRoutineOptions,
): Promise<CommercialRemindersResult> {
  const { logger } = options;
  const suspended = await restoreSuspension('lembrar-comercial', logger);
  if (suspended !== null) {
    return { ran: false, suspended };
  }
  const now = options.now ?? new Date();
  const started = Date.now();
  const outbox = new MailOutbox();
  const tally: ReminderTally = { linksIssued: 0 };
  const quoteCounts = await eachCandidate(
    await quoteReminderCandidates(now),
    'lembrete do orçamento',
    logger,
    (candidate) => remindQuote(candidate, now, outbox, tally),
  );
  const contractCounts = await eachCandidate(
    await contractReminderCandidates(now),
    'lembrete do contrato',
    logger,
    (candidate) => remindContract(candidate, now, outbox, tally),
  );
  const flushed = await outbox.flush();
  const mailsFailed = flushed.mails.failed;
  if (mailsFailed > 0) {
    logger.warn(
      { mails: flushed.mails },
      'Rotina lembrar-comercial: lembretes gravados, mas parte dos e-mails não entrou na fila (não tenta de novo hoje)',
    );
  }
  const failed = quoteCounts.failed + contractCounts.failed;
  const durationMs = Date.now() - started;
  await recordRoutineRun(
    REMIND_COMMERCIAL_HEARTBEAT_NAME,
    now,
    durationMs,
    failed,
    `orçamentos ${quoteCounts.done}, contratos ${contractCounts.done}, links ${tally.linksIssued}, com erro ${failed}`,
  );
  const result = {
    ran: true as const,
    quoteReminders: quoteCounts.done,
    contractReminders: contractCounts.done,
    linksIssued: tally.linksIssued,
    skipped: quoteCounts.skipped + contractCounts.skipped,
    failed,
    mailsFailed,
    durationMs,
  };
  logger.info(result, 'Rotina lembrar-comercial concluída');
  return result;
}
