import 'server-only';
import { and, asc, eq, gte, inArray, isNotNull, type SQL, sql } from 'drizzle-orm';
import { type RequestContext, systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { activityLog, imageConsentMedia, imageConsents, mediaAssets } from '@/server/db/schema';
import { PatientPresence, PostStatus } from '@/shared/enums';
import {
  consentRestoreKey,
  coverageBlocksPublishing,
  hasPatient,
  parseConsentRestoreKey,
  parsePatientFlagKey,
  patientFlagKey,
  stricterPresence,
} from '@/shared/rules/consents';
import {
  deleteLockedConsent,
  removeConsentDirectory,
  revokeLockedConsent,
} from './actions/consents';
import {
  clientBasicsOf,
  clientToday,
  coverageOf,
  linkedConsentsOfMedia,
  lockConsentById,
  mediaIdsOfConsent,
  postIdsUsingMedia,
} from './records';
import { lockUsage, UsageChangedError, withdrawPostsForMedia, withUsageRetries } from './withdraw';

/**
 * As autorizações de imagem na guarda de restauração (ESPEC-FASE-5, C.7; a trilha X1 liga ao
 * `posts:before-restore` e ao `posts:after-restore`, campos opcionais `imageConsents` e
 * `mediaPatientFlags` da `RevokedAccess`, em `WEBAPP_ONLY_REVOKED_KINDS`).
 *
 * - `collectConsentRevocations`, no banco que esteve no ar: termos **revogados**, **excluídos**
 *   (auditoria `deleted` com o ULID) e mídias **desligadas** (auditoria `media_unlinked`, só se o
 *   vínculo não voltou) depois do ponto; e as mídias cuja marcação **subiu** para paciente depois do
 *   ponto (`<ULID>:<marcação>`). Com o banco voltando, o termo revogado voltaria a valer e a mídia
 *   voltaria a "Sem classificação".
 * - `reapplyConsentRevocations`, no banco restaurado: revoga e exclui de novo (o arquivo do termo
 *   excluído sai do disco), desliga de novo e devolve a marcação mais restrita; os posts afetados
 *   saem do fluxo como na tela (`withdrawPostsForMedia`). Idempotente; o que não existe no banco
 *   restaurado (criado depois do ponto) conta como `missing`.
 */

export interface ConsentRevocations {
  imageConsents: string[];
  mediaPatientFlags: string[];
}

const since = (column: Parameters<typeof gte>[0], at: Date | null): SQL | undefined =>
  at === null ? undefined : gte(column, at);

export async function collectConsentRevocations(
  ctx: RequestContext,
  at: Date | null,
  db: DbOrTx = getDb(),
): Promise<ConsentRevocations> {
  const revoked = await db
    .select({ ulid: imageConsents.ulid })
    .from(imageConsents)
    .where(
      and(
        tenantScope(ctx, imageConsents.clientId),
        isNotNull(imageConsents.revokedAt),
        since(imageConsents.revokedAt, at),
      ),
    )
    .orderBy(asc(imageConsents.id));
  const audits = await db
    .select({ event: activityLog.event, properties: activityLog.properties })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.logName, 'ImageConsent'),
        inArray(activityLog.event, ['deleted', 'media_unlinked']),
        since(activityLog.createdAt, at),
      ),
    )
    .orderBy(asc(activityLog.id));
  const keys = new Set<string>(
    revoked.map((row) =>
      consentRestoreKey({ action: 'revoked', consentUlid: row.ulid, mediaUlid: null }),
    ),
  );
  for (const audit of audits) {
    const consentUlid = audit.properties?.consent_ulid;
    if (typeof consentUlid !== 'string') {
      continue;
    }
    if (audit.event === 'deleted') {
      keys.add(consentRestoreKey({ action: 'deleted', consentUlid, mediaUlid: null }));
      continue;
    }
    const mediaUlid = audit.properties?.media_ulid;
    if (typeof mediaUlid !== 'string') {
      continue;
    }
    // Ligada de novo depois do desligamento: nada a desfazer.
    const [stillLinked] = await db
      .select({ id: imageConsentMedia.id })
      .from(imageConsentMedia)
      .innerJoin(imageConsents, eq(imageConsents.id, imageConsentMedia.imageConsentId))
      .innerJoin(mediaAssets, eq(mediaAssets.id, imageConsentMedia.mediaAssetId))
      .where(and(eq(imageConsents.ulid, consentUlid), eq(mediaAssets.ulid, mediaUlid)))
      .limit(1);
    if (stillLinked === undefined) {
      keys.add(consentRestoreKey({ action: 'unlinked', consentUlid, mediaUlid }));
    }
  }
  const raised = await db
    .select({ ulid: mediaAssets.ulid, presence: mediaAssets.patientPresence })
    .from(mediaAssets)
    .where(
      and(
        tenantScope(ctx, mediaAssets.clientId),
        inArray(mediaAssets.patientPresence, [
          PatientPresence.Anonymized,
          PatientPresence.Recognizable,
        ]),
        isNotNull(mediaAssets.patientPresenceSetAt),
        since(mediaAssets.patientPresenceSetAt, at),
      ),
    )
    .orderBy(asc(mediaAssets.id));
  return {
    imageConsents: [...keys].filter((key) => parseConsentRestoreKey(key) !== null),
    mediaPatientFlags: raised.map((row) => patientFlagKey(row.ulid, row.presence)),
  };
}

