import 'server-only';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import {
  clients,
  imageConsentMedia,
  imageConsents,
  MorphType,
  postMedia,
  posts,
} from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { createLogger, type Logger } from '@/server/lib/logger';
import { displayTimezone } from '@/server/modules/clients/queries';
import {
  restoreInvalidMessage,
  restoreListState,
  restorePendingMessage,
} from '@/server/modules/publishing/restore-list';
import { PostStatus } from '@/shared/enums';
import { addCalendarDays, localDateIn } from '@/shared/rules/agency-time';
import { CONSENT_LIMITS, isExpiredOn, isExpiringSoon } from '@/shared/rules/consents';
import {
  type ConsentNoticeCounts,
  type ConsentRecipient,
  consentManagersOf,
  recordConsentNotifications,
  sendConsentNotices,
} from './notify';
import {
  clientBasicsOf,
  clientToday,
  lockConsentById,
  mediaIdsOfConsent,
  pendingTakedownPostIds,
  postIdsUsingMedia,
} from './records';
import { lockUsage, UsageChangedError, withdrawPostsForMedia, withUsageRetries } from './withdraw';

const moduleLog = createLogger({ component: 'consents-routine' });

/**
 * Rotina `conferir-autorizacoes` (ESPEC-FASE-5, C.6; a função é da trilha C1, a agenda — job
 * `run-consent-check`, fila `default`, 09:23 UTC — é da X2). Contexto de sistema explícito.
 *
 * 1. **Vencendo:** termo válido (com arquivo, não revogado) que vence em até 15 dias no fuso do
 *    cliente, com mídia em post aguardando o cliente, aprovado ou agendado → notificação e e-mail
 *    para quem cuida das autorizações do cliente; `expiry_warned_at` reivindicado por `UPDATE …
 *    WHERE expiry_warned_at IS NULL` (duas execuções nunca avisam duas vezes). Sem post dependendo,
 *    pula sem marcar (avisa quando algum passar a depender).
 * 2. **Vencido:** `valid_until` antes de hoje no fuso do cliente e `expired_processed_at` nulo → uma
 *    transação por termo: trava posts → mídias → termo (A.8), confere de novo, tira os posts do
 *    fluxo (`withdrawPostsForMedia`, motivo `expired`), avisa e grava `expired_processed_at`.
 *
 * Lotes de 50 (`CONSENT_LIMITS.routineBatch`) com cursor por id; cliente arquivado fica de fora;
 * cliente excluído no meio (cascata) conta como pulado. Para enquanto a lista do
 * `posts:before-restore` estiver pendente ou ilegível. O resultado tem **só contagens**
 * (`withoutClientText`); nome de pessoa nunca sai daqui.
 */
export interface ConsentCheckResult {
  warned: number;
  expired: number;
  drafted: number;
  takedown: number;
  notified: number;
  skipped: number;
  failed: number;
  suspended: 'pending' | 'invalid' | null;
}

interface Candidate {
  id: number;
  ulid: string;
  clientId: number;
  validUntil: string;
  timezone: string | null;
}

async function candidates(
  kind: 'warn' | 'expire',
  afterId: number,
  now: Date,
): Promise<Candidate[]> {
  const ctx = systemContext();
  // Janela larga em UTC; o dia de cada cliente é conferido depois, no fuso dele.
  const utcToday = now.toISOString().slice(0, 10);
  const window =
    kind === 'warn'
      ? and(
          isNull(imageConsents.expiryWarnedAt),
          isNotNull(imageConsents.filePath),
          lte(
            imageConsents.validUntil,
            addCalendarDays(utcToday, CONSENT_LIMITS.expiryWarningDays + 1),
          ),
          sql`${imageConsents.validUntil} >= ${addCalendarDays(utcToday, -1)}`,
        )
      : and(
          isNull(imageConsents.expiredProcessedAt),
          sql`${imageConsents.validUntil} < ${addCalendarDays(utcToday, 1)}`,
        );
  const rows = await getDb()
    .select({
      id: imageConsents.id,
      ulid: imageConsents.ulid,
      clientId: imageConsents.clientId,
      validUntil: imageConsents.validUntil,
      timezone: clients.timezone,
    })
    .from(imageConsents)
    .innerJoin(clients, and(eq(clients.id, imageConsents.clientId), isNull(clients.deletedAt)))
    .where(
      and(
        tenantScope(ctx, imageConsents.clientId),
        isNull(imageConsents.revokedAt),
        isNotNull(imageConsents.validUntil),
        gt(imageConsents.id, afterId),
        window,
      ),
    )
    .orderBy(asc(imageConsents.id))
    .limit(CONSENT_LIMITS.routineBatch);
  return rows.flatMap((row) =>
    row.validUntil === null ? [] : [{ ...row, validUntil: row.validUntil }],
  );
}

