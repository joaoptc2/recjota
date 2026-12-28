import 'server-only';
import { readdir, stat } from 'node:fs/promises';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { systemContext } from '@/server/authz/context';
import { moduleGrantedSql } from '@/server/authz/modules';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  clients,
  clientUser,
  galleries,
  galleryDownloads,
  galleryEvents,
  galleryItems,
  mediaAssets,
  NotificationType,
  users,
} from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import type { Logger } from '@/server/lib/logger';
import { receivesAgencyPush } from '@/server/modules/approvals/records';
import { displayTimezone } from '@/server/modules/clients/queries';
import { deleteAssetFiles } from '@/server/modules/media/actions/delete-media';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { publishingManagersAndAuthor } from '@/server/modules/notifications/recipients';
import { insertNotification } from '@/server/modules/notifications/records';
import {
  restoreInvalidMessage,
  restoreListState,
  restorePendingMessage,
} from '@/server/modules/publishing/restore-list';
import { getStorage, resolveStoragePath } from '@/server/storage';
import {
  AppModule,
  GalleryClosedReason,
  GalleryDownloadStatus,
  GalleryEventKind,
  GalleryItemKind,
  GalleryMode,
  GalleryProofStatus,
  GalleryReviewerRole,
  GalleryStatus,
  RoleName,
  UserType,
} from '@/shared/enums';
import { formatIn } from '@/shared/rules/datetime';
import {
  duePurgeScope,
  GALLERY_EXPIRY_STAGES,
  GALLERY_LIMITS,
  GALLERY_MESSAGES,
  GALLERY_PURGE_TIMEZONE,
  GALLERY_REMINDER_STAGES,
  galleryHasReleased,
  galleryPurgeDates,
  nextExpiryNotice,
  nextPurgeNotice,
  nextReminderStage,
  pendingPurgeAt,
} from '@/shared/rules/galleries';
import { galleryDeadlinePassedPush, galleryPurgeScheduledPush } from '@/shared/rules/push';
import { recordGalleryActivity, recordGalleryEvent } from './activity';
import { galleryAudience, galleryPanelUrl } from './notify';
import { enqueueGalleryProofs, galleryStorageFolder, removeFailedProofJobs } from './proofs';
import { assertClientActive, type GalleryRow } from './records';
import { purgeGalleryMediaInTx, removePurgedFiles } from './retention';
import { readRetentionRuleLocked } from './retention-settings';
import { transitionGallery } from './transition';

/**
 * Rotinas das galerias (ESPEC-FASES-2-4, A.11 e F.7), no padrão de toda rotina nova:
 *
 * 1. candidatos lidos sem trava; por galeria, uma transação que a trava `FOR NO KEY UPDATE SKIP
 *    LOCKED` (a que um caso de uso segura fica para a próxima passada), confere tudo de novo e
 *    **reivindica o estágio** (`UPDATE … SET estágio = n WHERE estágio = o lido`): duas execuções
 *    ao mesmo tempo, ou a mesma rodada de novo, nunca mandam o mesmo lembrete duas vezes;
 * 2. e-mail e push pela `MailOutbox`, com `flush()` depois do commit e sempre com o `clientUlid`
 *    (marcador da exclusão LGPD);
 * 3. o resultado guardado no job tem **só contagens** (`withoutClientText` do contrato das
 *    rotinas, `tests/integration/lgpd/erase.test.ts`): nome, título e e-mail vão só para o log;
 * 4. **param enquanto a lista do `posts:before-restore` estiver pendente ou ilegível** (o banco
 *    pode ter voltado sem o `posts:after-restore`: um lembrete sairia com um link revogado depois
 *    do ponto, e uma galeria encerrada voltaria a mandar aviso), com o motivo no log.
 *
 * Datas no fuso do cliente (`displayTimezone`): os lembretes saem às 09:00 dele
 * (`GALLERY_REMINDER_STAGES`, `GALLERY_EXPIRY_STAGES`), o que em Recife é 12:00 UTC.
 */

/** Galerias por categoria a cada passada (o resto fica para a próxima hora). */
export const GALLERY_ROUTINE_BATCH = 200;
/** Linhas por lote na limpeza da trilha e itens por lote no expurgo das prévias. */
const CLEANUP_BATCH = 1_000;
const CLEANUP_MAX_BATCHES = 100;
const DAY_MS = 86_400_000;
/** Pasta ou .zip mexidos há menos que isto não saem na limpeza (um job pode estar gravando). */
const FRESH_FILE_MS = 60 * 60_000;

/** O motivo da parada (a lista do `posts:before-restore`), ou `null` para seguir. */
async function restoreSuspension(
  routine: string,
  logger: Logger,
): Promise<'pending' | 'invalid' | null> {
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
    `Rotina das galerias parada (lembretes, avisos, encerramento e limpeza esperam). ${why}`,
  );
  return state.kind;
}

/** Trava a galeria para a rotina, pulando a que um caso de uso segura agora. */
async function lockForRoutine(tx: Transaction, galleryId: number): Promise<GalleryRow | null> {
  const [row] = await tx
    .select()
    .from(galleries)
    .where(eq(galleries.id, galleryId))
    .for('no key update', { skipLocked: true })
    .limit(1);
  return row ?? null;
}

/** Cliente ativo da galeria (o arquivado e o excluído param a rotina daquela galeria). */
const activeClient = and(eq(clients.id, galleries.clientId), isNull(clients.deletedAt));

interface Candidate {
  id: number;
  timezone: string | null;
}

