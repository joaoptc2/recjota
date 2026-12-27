import 'server-only';
import { and, eq, inArray } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { imageConsentPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { imageConsentMedia, imageConsents, MorphType, mediaAssets } from '@/server/db/schema';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { findMediaAssetByUlid, findMediaAssetsByUlids } from '@/server/modules/media/queries';
import { PatientPresence, PostStatus } from '@/shared/enums';
import {
  CONSENT_MESSAGES,
  coverageBlocksPublishing,
  hasPatient,
  withdrawSummary,
} from '@/shared/rules/consents';
import { consentLinkSchema, consentUnlinkSchema } from '@/shared/schemas/consents';
import {
  clientBasicsOf,
  clientToday,
  coverageOf,
  findConsentByUlid,
  linkedConsentsOfMedia,
  postIdsUsingMedia,
  statusOf,
} from '../records';
import {
  lockUsage,
  type WithdrawResult,
  withdrawPostsForMedia,
  withUsageRetries,
} from '../withdraw';

/**
 * Ligar e desligar mídias de um termo (ESPEC-FASE-5, C.4, CFM-D9, CFM-D10 e CFM-D13; trilha C1).
 * `imageConsentPolicy.link` (`consents.manage` no cliente, agência). Mídia e termo do mesmo cliente
 * (o gatilho `image_consent_media_same_client` também recusa).
 *
 * Travas (A.8): posts que usam as mídias → mídias (`FOR UPDATE`, por id) → termo → vínculo. Ligar
 * trava o termo em `FOR SHARE` (duas ligações no mesmo termo andam juntas; a revogação espera);
 * desligar, em `FOR UPDATE`.
 */

function mediaBatchFeedback(count: number): string {
  return count === 1 ? CONSENT_MESSAGES.linkedOne : CONSENT_MESSAGES.linked;
}

export interface LinkOutcome {
  consentUlid: string;
  clientUlid: string;
  linked: number;
  alreadyLinked: number;
  /** Mídias que estavam "Sem classificação" e viraram "Anonimizado". */
  raised: number;
  withdrawn: WithdrawResult;
  message: string;
}

/**
 * "Ligar autorização" (até 50 mídias de uma vez). Mídia "Sem classificação" passa a "Anonimizado"
 * (com quem e quando); "Sem paciente" → 409 (a marcação muda antes). Termo revogado ou vencido → 409;
 * incompleto pode ser ligado (não vale até o arquivo chegar). Quando a mídia sobe para paciente e
 * continua sem termo válido (o termo ligado está incompleto), os posts dela saem do fluxo.
 */
export async function linkConsentMedia(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<LinkOutcome> {
  const actor = requireContextUser(ctx);
  const data = parseInput(consentLinkSchema, input);
  const found = await findConsentByUlid(data.consentUlid);
  assertCan(ctx, imageConsentPolicy, 'link', found);
  const client = await clientBasicsOf(getDb(), found.clientId);
  if (client === null || client.archived) {
    throw new NotFoundError(CONSENT_MESSAGES.clientArchived);
  }
  const media = await findMediaAssetsByUlids(data.mediaUlids);
  if (media.length !== data.mediaUlids.length) {
    throw new NotFoundError(CONSENT_MESSAGES.linkMediaNotFound);
  }
  if (media.some((asset) => asset.clientId !== found.clientId)) {
    throw ValidationError.field('mediaUlids', CONSENT_MESSAGES.linkOtherClient);
  }
  const mediaIds = media.map((asset) => asset.id).sort((a, b) => a - b);

  const result = await withUsageRetries(
    (db) => postIdsUsingMedia(db, mediaIds),
    async (tx, postIds) => {
      const usage = await lockUsage(tx, mediaIds, postIds);
      const [consent] = await tx
        .select()
        .from(imageConsents)
        .where(eq(imageConsents.id, found.id))
        .limit(1)
        .for('share');
      if (consent === undefined) {
        throw new NotFoundError(CONSENT_MESSAGES.notFound);
      }
      assertCan(ctx, imageConsentPolicy, 'link', consent);
      const today = clientToday(client, now);
      const status = statusOf(consent, today);
      if (status === 'revoked') {
        throw new ConflictError(CONSENT_MESSAGES.linkRevoked, { code: 'consent_revoked' });
      }
      if (status === 'expired') {
        throw new ConflictError(CONSENT_MESSAGES.linkExpired, { code: 'consent_expired' });
      }
      if (
        usage.media.length !== mediaIds.length ||
        usage.media.some((row) => row.deletedAt !== null)
      ) {
        throw new NotFoundError(CONSENT_MESSAGES.linkMediaNotFound);
      }
      if (usage.media.some((row) => row.patientPresence === PatientPresence.None)) {
        throw new ConflictError(CONSENT_MESSAGES.linkNoPatient, { code: 'media_no_patient' });
      }

      const inserted = await tx
        .insert(imageConsentMedia)
        .values(
          usage.media.map((row) => ({
            clientId: consent.clientId,
            imageConsentId: consent.id,
            mediaAssetId: row.id,
            createdBy: actor.id,
          })),
        )
        .onConflictDoNothing({
          target: [imageConsentMedia.imageConsentId, imageConsentMedia.mediaAssetId],
        })
        .returning({ mediaAssetId: imageConsentMedia.mediaAssetId });

      const raisedIds = usage.media
        .filter((row) => row.patientPresence === PatientPresence.Unknown)
        .map((row) => row.id);
      if (raisedIds.length > 0) {
        await tx
          .update(mediaAssets)
          .set({
            patientPresence: PatientPresence.Anonymized,
            patientPresenceSetBy: actor.id,
            patientPresenceSetAt: now,
          })
          .where(inArray(mediaAssets.id, raisedIds));
      }

      // Mídia que subiu para paciente sem termo válido (o termo ligado está incompleto, ou outro
      // ligado foi revogado ou venceu): os posts dela saem do fluxo.
      const linked = await linkedConsentsOfMedia(tx, raisedIds, { forShare: true });
      const uncovered = new Set(
        raisedIds.filter((id) =>
          coverageBlocksPublishing(
            coverageOf(PatientPresence.Anonymized, linked.get(id), today).kind,
          ),
        ),
      );
      let withdrawn: WithdrawResult = {
        drafted: 0,
        takedown: 0,
        publishing: 0,
        draftedUlids: [],
        takedownUlids: [],
      };
      if (uncovered.size > 0) {
        const affected = await postsUsingAny(tx, [...uncovered]);
        withdrawn = await withdrawPostsForMedia(
          tx,
          ctx,
          usage.posts.filter(
            (post) => affected.has(post.id) && post.status !== PostStatus.Published,
          ),
          'presence',
          now,
        );
      }

      if (inserted.length > 0 || raisedIds.length > 0) {
        const linkedIds = new Set(inserted.map((row) => row.mediaAssetId));
        await recordActivity(
          {
            logName: 'ImageConsent',
            description: 'media_linked',
            event: 'media_linked',
            subject: { type: MorphType.ImageConsent, id: consent.id },
            causerId: actor.id,
            properties: {
              client_id: consent.clientId,
              consent_ulid: consent.ulid,
              media_ulids: media
                .filter((asset) => linkedIds.has(asset.id))
                .map((asset) => asset.ulid),
              raised_media_ulids: media
                .filter((asset) => raisedIds.includes(asset.id))
                .map((asset) => asset.ulid),
            },
          },
          tx,
        );
      }
      return { inserted: inserted.length, raised: raisedIds.length, withdrawn };
    },
    CONSENT_MESSAGES.linkRaced,
  );

  const summary = withdrawSummary(result.withdrawn);
  const base = mediaBatchFeedback(data.mediaUlids.length);
  return {
    consentUlid: found.ulid,
    clientUlid: client.ulid,
    linked: result.inserted,
    alreadyLinked: data.mediaUlids.length - result.inserted,
    raised: result.raised,
    withdrawn: result.withdrawn,
    message: summary === null ? base : `${base} ${summary}`,
  };
}

/** Posts que usam alguma das mídias (ids), dentro da transação (os posts já estão travados). */
async function postsUsingAny(
  tx: Parameters<typeof postIdsUsingMedia>[0],
  mediaIds: readonly number[],
): Promise<Set<number>> {
  return new Set(await postIdsUsingMedia(tx, mediaIds));
}

export interface UnlinkOutcome {
  consentUlid: string;
  clientUlid: string;
  withdrawn: WithdrawResult;
  message: string;
}

/**
 * "Desligar" uma mídia do termo. Mídia já publicada com o termo → 409 (a lista de retirada é
 * derivada do vínculo; para parar de usar, revoga-se). Depois de desligar, se a mídia tem paciente e
 * fica sem termo válido, os posts em andamento dela voltam a rascunho (CFM-D13).
 */
export async function unlinkConsentMedia(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<UnlinkOutcome> {
  requireContextUser(ctx);
  const data = parseInput(consentUnlinkSchema, input);
  const found = await findConsentByUlid(data.consentUlid);
  assertCan(ctx, imageConsentPolicy, 'link', found);
  const client = await clientBasicsOf(getDb(), found.clientId);
  if (client === null) {
    throw new NotFoundError(CONSENT_MESSAGES.notFound);
  }
  const asset = await findMediaAssetByUlid(data.mediaUlid).catch(() => {
    throw new NotFoundError(CONSENT_MESSAGES.linkMediaNotFound);
  });
  if (asset.clientId !== found.clientId) {
    throw new NotFoundError(CONSENT_MESSAGES.linkMediaNotFound);
  }

  const withdrawn = await withUsageRetries(
    (db) => postIdsUsingMedia(db, [asset.id]),
    async (tx, postIds) => {
      const usage = await lockUsage(tx, [asset.id], postIds);
      const [consent] = await tx
        .select()
        .from(imageConsents)
        .where(eq(imageConsents.id, found.id))
        .limit(1)
        .for('update');
      if (consent === undefined) {
        throw new NotFoundError(CONSENT_MESSAGES.notFound);
      }
      assertCan(ctx, imageConsentPolicy, 'link', consent);
      const media = usage.media[0];
      if (media === undefined) {
        throw new NotFoundError(CONSENT_MESSAGES.linkMediaNotFound);
      }
      if (usage.posts.some((post) => post.status === PostStatus.Published)) {
        throw new ConflictError(CONSENT_MESSAGES.unlinkPublished, { code: 'media_published' });
      }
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
        throw new ConflictError(CONSENT_MESSAGES.unlinkNotLinked, { code: 'media_not_linked' });
      }
      const today = clientToday(client, now);
      const linked = await linkedConsentsOfMedia(tx, [media.id], { forShare: true });
      const coverage = coverageOf(media.patientPresence, linked.get(media.id), today);
      const result =
        hasPatient(media.patientPresence) && coverageBlocksPublishing(coverage.kind)
          ? await withdrawPostsForMedia(tx, ctx, usage.posts, 'unlinked', now)
          : { drafted: 0, takedown: 0, publishing: 0, draftedUlids: [], takedownUlids: [] };
      await recordActivity(
        {
          logName: 'ImageConsent',
          description: 'media_unlinked',
          event: 'media_unlinked',
          subject: { type: MorphType.ImageConsent, id: consent.id },
          causerId: ctx.user?.id ?? null,
          properties: {
            client_id: consent.clientId,
            consent_ulid: consent.ulid,
            media_ulid: media.ulid,
          },
        },
        tx,
      );
      return result;
    },
    CONSENT_MESSAGES.unlinkRaced,
  );
  const summary = withdrawSummary(withdrawn);
  return {
    consentUlid: found.ulid,
    clientUlid: client.ulid,
    withdrawn,
    message:
      summary === null ? CONSENT_MESSAGES.unlinked : `${CONSENT_MESSAGES.unlinked} ${summary}`,
  };
}