/** Posts aguardando o cliente, aprovados ou agendados que usam as mídias do termo. */
async function dependentPostCount(consentId: number): Promise<number> {
  const [row] = await getDb()
    .select({ total: sql<number>`count(distinct ${posts.id})` })
    .from(imageConsentMedia)
    .innerJoin(postMedia, eq(postMedia.mediaAssetId, imageConsentMedia.mediaAssetId))
    .innerJoin(posts, and(eq(posts.id, postMedia.postId), isNull(posts.deletedAt)))
    .where(
      and(
        eq(imageConsentMedia.imageConsentId, consentId),
        inArray(posts.status, [
          PostStatus.AwaitingClient,
          PostStatus.Approved,
          PostStatus.Scheduled,
        ]),
      ),
    );
  return Number(row?.total ?? 0);
}

async function warnOne(candidate: Candidate, now: Date, result: ConsentCheckResult, log: Logger) {
  const today = localDateIn(now, displayTimezone(candidate.timezone));
  if (!isExpiringSoon(candidate.validUntil, today)) {
    return;
  }
  const postCount = await dependentPostCount(candidate.id);
  if (postCount === 0) {
    result.skipped += 1;
    return;
  }
  const notice: { recipients: ConsentRecipient[]; client: { ulid: string; name: string } | null } =
    {
      recipients: [],
      client: null,
    };
  const counts: ConsentNoticeCounts = {
    postCount,
    takedownCount: 0,
    validUntil: candidate.validUntil,
  };
  const claimed = await withTransaction(async (tx) => {
    const [row] = await tx
      .update(imageConsents)
      .set({ expiryWarnedAt: now })
      .where(
        and(
          eq(imageConsents.id, candidate.id),
          isNull(imageConsents.expiryWarnedAt),
          isNull(imageConsents.revokedAt),
          eq(imageConsents.validUntil, candidate.validUntil),
        ),
      )
      .returning({ id: imageConsents.id });
    if (row === undefined) {
      return false;
    }
    const basics = await clientBasicsOf(tx, candidate.clientId);
    if (basics === null || basics.archived) {
      return false;
    }
    const client = { ulid: basics.ulid, name: basics.name };
    notice.client = client;
    notice.recipients = await consentManagersOf(tx, candidate.clientId);
    await recordConsentNotifications(
      tx,
      'expiring',
      notice.recipients,
      { client, consentUlid: candidate.ulid },
      counts,
    );
    return true;
  });
  if (!claimed || notice.client === null) {
    result.skipped += 1;
    return;
  }
  result.warned += 1;
  const sent = await sendConsentNotices(
    'expiring',
    notice.recipients,
    { client: notice.client, consentUlid: candidate.ulid },
    counts,
  );
  result.notified += sent.queued;
  log.info(
    { consent_ulid: candidate.ulid, recipients: notice.recipients.length },
    'Aviso de autorização de imagem vencendo',
  );
}