/** Um item de cada vez: a falha de uma galeria (cliente arquivado no meio) não para as outras. */
async function eachCandidate(
  candidates: readonly Candidate[],
  label: string,
  logger: Logger,
  run: (candidate: Candidate) => Promise<boolean>,
): Promise<{ done: number; failed: number }> {
  let done = 0;
  let failed = 0;
  for (const candidate of candidates) {
    try {
      if (await run(candidate)) {
        done += 1;
      }
    } catch (error) {
      failed += 1;
      logger.warn(
        { err: error, gallery_id: candidate.id, etapa: label },
        'Rotina das galerias: uma galeria ficou para a próxima passada',
      );
    }
  }
  return { done, failed };
}

/** O estágio do lembrete como o e-mail o chama. */
function reminderKind(stage: number): 'before' | 'today' | 'after' {
  return stage === 1 ? 'before' : stage === 2 ? 'today' : 'after';
}

async function flushOutbox(outbox: MailOutbox, logger: Logger, what: string): Promise<void> {
  const result = await outbox.flush();
  if (result.mails.failed > 0 || result.pushes.failed > 0) {
    logger.warn(
      { etapa: what, mails: result.mails, pushes: result.pushes },
      'Rotina das galerias: parte dos avisos não entrou na fila (o estágio já foi gravado)',
    );
  }
}

/**
 * Lembretes do prazo de escolha (F.2.1-E, E8): 3 dias antes, no dia e 2 dias depois, a quem
 * decide (link com e-mail ou portal). O estágio é reivindicado mesmo sem ninguém com e-mail (a
 * agência lembra pelo WhatsApp): o mesmo lembrete não é tentado de hora em hora.
 */
async function sendDeadlineReminders(now: Date, logger: Logger): Promise<number> {
  const window = (GALLERY_REMINDER_STAGES.at(-1)?.offsetDays ?? 2) + 2;
  const candidates = await getDb()
    .select({ id: galleries.id, timezone: clients.timezone })
    .from(galleries)
    .innerJoin(clients, activeClient)
    .where(
      and(
        tenantScope(systemContext(), galleries.clientId),
        eq(galleries.status, GalleryStatus.Open),
        eq(galleries.mode, GalleryMode.Selection),
        isNotNull(galleries.selectionDueAt),
        lt(galleries.deadlineReminderStage, GALLERY_REMINDER_STAGES.length),
        gt(galleries.selectionDueAt, new Date(now.getTime() - window * DAY_MS)),
        lt(galleries.selectionDueAt, new Date(now.getTime() + 5 * DAY_MS)),
      ),
    )
    .orderBy(asc(galleries.selectionDueAt), asc(galleries.id))
    .limit(GALLERY_ROUTINE_BATCH);
  const { done } = await eachCandidate(
    candidates,
    'lembrete do prazo',
    logger,
    async (candidate) => {
      const timeZone = displayTimezone(candidate.timezone);
      const outbox = new MailOutbox();
      const sent = await withTransaction(async (tx) => {
        const gallery = await lockForRoutine(tx, candidate.id);
        if (
          gallery === null ||
          gallery.status !== GalleryStatus.Open ||
          gallery.mode !== GalleryMode.Selection ||
          gallery.selectionDueAt === null
        ) {
          return false;
        }
        const stage = nextReminderStage({
          now,
          dueAt: gallery.selectionDueAt,
          currentStage: gallery.deadlineReminderStage,
          timeZone,
        });
        if (stage === null) {
          return false;
        }
        const [claimed] = await tx
          .update(galleries)
          .set({ deadlineReminderStage: stage })
          .where(
            and(
              eq(galleries.id, gallery.id),
              eq(galleries.deadlineReminderStage, gallery.deadlineReminderStage),
            ),
          )
          .returning({ id: galleries.id });
        if (claimed === undefined) {
          return false;
        }
        const audience = await galleryAudience(tx, gallery, {
          roles: [GalleryReviewerRole.Decider],
        });
        await recordGalleryEvent(tx, {
          gallery,
          kind: GalleryEventKind.ReminderSent,
          details: { kind: 'deadline', stage, recipients: audience.length },
        });
        const client = await assertClientActive(tx, gallery.clientId);
        for (const person of audience) {
          outbox.add(
            'gallery-reminder',
            person.email,
            {
              recipientName: person.name,
              clientName: client.name,
              galleryTitle: gallery.title,
              galleryUlid: gallery.ulid,
              stage: reminderKind(stage),
              dueAt: gallery.selectionDueAt.toISOString(),
              timezone: timeZone,
              galleryUrl: person.url,
            },
            { clientUlid: client.ulid },
          );
        }
        return true;
      });
      if (sent) {
        await flushOutbox(outbox, logger, 'lembrete do prazo');
      }
      return sent;
    },
  );
  return done;
}

/**
 * Prazo vencido sem a escolha enviada (G-D8; ESPEC-FASE-5, G5-D7): uma vez por prazo
 * (`deadline_handled_at`, que volta a nulo quando o prazo muda ou é prorrogado), aviso no app e no
 * aparelho da equipe com o módulo Galerias (gestores do cliente, ou owner/admin, e quem criou a
 * galeria). Regra única: o link expira (calculado por `visitorAccessState`, não é situação) e nada
 * é apagado; com fotos já liberadas (G5-D9) só a escolha trava.
 */