export interface ConsentReapplyResult {
  revoked: number;
  deleted: number;
  unlinked: number;
  flags: number;
  drafted: number;
  missing: number;
}

async function consentIdByUlid(ulid: string): Promise<number | null> {
  const [row] = await getDb()
    .select({ id: imageConsents.id })
    .from(imageConsents)
    .where(eq(imageConsents.ulid, ulid))
    .limit(1);
  return row?.id ?? null;
}

async function mediaByUlid(ulid: string) {
  const [row] = await getDb()
    .select({ id: mediaAssets.id, clientId: mediaAssets.clientId })
    .from(mediaAssets)
    .where(eq(mediaAssets.ulid, ulid))
    .limit(1);
  return row ?? null;
}

const RAISED_AGAIN =
  'A guarda de restauração não conseguiu travar o uso da autorização; rode de novo.';

export async function reapplyConsentRevocations(
  revoked: { imageConsents?: readonly string[]; mediaPatientFlags?: readonly string[] },
  now: Date = new Date(),
): Promise<ConsentReapplyResult> {
  const ctx = systemContext();
  const result: ConsentReapplyResult = {
    revoked: 0,
    deleted: 0,
    unlinked: 0,
    flags: 0,
    drafted: 0,
    missing: 0,
  };
  for (const key of revoked.imageConsents ?? []) {
    const item = parseConsentRestoreKey(key);
    if (item === null) {
      continue;
    }
    const consentId = await consentIdByUlid(item.consentUlid);
    if (consentId === null) {
      result.missing += 1;
      continue;
    }
    if (item.action === 'unlinked') {
      const media = item.mediaUlid === null ? null : await mediaByUlid(item.mediaUlid);
      if (media === null) {
        result.missing += 1;
        continue;
      }
      const drafted = await withUsageRetries(
        (db) => postIdsUsingMedia(db, [media.id]),
        async (tx, postIds) => {
          const usage = await lockUsage(tx, [media.id], postIds);
          const consent = await lockConsentById(tx, consentId);
          const removed = await tx
            .delete(imageConsentMedia)
            .where(
              and(
                eq(imageConsentMedia.imageConsentId, consent.id),
                eq(imageConsentMedia.mediaAssetId, media.id),
              ),
            )
            .returning({ id: imageConsentMedia.id });
          if (removed.length === 0) {
            return null;
          }
          const row = usage.media[0];
          const client = await clientBasicsOf(tx, consent.clientId);
          if (row === undefined || client === null) {
            return 0;
          }
          const linked = await linkedConsentsOfMedia(tx, [row.id], { forShare: true });
          const coverage = coverageOf(
            row.patientPresence,
            linked.get(row.id),
            clientToday(client, now),
          );
          if (!hasPatient(row.patientPresence) || !coverageBlocksPublishing(coverage.kind)) {
            return 0;
          }
          const withdrawn = await withdrawPostsForMedia(tx, ctx, usage.posts, 'unlinked', now);
          return withdrawn.drafted;
        },
        RAISED_AGAIN,
      );
      if (drafted !== null) {
        result.unlinked += 1;
        result.drafted += drafted;
      }
      continue;
    }
    const outcome = await withUsageRetries(
      async (db) => {
        const mediaIds = await mediaIdsOfConsent(db, consentId);
        return { mediaIds, postIds: await postIdsUsingMedia(db, mediaIds) };
      },
      async (tx, usage) => {
        const locked = await lockUsage(tx, usage.mediaIds, usage.postIds);
        const consent = await lockConsentById(tx, consentId);
        const again = await mediaIdsOfConsent(tx, consentId);
        if (
          again.length !== usage.mediaIds.length ||
          again.some((id, i) => id !== usage.mediaIds[i])
        ) {
          throw new UsageChangedError();
        }
        if (item.action === 'revoked') {
          if (consent.revokedAt !== null) {
            return null;
          }
          const done = await revokeLockedConsent(
            tx,
            ctx,
            { consent, posts: locked.posts },
            'Revogada de novo depois da restauração do banco.',
            now,
          );
          return { drafted: done.withdrawn.drafted, directory: null };
        }
        const done = await deleteLockedConsent(
          tx,
          ctx,
          { consent, posts: locked.posts },
          usage.mediaIds.length,
          now,
          { ignorePendingTakedowns: true },
        );
        return { drafted: done.withdrawn.drafted, directory: done.directory };
      },
      RAISED_AGAIN,
    );
    if (outcome === null) {
      continue;
    }
    result.drafted += outcome.drafted;
    if (item.action === 'revoked') {
      result.revoked += 1;
    } else {
      result.deleted += 1;
      if (outcome.directory !== null) {
        await removeConsentDirectory(outcome.directory, item.consentUlid);
      }
    }
  }

  for (const key of revoked.mediaPatientFlags ?? []) {
    const flag = parsePatientFlagKey(key);
    if (flag === null) {
      continue;
    }
    const media = await mediaByUlid(flag.mediaUlid);
    if (media === null) {
      result.missing += 1;
      continue;
    }
    const drafted = await withUsageRetries(
      (db) => postIdsUsingMedia(db, [media.id]),
      async (tx, postIds) => {
        const usage = await lockUsage(tx, [media.id], postIds);
        const row = usage.media[0];
        if (row === undefined) {
          return null;
        }
        const target = stricterPresence(row.patientPresence, flag.presence);
        if (target === row.patientPresence) {
          return null;
        }
        const client = await clientBasicsOf(tx, row.clientId);
        let count = 0;
        if (client !== null) {
          const linked = await linkedConsentsOfMedia(tx, [row.id], { forShare: true });
          const coverage = coverageOf(target, linked.get(row.id), clientToday(client, now));
          if (
            (target === PatientPresence.Recognizable && client.medical) ||
            coverageBlocksPublishing(coverage.kind)
          ) {
            const withdrawn = await withdrawPostsForMedia(
              tx,
              ctx,
              usage.posts.filter((post) => post.status !== PostStatus.Published),
              'presence',
              now,
            );
            count = withdrawn.drafted;
          }
        }
        await tx
          .update(mediaAssets)
          .set({ patientPresence: target, patientPresenceSetBy: null, patientPresenceSetAt: now })
          .where(eq(mediaAssets.id, row.id));
        return count;
      },
      RAISED_AGAIN,
    );
    if (drafted !== null) {
      result.flags += 1;
      result.drafted += drafted;
    }
  }
  return result;
}

/** Para a guarda dizer se há algo das autorizações no banco (`currentDatabaseIsEmpty`, X1). */
export async function anyConsentRows(db: DbOrTx = getDb()): Promise<boolean> {
  const result = await db.execute<{ found: boolean }>(
    sql`select exists (select 1 from image_consents) as found`,
  );
  return result.rows[0]?.found === true;
}