async function expireOne(candidate: Candidate, now: Date, result: ConsentCheckResult, log: Logger) {
  const today = localDateIn(now, displayTimezone(candidate.timezone));
  if (!isExpiredOn(candidate.validUntil, today)) {
    return;
  }
  const ctx = systemContext();
  const notice: {
    recipients: ConsentRecipient[];
    client: { ulid: string; name: string } | null;
    counts: ConsentNoticeCounts;
  } = {
    recipients: [],
    client: null,
    counts: { postCount: 0, takedownCount: 0, validUntil: candidate.validUntil },
  };
  const outcome = await withUsageRetries(
    async (db) => {
      const mediaIds = await mediaIdsOfConsent(db, candidate.id);
      return { mediaIds, postIds: await postIdsUsingMedia(db, mediaIds) };
    },
    async (tx, usage) => {
      const locked = await lockUsage(tx, usage.mediaIds, usage.postIds);
      const consent = await lockConsentById(tx, candidate.id);
      const again = await mediaIdsOfConsent(tx, candidate.id);
      if (
        again.length !== usage.mediaIds.length ||
        again.some((id, i) => id !== usage.mediaIds[i])
      ) {
        throw new UsageChangedError();
      }
      const basics = await clientBasicsOf(tx, consent.clientId);
      if (
        basics === null ||
        basics.archived ||
        consent.revokedAt !== null ||
        consent.expiredProcessedAt !== null ||
        !isExpiredOn(consent.validUntil, clientToday(basics, now))
      ) {
        return null;
      }
      const withdrawn = await withdrawPostsForMedia(tx, ctx, locked.posts, 'expired', now);
      const takedownCount = (await pendingTakedownPostIds(tx, consent.id)).length;
      await tx
        .update(imageConsents)
        .set({ expiredProcessedAt: now })
        .where(eq(imageConsents.id, consent.id));
      await recordActivity(
        {
          logName: 'ImageConsent',
          description: 'expired_processed',
          event: 'expired_processed',
          subject: { type: MorphType.ImageConsent, id: consent.id },
          causerId: null,
          properties: {
            client_id: consent.clientId,
            drafted_count: withdrawn.drafted,
            takedown_count: takedownCount,
          },
        },
        tx,
      );
      const client = { ulid: basics.ulid, name: basics.name };
      notice.client = client;
      notice.recipients = await consentManagersOf(tx, consent.clientId);
      notice.counts = {
        postCount: withdrawn.drafted,
        takedownCount,
        validUntil: consent.validUntil,
      };
      await recordConsentNotifications(
        tx,
        'expired',
        notice.recipients,
        { client, consentUlid: consent.ulid },
        notice.counts,
      );
      return withdrawn;
    },
    'A autorização ganhou uso novo durante a rotina; ela tenta de novo na próxima passada.',
  );
  if (outcome === null || notice.client === null) {
    result.skipped += 1;
    return;
  }
  result.expired += 1;
  result.drafted += outcome.drafted;
  result.takedown += notice.counts.takedownCount;
  const sent = await sendConsentNotices(
    'expired',
    notice.recipients,
    { client: notice.client, consentUlid: candidate.ulid },
    notice.counts,
  );
  result.notified += sent.queued;
  log.info(
    {
      consent_ulid: candidate.ulid,
      drafted: outcome.drafted,
      takedown: notice.counts.takedownCount,
    },
    'Autorização de imagem vencida: posts tirados do fluxo',
  );
}

export async function runConsentCheck(
  now: Date = new Date(),
  options: { logger?: Logger } = {},
): Promise<ConsentCheckResult> {
  const log = options.logger ?? moduleLog;
  const result: ConsentCheckResult = {
    warned: 0,
    expired: 0,
    drafted: 0,
    takedown: 0,
    notified: 0,
    skipped: 0,
    failed: 0,
    suspended: null,
  };
  const restore = await restoreListState();
  if (restore.kind !== 'none') {
    const why =
      restore.kind === 'pending' ? restorePendingMessage(restore.list) : restoreInvalidMessage();
    log.warn(
      { rotina: 'conferir-autorizacoes' },
      `Conferência das autorizações de imagem parada. ${why}`,
    );
    result.suspended = restore.kind;
    return result;
  }

  for (const kind of ['expire', 'warn'] as const) {
    let afterId = 0;
    for (;;) {
      const batch = await candidates(kind, afterId, now);
      if (batch.length === 0) {
        break;
      }
      for (const candidate of batch) {
        afterId = candidate.id;
        try {
          if (kind === 'expire') {
            await expireOne(candidate, now, result, log);
          } else {
            await warnOne(candidate, now, result, log);
          }
        } catch (error) {
          if (error instanceof NotFoundError) {
            // Termo ou cliente excluído no meio da rotina.
            result.skipped += 1;
            continue;
          }
          result.failed += 1;
          log.error(
            { consent_ulid: candidate.ulid, err: error, kind },
            'Conferência de uma autorização de imagem falhou; a próxima passada tenta de novo',
          );
        }
      }
      if (batch.length < CONSENT_LIMITS.routineBatch) {
        break;
      }
    }
  }
  return result;
}