async function handleDeadlinesPassed(now: Date, logger: Logger): Promise<number> {
  const candidates = await getDb()
    .select({ id: galleries.id, timezone: clients.timezone })
    .from(galleries)
    .innerJoin(clients, activeClient)
    .where(
      and(
        tenantScope(systemContext(), galleries.clientId),
        eq(galleries.status, GalleryStatus.Open),
        eq(galleries.mode, GalleryMode.Selection),
        isNull(galleries.deadlineHandledAt),
        lte(galleries.selectionDueAt, now),
      ),
    )
    .orderBy(asc(galleries.selectionDueAt), asc(galleries.id))
    .limit(GALLERY_ROUTINE_BATCH);
  const { done } = await eachCandidate(candidates, 'prazo vencido', logger, async (candidate) => {
    const outbox = new MailOutbox();
    const handled = await withTransaction(async (tx) => {
      const gallery = await lockForRoutine(tx, candidate.id);
      if (
        gallery === null ||
        gallery.status !== GalleryStatus.Open ||
        gallery.mode !== GalleryMode.Selection ||
        gallery.deadlineHandledAt !== null ||
        gallery.selectionDueAt === null ||
        gallery.selectionDueAt.getTime() > now.getTime()
      ) {
        return false;
      }
      const [claimed] = await tx
        .update(galleries)
        .set({ deadlineHandledAt: now })
        .where(and(eq(galleries.id, gallery.id), isNull(galleries.deadlineHandledAt)))
        .returning({ id: galleries.id });
      if (claimed === undefined) {
        return false;
      }
      const linkExpired = !galleryHasReleased(gallery);
      await recordGalleryEvent(tx, {
        gallery,
        kind: GalleryEventKind.DeadlinePassed,
        details: { round: gallery.round },
      });
      // P-D14: só quem tem o módulo Galerias recebe (o 4º argumento filtra por módulo).
      const team = await publishingManagersAndAuthor(
        tx,
        gallery.clientId,
        gallery.createdBy,
        AppModule.Galerias,
      );
      const client = await assertClientActive(tx, gallery.clientId);
      const dueLabel = formatIn(
        gallery.selectionDueAt,
        'dd/MM',
        displayTimezone(candidate.timezone),
      );
      for (const person of team) {
        await insertNotification(tx, NotificationType.GalleryDeadlinePassed, person.id, {
          client_ulid: client.ulid,
          gallery_ulid: gallery.ulid,
          gallery_title: gallery.title,
          due_at: gallery.selectionDueAt.toISOString(),
        });
        if (await receivesAgencyPush(person.id, tx)) {
          outbox.push(
            person.id,
            galleryDeadlinePassedPush({
              clientName: client.name,
              galleryTitle: gallery.title,
              galleryUlid: gallery.ulid,
              round: gallery.round,
              dueLabel,
              linkExpired,
            }),
            { clientUlid: client.ulid },
          );
        }
      }
      return true;
    });
    if (handled) {
      await flushOutbox(outbox, logger, 'prazo vencido');
    }
    return handled;
  });
  return done;
}

/**
 * Avisos de validade (E4): 7 dias e 1 dia antes de "Disponível até", a todas as pessoas com
 * e-mail (quem decide e quem sugere baixam depois da liberação, G-D11).
 */
async function sendExpiryNotices(now: Date, logger: Logger): Promise<number> {
  const live: readonly GalleryStatus[] = [
    GalleryStatus.Open,
    GalleryStatus.Submitted,
    GalleryStatus.Delivered,
  ];
  const firstOffset = Math.abs(GALLERY_EXPIRY_STAGES[0]?.offsetDays ?? 7) + 2;
  const candidates = await getDb()
    .select({ id: galleries.id, timezone: clients.timezone })
    .from(galleries)
    .innerJoin(clients, activeClient)
    .where(
      and(
        tenantScope(systemContext(), galleries.clientId),
        inArray(galleries.status, live),
        isNotNull(galleries.expiresAt),
        lt(galleries.expiryNoticeStage, GALLERY_EXPIRY_STAGES.length),
        gt(galleries.expiresAt, now),
        lt(galleries.expiresAt, new Date(now.getTime() + firstOffset * DAY_MS)),
      ),
    )
    .orderBy(asc(galleries.expiresAt), asc(galleries.id))
    .limit(GALLERY_ROUTINE_BATCH);
  const { done } = await eachCandidate(
    candidates,
    'aviso de validade',
    logger,
    async (candidate) => {
      const timeZone = displayTimezone(candidate.timezone);
      const outbox = new MailOutbox();
      const sent = await withTransaction(async (tx) => {
        const gallery = await lockForRoutine(tx, candidate.id);
        if (gallery === null || !live.includes(gallery.status) || gallery.expiresAt === null) {
          return false;
        }
        const stage = nextExpiryNotice({
          now,
          expiresAt: gallery.expiresAt,
          currentStage: gallery.expiryNoticeStage,
          timeZone,
        });
        if (stage === null) {
          return false;
        }
        const [claimed] = await tx
          .update(galleries)
          .set({ expiryNoticeStage: stage })
          .where(
            and(
              eq(galleries.id, gallery.id),
              eq(galleries.expiryNoticeStage, gallery.expiryNoticeStage),
            ),
          )
          .returning({ id: galleries.id });
        if (claimed === undefined) {
          return false;
        }
        const [released] = await tx
          .select({ id: galleryItems.id })
          .from(galleryItems)
          .where(and(eq(galleryItems.galleryId, gallery.id), isNotNull(galleryItems.releasedAt)))
          .limit(1);
        const audience = await galleryAudience(tx, gallery);
        await recordGalleryEvent(tx, {
          gallery,
          kind: GalleryEventKind.ReminderSent,
          details: { kind: 'expiry', stage, recipients: audience.length },
        });
        const client = await assertClientActive(tx, gallery.clientId);
        for (const person of audience) {
          outbox.add(
            'gallery-expiring',
            person.email,
            {
              recipientName: person.name,
              clientName: client.name,
              galleryTitle: gallery.title,
              galleryUlid: gallery.ulid,
              stage: stage === 1 ? 'week' : 'day',
              expiresAt: gallery.expiresAt.toISOString(),
              hasDownloads: released !== undefined,
              timezone: timeZone,
              galleryUrl: person.url,
            },
            { clientUlid: client.ulid },
          );
        }
        return true;
      });
      if (sent) {
        await flushOutbox(outbox, logger, 'aviso de validade');
      }
      return sent;
    },
  );
  return done;
}

/**
 * Galerias vencidas → "Encerrada" (`closed_reason = expired`), guardando a situação de antes (para
 * onde "Reativar" volta). O link e o portal passam a mostrar "ficou disponível até…".
 */
