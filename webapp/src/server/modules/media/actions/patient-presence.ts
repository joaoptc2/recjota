import 'server-only';
import { eq } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { mediaAssetPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { mediaAssets } from '@/server/db/schema';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import {
  clientBasicsOf,
  clientToday,
  coverageOf,
  linkedConsentsOfMedia,
  postIdsUsingMedia,
} from '@/server/modules/consents/records';
import {
  lockUsage,
  type WithdrawResult,
  withdrawPostsForMedia,
  withUsageRetries,
} from '@/server/modules/consents/withdraw';
import { AppModule, PatientPresence, PostStatus } from '@/shared/enums';
import {
  CONSENT_MESSAGES,
  coverageBlocksPublishing,
  isLoweringPresence,
  isRaisingPresence,
  type PatientPresenceOrigin,
  withdrawSummary,
} from '@/shared/rules/consents';
import { patientPresenceSchema } from '@/shared/schemas/consents';
import { findMediaAssetByUlid } from '../queries';

/**
 * "Paciente na imagem" (ESPEC-FASE-5, CFM-D9, CFM-D13 e revisão adversarial; trilha C1).
 *
 * - Subir (para "Anonimizado" ou "Reconhecível"): `mediaAssetPolicy.classifyPatient` — agência com
 *   `media.upload` na área de onde vem a marcação (Biblioteca ou conferência).
 * - Baixar (para "Sem paciente", inclusive de "Sem classificação", ou de "Reconhecível" para
 *   "Anonimizado"): também `lowerPatientFlag` (`consents.manage`), 403 com o texto próprio.
 * - A tela manda a marcação que mostrou (`expectedPresence`): mudou no meio → 409.
 * - Subir para "Reconhecível" em cliente da área médica, ou para paciente sem termo válido ligado,
 *   tira os posts em andamento do fluxo (`withdrawPostsForMedia`, CFM-D13).
 *
 * Travas (A.8): posts que usam a mídia → a mídia (`FOR UPDATE`) → os termos ligados (`FOR SHARE`);
 * com post novo no meio, refaz sozinho até 3 vezes antes do 409.
 */

const AREA_BY_ORIGIN: Readonly<
  Record<PatientPresenceOrigin, typeof AppModule.Biblioteca | typeof AppModule.Conteudo>
> = Object.freeze({
  biblioteca: AppModule.Biblioteca,
  conferencia: AppModule.Conteudo,
});

export interface PatientPresenceOutcome {
  mediaUlid: string;
  presence: PatientPresence;
  changed: boolean;
  withdrawn: WithdrawResult;
  message: string;
}

const NO_WITHDRAW: WithdrawResult = Object.freeze({
  drafted: 0,
  takedown: 0,
  publishing: 0,
  draftedUlids: [],
  takedownUlids: [],
}) as WithdrawResult;

export async function setMediaPatientPresence(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<PatientPresenceOutcome> {
  const actor = requireContextUser(ctx);
  const data = parseInput(patientPresenceSchema, input);
  const asset = await findMediaAssetByUlid(data.mediaUlid);
  const area = AREA_BY_ORIGIN[data.origin];
  assertCan(ctx, mediaAssetPolicy, 'classifyPatient', asset, area);
  const assertMayLower = (from: PatientPresence) => {
    if (
      isLoweringPresence(from, data.presence) &&
      !can(ctx, mediaAssetPolicy, 'lowerPatientFlag', asset)
    ) {
      throw new ForbiddenError(CONSENT_MESSAGES.presenceLowerForbidden, {
        details: { action: 'lowerPatientFlag' },
      });
    }
  };
  assertMayLower(asset.patientPresence);
  const client = await clientBasicsOf(getDb(), asset.clientId);
  if (client === null || client.archived) {
    throw new NotFoundError(CONSENT_MESSAGES.clientArchived);
  }

  const outcome = await withUsageRetries(
    (db) => postIdsUsingMedia(db, [asset.id]),
    async (tx, postIds) => {
      const usage = await lockUsage(tx, [asset.id], postIds);
      const media = usage.media[0];
      if (media === undefined || media.deletedAt !== null) {
        throw new NotFoundError(CONSENT_MESSAGES.linkMediaNotFound);
      }
      if (media.patientPresence !== data.expectedPresence) {
        throw new ConflictError(CONSENT_MESSAGES.presenceStale, { code: 'presence_stale' });
      }
      const from = media.patientPresence;
      if (from === data.presence) {
        return { changed: false, withdrawn: NO_WITHDRAW };
      }
      assertMayLower(from);

      let withdrawn = NO_WITHDRAW;
      if (isRaisingPresence(from, data.presence)) {
        const linked = await linkedConsentsOfMedia(tx, [media.id], { forShare: true });
        const coverage = coverageOf(data.presence, linked.get(media.id), clientToday(client, now));
        const recognizableInMedical =
          data.presence === PatientPresence.Recognizable && client.medical;
        if (recognizableInMedical || coverageBlocksPublishing(coverage.kind)) {
          withdrawn = await withdrawPostsForMedia(
            tx,
            ctx,
            // O publicado não tem lista de retirada sem termo revogado ou vencido: fica (a C2 avisa).
            usage.posts.filter((post) => post.status !== PostStatus.Published),
            'presence',
            now,
          );
        }
      }
      await tx
        .update(mediaAssets)
        .set({
          patientPresence: data.presence,
          patientPresenceSetBy: actor.id,
          patientPresenceSetAt: now,
        })
        .where(eq(mediaAssets.id, media.id));
      await recordActivity(
        {
          logName: 'MediaAsset',
          description: 'patient_presence_changed',
          event: 'patient_presence_changed',
          causerId: actor.id,
          properties: {
            client_id: media.clientId,
            media_ulid: media.ulid,
            from,
            to: data.presence,
            origin: data.origin,
          },
        },
        tx,
      );
      return { changed: true, withdrawn };
    },
    CONSENT_MESSAGES.presenceRaced,
  );

  const summary = withdrawSummary(outcome.withdrawn);
  const base = CONSENT_MESSAGES.presenceSaved;
  return {
    mediaUlid: asset.ulid,
    presence: data.presence,
    changed: outcome.changed,
    withdrawn: outcome.withdrawn,
    message: summary === null ? base : `${base} ${summary}`,
  };
}