async function closeExpired(now: Date, logger: Logger): Promise<number> {
  const live: readonly GalleryStatus[] = [
    GalleryStatus.Open,
    GalleryStatus.Submitted,
    GalleryStatus.Delivered,
  ];
  const candidates = await getDb()
    .select({ id: galleries.id, timezone: clients.timezone })
    .from(galleries)
    .innerJoin(clients, activeClient)
    .where(
      and(
        tenantScope(systemContext(), galleries.clientId),
        inArray(galleries.status, live),
        lte(galleries.expiresAt, now),
      ),
    )
    .orderBy(asc(galleries.expiresAt), asc(galleries.id))
    .limit(GALLERY_ROUTINE_BATCH);
  const { done } = await eachCandidate(candidates, 'encerrar vencida', logger, async (candidate) =>
    withTransaction(async (tx) => {
      // ESPEC-FASE-5, G.4: a regra do tempo de guarda antes da galeria (ordem settings → galleries).
      const rule = await readRetentionRuleLocked(tx, 'share');
      const before = await lockForRoutine(tx, candidate.id);
      if (
        before === null ||
        !live.includes(before.status) ||
        before.expiresAt === null ||
        before.expiresAt.getTime() > now.getTime()
      ) {
        return false;
      }
      const after = await transitionGallery(tx, before, GalleryStatus.Closed, {
        statusBeforeClose: before.status,
        closedAt: now,
        closedReason: GalleryClosedReason.Expired,
        ...galleryPurgeDates({ closedAt: now, hold: before.retentionHold, rule, floorFrom: now }),
        purgeNoticeStage: 0,
      });
      await recordGalleryEvent(tx, {
        gallery: after,
        kind: GalleryEventKind.Closed,
        details: { reason: GalleryClosedReason.Expired },
      });
      await recordGalleryActivity(tx, {
        ctx: systemContext(),
        gallery: after,
        description: 'closed',
        properties: { reason: GalleryClosedReason.Expired },
      });
      await auditWebappChange(tx, {
        model: 'Gallery',
        event: 'updated',
        subjectId: after.id,
        clientId: after.clientId,
        before,
        after,
        causer: null,
      });
      await assertClientActive(tx, after.clientId);
      return true;
    }),
  );
  return done;
}

/** .zip prontos que passaram dos 7 dias → `expired`; os arquivos saem depois do commit. */
async function expireZips(now: Date, logger: Logger): Promise<number> {
  const rows = await getDb()
    .select({ id: galleryDownloads.id })
    .from(galleryDownloads)
    .where(
      and(
        tenantScope(systemContext(), galleryDownloads.clientId),
        eq(galleryDownloads.status, GalleryDownloadStatus.Ready),
        lte(galleryDownloads.expiresAt, now),
      ),
    )
    .orderBy(asc(galleryDownloads.id))
    .limit(GALLERY_ROUTINE_BATCH * 5);
  if (rows.length === 0) {
    return 0;
  }
  const expired = await getDb()
    .update(galleryDownloads)
    .set({ status: GalleryDownloadStatus.Expired, updatedAt: now })
    .where(
      and(
        inArray(
          galleryDownloads.id,
          rows.map((row) => row.id),
        ),
        eq(galleryDownloads.status, GalleryDownloadStatus.Ready),
        lte(galleryDownloads.expiresAt, now),
      ),
    )
    .returning({ path: galleryDownloads.path });
  for (const row of expired) {
    if (row.path === null) continue;
    try {
      await getStorage().remove(row.path);
    } catch (error) {
      logger.warn(
        { err: error },
        'Rotina das galerias: .zip vencido não saiu do disco (a limpeza diária tenta de novo)',
      );
    }
  }
  return expired.length;
}

/**
 * Prévias pendentes há mais de 15 min, de galerias que não estão encerradas: voltam para a fila
 * `galleries` (o enfileiramento do caso de uso falhou com o Redis fora, o worker caiu no meio ou o
 * job falhou). O id do job leva o `updated_at` do item: enquanto o mesmo job está na fila, a
 * passada seguinte não duplica. O job **falho** do mesmo item e da mesma marca (o do caso de uso e
 * o desta tentativa) sai antes de reenfileirar (`removeFailedProofJobs`): com ele em "Jobs
 * falhados", o BullMQ ignorava o `add` do mesmo id e a prévia só voltava com "Tentar de novo".
 * Redis fora: a passada para no primeiro item (sem esperar o prazo de cada um) e a hora seguinte
 * tenta de novo.
 */
async function requeueStuckProofs(now: Date, logger: Logger): Promise<number> {
  const cutoff = new Date(now.getTime() - GALLERY_LIMITS.proofStuckMinutes * 60_000);
  const rows = await getDb()
    .select({
      id: galleryItems.id,
      updatedAt: galleryItems.updatedAt,
      hash: galleries.watermarkHash,
    })
    .from(galleryItems)
    .innerJoin(galleries, eq(galleries.id, galleryItems.galleryId))
    .innerJoin(clients, activeClient)
    .where(
      and(
        tenantScope(systemContext(), galleryItems.clientId),
        eq(galleryItems.kind, GalleryItemKind.Photo),
        eq(galleryItems.proofStatus, GalleryProofStatus.Pending),
        lt(galleryItems.updatedAt, cutoff),
        sql`${galleries.status} <> ${GalleryStatus.Closed}`,
      ),
    )
    .orderBy(asc(galleryItems.updatedAt), asc(galleryItems.id))
    .limit(GALLERY_ROUTINE_BATCH * 5);
  let queued = 0;
  for (const row of rows) {
    const attempt = `s${row.updatedAt.getTime()}`;
    try {
      await removeFailedProofJobs(row.id, row.hash, attempt);
    } catch (error) {
      logger.warn(
        { err: error },
        'Rotina das galerias: não foi possível conferir os jobs falhos das prévias (a próxima passada tenta de novo)',
      );
      break;
    }
    if (await enqueueGalleryProofs([row.id], row.hash, { attempt, logger })) {
      queued += 1;
    }
  }
  return queued;
}

export interface GalleryRoutinesResult {
  /** `false` quando a rotina parou pela lista do `posts:before-restore`. */
  ran: boolean;
  suspended?: 'pending' | 'invalid';
  reminders: number;
  deadlines: number;
  expiryNotices: number;
  closed: number;
  zipsExpired: number;
  proofsRequeued: number;
  /** Galerias avisadas de que as fotos saem do servidor (ESPEC-FASE-5, G.4). */
  purgeNotices: number;
}

/** A rotina horária `gallery-routines` (agendador `galerias-rotina`). Só contagens no resultado. */
export async function runGalleryRoutines(options: {
  now?: Date;
  logger: Logger;
}): Promise<GalleryRoutinesResult> {
  const now = options.now ?? new Date();
  const log = options.logger;
  const suspended = await restoreSuspension('galerias-rotina', log);
  if (suspended !== null) {
    return {
      ran: false,
      suspended,
      reminders: 0,
      deadlines: 0,
      expiryNotices: 0,
      closed: 0,
      zipsExpired: 0,
      proofsRequeued: 0,
      purgeNotices: 0,
    };
  }
  // O prazo vencido antes dos lembretes: o "+2 dias" sai depois do aviso à equipe.
  const deadlines = await handleDeadlinesPassed(now, log);
  const reminders = await sendDeadlineReminders(now, log);
  // Os avisos de validade antes de encerrar: o "1 dia antes" nunca vira um aviso de galeria fechada.
  const expiryNotices = await sendExpiryNotices(now, log);
  const closed = await closeExpired(now, log);
  const zipsExpired = await expireZips(now, log);
  const proofsRequeued = await requeueStuckProofs(now, log);
  // Depois de encerrar: a galeria encerrada agora já entra na conta dos avisos.
  const purgeNotices = await notifyUpcomingPurges(now, log);
  const result: GalleryRoutinesResult = {
    ran: true,
    reminders,
    deadlines,
    expiryNotices,
    closed,
    zipsExpired,
    proofsRequeued,
    purgeNotices,
  };
  log.info(result, 'Rotina das galerias concluída');
  return result;
}

/**
 * Prévias (prova e grade) das galerias encerradas há mais de 90 dias: os arquivos saem e o item
 * volta a `pending` sem caminho (o "Reativar" as refaz). Uma galeria por transação, travada
 * `SKIP LOCKED` (a que está sendo reativada agora fica para amanhã).
 */
async function purgeClosedProofs(
  now: Date,
  logger: Logger,
): Promise<{ items: number; files: number }> {
  const cutoff = new Date(now.getTime() - GALLERY_LIMITS.proofRetentionDays * DAY_MS);
  const candidates = await getDb()
    .selectDistinct({ id: galleries.id })
    .from(galleries)
    .innerJoin(galleryItems, eq(galleryItems.galleryId, galleries.id))
    .where(
      and(
        tenantScope(systemContext(), galleries.clientId),
        eq(galleries.status, GalleryStatus.Closed),
        lt(galleries.closedAt, cutoff),
        eq(galleryItems.kind, GalleryItemKind.Photo),
        or(isNotNull(galleryItems.proofPath), isNotNull(galleryItems.gridPath)),
      ),
    )
    .limit(GALLERY_ROUTINE_BATCH);
  let items = 0;
  let files = 0;
  for (const candidate of candidates) {
    try {
      const paths = await withTransaction(async (tx) => {
        const gallery = await lockForRoutine(tx, candidate.id);
        if (
          gallery === null ||
          gallery.status !== GalleryStatus.Closed ||
          gallery.closedAt === null ||
          gallery.closedAt.getTime() >= cutoff.getTime()
        ) {
          return [];
        }
        const rows = await tx
          .select({
            id: galleryItems.id,
            proofPath: galleryItems.proofPath,
            gridPath: galleryItems.gridPath,
          })
          .from(galleryItems)
          .where(
            and(
              eq(galleryItems.galleryId, gallery.id),
              eq(galleryItems.kind, GalleryItemKind.Photo),
              or(isNotNull(galleryItems.proofPath), isNotNull(galleryItems.gridPath)),
            ),
          )
          .for('update');
        if (rows.length === 0) {
          return [];
        }
        await tx
          .update(galleryItems)
          .set({
            proofPath: null,
            gridPath: null,
            proofWatermarkHash: null,
            proofWidth: null,
            proofHeight: null,
            proofStatus: GalleryProofStatus.Pending,
            updatedAt: now,
          })
          .where(
            inArray(
              galleryItems.id,
              rows.map((row) => row.id),
            ),
          );
        items += rows.length;
        return rows
          .flatMap((row) => [row.proofPath, row.gridPath])
          .filter((p): p is string => p !== null);
      });
      for (const relative of paths) {
        try {
          if (await getStorage().remove(relative)) files += 1;
        } catch (error) {
          logger.warn({ err: error }, 'Limpeza das galerias: prévia não saiu do disco');
        }
      }
    } catch (error) {
      logger.warn(
        { err: error, gallery_id: candidate.id },
        'Limpeza das galerias: as prévias de uma galeria ficaram para amanhã',
      );
    }
  }
  return { items, files };
}

/** Trilha das galerias: 365 dias; PIN errado e link bloqueado (eventos de segurança), 90. */
async function purgeOldEvents(now: Date): Promise<number> {
  const year = new Date(now.getTime() - 365 * DAY_MS);
  const security = new Date(now.getTime() - 90 * DAY_MS);
  const securityKinds = GalleryEventKind.values.filter((kind) => GalleryEventKind.isSecurity(kind));
  let removed = 0;
  for (let batch = 0; batch < CLEANUP_MAX_BATCHES; batch++) {
    const ids = await withTransaction(async (tx) => {
      const rows = await tx
        .select({ id: galleryEvents.id })
        .from(galleryEvents)
        .where(
          and(
            tenantScope(systemContext(), galleryEvents.clientId),
            or(
              lt(galleryEvents.createdAt, year),
              and(
                inArray(galleryEvents.kind, securityKinds),
                lt(galleryEvents.createdAt, security),
              ),
            ),
          ),
        )
        .orderBy(asc(galleryEvents.id))
        .limit(CLEANUP_BATCH)
        .for('update', { skipLocked: true });
      if (rows.length === 0) {
        return 0;
      }
      await tx.delete(galleryEvents).where(
        inArray(
          galleryEvents.id,
          rows.map((row) => row.id),
        ),
      );
      return rows.length;
    });
    removed += ids;
    if (ids < CLEANUP_BATCH) {
      break;
    }
  }
  return removed;
}

async function listDirectories(absolute: string): Promise<string[]> {
  try {
    const entries = await readdir(absolute, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

async function isFresh(absolute: string, now: Date): Promise<boolean> {
  try {
    return now.getTime() - (await stat(absolute)).mtime.getTime() < FRESH_FILE_MS;
  } catch {
    return true;
  }
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * Pastas `clients/<id>/galerias/<ulid>` sem galeria (a exclusão da galeria apaga a pasta depois do
 * commit; o que falhou fica aqui) e, nas que existem, os `.zip` sem pedido ativo (o arquivo de um
 * pedido vencido que não saiu do disco). A pasta do cliente excluído é da varredura da LGPD
 * (`sweepOrphanClientFolders`); o temporário do .zip em `tmp/` sai com a limpeza de hora em hora.
 */
async function sweepGalleryFolders(
  now: Date,
  logger: Logger,
): Promise<{ folders: number; zips: number }> {
  const storage = getStorage();
  let folders = 0;
  let zips = 0;
  for (const clientDir of await listDirectories(resolveStoragePath('clients'))) {
    if (!/^\d+$/.test(clientDir)) continue;
    const clientId = Number(clientDir);
    const base = `clients/${clientId}/galerias`;
    const galleryDirs = (await listDirectories(resolveStoragePath(base))).filter((name) =>
      ULID.test(name),
    );
    if (galleryDirs.length === 0) continue;
    const known = await getDb()
      .select({ ulid: galleries.ulid })
      .from(galleries)
      .where(
        and(
          tenantScope(systemContext(), galleries.clientId),
          eq(galleries.clientId, clientId),
          inArray(galleries.ulid, galleryDirs),
        ),
      );
    const existing = new Set(known.map((row) => row.ulid));
    for (const name of galleryDirs) {
      const folder = galleryStorageFolder(clientId, name);
      if (!existing.has(name)) {
        if (await isFresh(resolveStoragePath(folder), now)) continue;
        try {
          await storage.removeTree(folder);
          folders += 1;
        } catch (error) {
          logger.warn({ err: error }, 'Limpeza das galerias: pasta sem galeria não saiu do disco');
        }
        continue;
      }
      let entries: string[] = [];
      try {
        entries = (await readdir(resolveStoragePath(`${folder}/zip`))).filter((file) =>
          /^[0-9A-HJKMNP-TV-Z]{26}\.zip$/.test(file),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (entries.length === 0) continue;
      const active = await getDb()
        .select({ ulid: galleryDownloads.ulid })
        .from(galleryDownloads)
        .where(
          and(
            tenantScope(systemContext(), galleryDownloads.clientId),
            inArray(
              galleryDownloads.ulid,
              entries.map((file) => file.slice(0, 26)),
            ),
            inArray(galleryDownloads.status, [
              GalleryDownloadStatus.Pending,
              GalleryDownloadStatus.Ready,
            ]),
          ),
        );
      const keep = new Set(active.map((row) => row.ulid));
      for (const file of entries) {
        const relative = `${folder}/zip/${file}`;
        if (keep.has(file.slice(0, 26)) || (await isFresh(resolveStoragePath(relative), now))) {
          continue;
        }
        try {
          if (await storage.remove(relative)) zips += 1;
        } catch (error) {
          logger.warn({ err: error }, 'Limpeza das galerias: .zip sem pedido não saiu do disco');
        }
      }
    }
  }
  return { folders, zips };
}

export interface GalleryCleanupResult {
  ran: boolean;
  suspended?: 'pending' | 'invalid';
  proofsPurged: number;
  proofFiles: number;
  events: number;
  folders: number;
  zipFiles: number;
  /** Galerias com fotos apagadas pelo tempo de guarda (ESPEC-FASE-5, G.4). */
  mediaPurged: number;
  /** Fotos que saíram do servidor nesta passada. */
  purgedPhotos: number;
  /** Arquivos de fotos já apagadas que ficaram no disco e saíram agora. */
  purgeRetried: number;
}

/** A limpeza diária `gallery-cleanup` (agendador `galerias-limpeza`). Só contagens no resultado. */
export async function runGalleryCleanup(options: {
  now?: Date;
  logger: Logger;
}): Promise<GalleryCleanupResult> {
  const now = options.now ?? new Date();
  const log = options.logger;
  const suspended = await restoreSuspension('galerias-limpeza', log);
  if (suspended !== null) {
    return {
      ran: false,
      suspended,
      proofsPurged: 0,
      proofFiles: 0,
      events: 0,
      folders: 0,
      zipFiles: 0,
      mediaPurged: 0,
      purgedPhotos: 0,
      purgeRetried: 0,
    };
  }
  // Primeiro o que ficou da passada anterior; depois as galerias vencidas (no máximo 50).
  const purgeRetried = await retryPurgedFiles(now, log);
  const purged = await purgeDueGalleryMedia(now, log);
  const proofs = await purgeClosedProofs(now, log);
  const events = await purgeOldEvents(now);
  const swept = await sweepGalleryFolders(now, log);
  const result: GalleryCleanupResult = {
    ran: true,
    proofsPurged: proofs.items,
    proofFiles: proofs.files,
    events,
    folders: swept.folders,
    zipFiles: swept.zips,
    mediaPurged: purged.galleries,
    purgedPhotos: purged.photos,
    purgeRetried,
  };
  log.info(result, 'Limpeza das galerias concluída');
  return result;
}

// ---------------------------------------------------------------------------
// Tempo de guarda (ESPEC-FASE-5, G.4; trilha G2)

interface PurgeRecipient {
  id: number;
  name: string;
  email: string;
  /** Owner ou admin (`galleries.purge`): pode ligar "Guardar até eu excluir". */
  canHold: boolean;
}

/**
 * Quem recebe o aviso das fotos que saem: owner e admin com o módulo Galerias, mais os gestores
 * vinculados ao cliente com o módulo. Um aviso por pessoa (sem repetir quem está nas duas listas).
 */
async function purgeNoticeRecipients(clientId: number): Promise<PurgeRecipient[]> {
  const db = getDb();
  const active = and(
    eq(users.isActive, true),
    isNull(users.deletedAt),
    eq(users.type, UserType.Agency),
    moduleGrantedSql(users.modules, AppModule.Galerias),
  );
  const managers = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(active, inArray(users.role, [RoleName.Owner, RoleName.Admin])))
    .orderBy(asc(users.id));
  const gestores = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(and(eq(clientUser.clientId, clientId), eq(clientUser.role, RoleName.Gestor), active))
    .orderBy(asc(users.id));
  const out = new Map<number, PurgeRecipient>();
  for (const person of managers) {
    out.set(person.id, { ...person, canHold: true });
  }
  for (const person of gestores) {
    if (!out.has(person.id)) {
      out.set(person.id, { ...person, canHold: false });
    }
  }
  return [...out.values()];
}

interface ClaimedNotice {
  clientId: number;
  clientUlid: string;
  clientName: string;
  galleryUlid: string;
  title: string;
  purgeAt: Date;
  stage: number;
}

function purgeDayLabel(date: Date): string {
  return formatIn(date, 'dd/MM/yyyy', GALLERY_PURGE_TIMEZONE);
}

/**
 * Avisos 15 e 1 dia antes das fotos saírem (09:00 em Recife). A data é a mais cedo ainda pendente;
 * o estágio é reivindicado por UPDATE condicional (duas passadas ao mesmo tempo nunca avisam duas
 * vezes). Uma notificação e um e-mail por pessoa, cliente e estágio; push por galeria.
 */
async function notifyUpcomingPurges(now: Date, logger: Logger): Promise<number> {
  const horizon = new Date(now.getTime() + 16 * DAY_MS);
  const candidates = await getDb()
    .select({ id: galleries.id, timezone: clients.timezone })
    .from(galleries)
    .innerJoin(clients, activeClient)
    .where(
      and(
        tenantScope(systemContext(), galleries.clientId),
        eq(galleries.status, GalleryStatus.Closed),
        eq(galleries.retentionHold, false),
        or(
          and(isNull(galleries.rawPurgedAt), lte(galleries.rawPurgeAfter, horizon)),
          and(isNull(galleries.deliveredPurgedAt), lte(galleries.deliveredPurgeAfter, horizon)),
        ),
      ),
    )
    .orderBy(asc(galleries.id))
    .limit(GALLERY_ROUTINE_BATCH);
  const claimed: ClaimedNotice[] = [];
  await eachCandidate(candidates, 'avisar fotos que saem', logger, async (candidate) =>
    withTransaction(async (tx) => {
      const gallery = await lockForRoutine(tx, candidate.id);
      if (gallery === null || gallery.status !== GalleryStatus.Closed || gallery.retentionHold) {
        return false;
      }
      const purgeAt = pendingPurgeAt(gallery);
      if (purgeAt === null) {
        return false;
      }
      const stage = nextPurgeNotice({ now, purgeAt, currentStage: gallery.purgeNoticeStage });
      if (stage === null) {
        return false;
      }
      const updated = await tx
        .update(galleries)
        .set({ purgeNoticeStage: stage })
        .where(
          and(
            eq(galleries.id, gallery.id),
            eq(galleries.purgeNoticeStage, gallery.purgeNoticeStage),
          ),
        )
        .returning({ id: galleries.id });
      if (updated.length === 0) {
        return false;
      }
      const [client] = await tx
        .select({ ulid: clients.ulid, name: clients.name })
        .from(clients)
        .where(eq(clients.id, gallery.clientId))
        .limit(1);
      if (client === undefined) {
        return false;
      }
      claimed.push({
        clientId: gallery.clientId,
        clientUlid: client.ulid,
        clientName: client.name,
        galleryUlid: gallery.ulid,
        title: gallery.title,
        purgeAt,
        stage,
      });
      return true;
    }),
  );
  if (claimed.length === 0) {
    return 0;
  }
  const outbox = new MailOutbox();
  const groups = new Map<string, ClaimedNotice[]>();
  for (const notice of claimed) {
    const key = `${notice.clientId}:${notice.stage}`;
    groups.set(key, [...(groups.get(key) ?? []), notice]);
  }
  for (const notices of groups.values()) {
    const first = notices[0];
    if (first === undefined) {
      continue;
    }
    const daysBefore =
      GALLERY_PURGE_NOTICE_DAYS[Math.min(first.stage, GALLERY_PURGE_NOTICE_DAYS.length) - 1] ?? 1;
    try {
      const people = await purgeNoticeRecipients(first.clientId);
      for (const person of people) {
        await insertNotification(getDb(), NotificationType.GalleryPurgeScheduled, person.id, {
          client_ulid: first.clientUlid,
          stage: first.stage,
          galleries: notices.map((notice) => ({
            gallery_ulid: notice.galleryUlid,
            gallery_title: notice.title,
            purge_at: notice.purgeAt.toISOString(),
          })),
          can_hold: person.canHold,
        });
        outbox.add(
          'gallery-purge-scheduled',
          person.email,
          {
            recipientName: person.name,
            clientName: first.clientName,
            daysBefore,
            galleries: notices.map((notice) => ({
              title: notice.title,
              purgeDate: purgeDayLabel(notice.purgeAt),
            })),
            canHold: person.canHold,
            panelUrl:
              notices.length === 1
                ? galleryPanelUrl(first.galleryUlid, 'configuracoes')
                : `${getEnv().APP_URL}/painel/configuracoes#galerias`,
          },
          { clientUlid: first.clientUlid },
        );
        if (await receivesAgencyPush(person.id, getDb())) {
          for (const notice of notices) {
            outbox.push(
              person.id,
              galleryPurgeScheduledPush({
                clientName: notice.clientName,
                galleryTitle: notice.title,
                galleryUlid: notice.galleryUlid,
                purgeDateLabel: formatIn(notice.purgeAt, 'dd/MM', GALLERY_PURGE_TIMEZONE),
                stage: notice.stage,
              }),
              { clientUlid: notice.clientUlid },
            );
          }
        }
      }
    } catch (error) {
      logger.warn(
        { err: error, etapa: 'avisar fotos que saem' },
        'Rotina das galerias: o aviso de fotos que saem não foi gravado para um cliente',
      );
    }
  }
  await flushOutbox(outbox, logger, 'avisos do tempo de guarda');
  return claimed.length;
}

/** Os dias antes de cada estágio do aviso (1 → 15 dias, 2 → 1 dia). */
const GALLERY_PURGE_NOTICE_DAYS = Object.freeze([...GALLERY_LIMITS.purgeNoticeStages]);

/**
 * As galerias cujas datas venceram (no máximo 50 por passada, uma por transação, travada
 * `SKIP LOCKED`): confere de novo na transação (encerrada, sem "Guardar até eu excluir", data
 * vencida) e apaga pelo núcleo; os arquivos saem depois do commit.
 */
async function purgeDueGalleryMedia(
  now: Date,
  logger: Logger,
): Promise<{ galleries: number; photos: number }> {
  const candidates = await getDb()
    .select({ id: galleries.id, timezone: clients.timezone })
    .from(galleries)
    .innerJoin(clients, activeClient)
    .where(
      and(
        tenantScope(systemContext(), galleries.clientId),
        eq(galleries.status, GalleryStatus.Closed),
        eq(galleries.retentionHold, false),
        or(
          and(isNull(galleries.rawPurgedAt), lte(galleries.rawPurgeAfter, now)),
          and(isNull(galleries.deliveredPurgedAt), lte(galleries.deliveredPurgeAfter, now)),
        ),
      ),
    )
    .orderBy(asc(galleries.id))
    .limit(GALLERY_LIMITS.purgeBatch);
  let photos = 0;
  const { done } = await eachCandidate(
    candidates,
    'apagar fotos vencidas',
    logger,
    async (candidate) => {
      const outcome = await withTransaction(async (tx) => {
        const gallery = await lockForRoutine(tx, candidate.id);
        if (gallery === null || gallery.status !== GalleryStatus.Closed || gallery.retentionHold) {
          return null;
        }
        const scope = duePurgeScope(gallery, now);
        if (scope === null) {
          return null;
        }
        const result = await purgeGalleryMediaInTx(tx, gallery, scope, {
          userId: null,
          origin: 'guarda',
          now,
        });
        await assertClientActive(tx, gallery.clientId);
        return result;
      });
      if (outcome === null) {
        return false;
      }
      photos += outcome.deleted;
      await removePurgedFiles(outcome.files, logger);
      return true;
    },
  );
  return { galleries: done, photos };
}

/**
 * Fotos já apagadas de galerias (nos últimos 30 dias) cujo arquivo ficou no disco porque a remoção
 * depois do commit falhou: saem agora. Só contagens no resultado.
 */
async function retryPurgedFiles(now: Date, logger: Logger): Promise<number> {
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const rows = await getDb()
    .select()
    .from(mediaAssets)
    .where(
      and(
        isNotNull(mediaAssets.deletedAt),
        gt(mediaAssets.deletedAt, since),
        sql`exists (
          select 1 from gallery_items gi
          join galleries g on g.id = gi.gallery_id
          where (gi.media_asset_id = ${mediaAssets.id} or gi.final_media_asset_id = ${mediaAssets.id})
            and (g.raw_purged_at is not null or g.delivered_purged_at is not null)
        )`,
      ),
    )
    .orderBy(asc(mediaAssets.id))
    .limit(CLEANUP_BATCH);
  const storage = getStorage();
  let removed = 0;
  for (const asset of rows) {
    try {
      if (asset.localPath === null || (await storage.stat(asset.localPath)) === null) {
        continue;
      }
      await deleteAssetFiles(asset);
      removed += 1;
    } catch (error) {
      logger.warn(
        { err: error, media_ulid: asset.ulid },
        'Limpeza das galerias: arquivo de foto apagada ficou para a próxima passada',
      );
    }
  }
  return removed;
}

/** Texto do aviso no painel (para a tela de notificações): mesmo do e-mail. */
export const PURGE_NOTICE_TAILS = Object.freeze({
  manager: GALLERY_MESSAGES.purgeScheduledManagerTail,
  owner: GALLERY_MESSAGES.purgeScheduledOwnerTail,
});
