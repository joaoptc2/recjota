import 'server-only';
import { eq } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { withTransaction } from '@/server/db/client';
import { galleries } from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { getStorage } from '@/server/storage';
import { GalleryClosedReason, GalleryEventKind, GalleryStatus } from '@/shared/enums';
import { GALLERY_MESSAGES, galleryDatesProblems } from '@/shared/rules/galleries';
import {
  deleteGallerySchema,
  galleryRefSchema,
  reactivateGallerySchema,
} from '@/shared/schemas/galleries';
import { recordGalleryActivity, recordGalleryEvent } from '../activity';
import { enqueueGalleryProofs, galleryStorageFolder, itemsNeedingProof } from '../proofs';
import { assertClientActive, type GalleryRow, lockGallery } from '../records';
import { transitionGallery } from '../transition';
import { clientTimeZone, expiresAtFromDay, galleryForAction, sameInstant } from './shared';

/** Só o rascunho e a encerrada podem ser excluídas de vez. */
const DELETABLE: readonly GalleryStatus[] = [GalleryStatus.Draft, GalleryStatus.Closed];

/**
 * "Encerrar galeria" (ESPEC-FASES-2-4, F.2.1-I): `share`; aberta, enviada ou entregue →
 * encerrada, guardando a situação de antes (para onde "Reativar" volta). Rascunho não encerra
 * (409 pela matriz de `transitionGallery`). O link e o portal passam a mostrar que acabou.
 */
export async function closeGallery(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ gallery: GalleryRow; message: string }> {
  const data = parseInput(galleryRefSchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'share');
  const actor = requireContextUser(ctx);
  const gallery = await withTransaction(async (tx) => {
    const before = await lockGallery(tx, found.id);
    await assertClientActive(tx, before.clientId);
    const after = await transitionGallery(tx, before, GalleryStatus.Closed, {
      statusBeforeClose: before.status,
      closedAt: now,
      closedReason: GalleryClosedReason.Agency,
    });
    await recordGalleryEvent(tx, {
      gallery: after,
      kind: GalleryEventKind.Closed,
      userId: actor.id,
    });
    await recordGalleryActivity(tx, { ctx, gallery: after, description: 'closed' });
    await auditWebappChange(tx, {
      model: 'Gallery',
      event: 'updated',
      subjectId: after.id,
      clientId: after.clientId,
      before,
      after,
      causer: ctx,
    });
    return after;
  });
  return { gallery, message: GALLERY_MESSAGES.closed };
}

/**
 * "Reativar" (F.2.1-I): `share`; volta para a situação de antes do encerramento. Validade vencida
 * exige uma data nova (422 "A data de disponibilidade já passou…"); com paciente, no máximo 90
 * dias. Depois do commit, as provas expurgadas (ou feitas com outra marca) voltam para a fila.
 */
export async function reactivateGallery(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ gallery: GalleryRow; message: string }> {
  const data = parseInput(reactivateGallerySchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'share');
  const actor = requireContextUser(ctx);
  const gallery = await withTransaction(async (tx) => {
    const before = await lockGallery(tx, found.id);
    const client = await assertClientActive(tx, before.clientId);
    const timeZone = clientTimeZone(client);
    const expiresAt =
      data.expiresOn === null ? before.expiresAt : expiresAtFromDay(data.expiresOn, timeZone);
    if (expiresAt !== null && expiresAt <= now) {
      throw ValidationError.field('expiresOn', GALLERY_MESSAGES.reactivateNeedsExpiry);
    }
    const problems = galleryDatesProblems({
      now,
      mode: before.mode,
      // O prazo de escolha não impede reativar (a agência ajusta nas configurações).
      selectionDueAt: null,
      expiresAt,
      containsPatients: before.containsPatients,
      timeZone,
    });
    if (problems.expiresOn !== undefined) {
      throw ValidationError.field('expiresOn', problems.expiresOn);
    }
    const expiryChanged = !sameInstant(expiresAt, before.expiresAt);
    const after = await transitionGallery(
      tx,
      before,
      before.statusBeforeClose ?? GalleryStatus.Open,
      {
        expiresAt,
        statusBeforeClose: null,
        closedAt: null,
        closedReason: null,
        ...(expiryChanged ? { expiryNoticeStage: 0 } : {}),
      },
    );
    await recordGalleryEvent(tx, {
      gallery: after,
      kind: GalleryEventKind.Reactivated,
      userId: actor.id,
    });
    await recordGalleryActivity(tx, { ctx, gallery: after, description: 'reactivated' });
    await auditWebappChange(tx, {
      model: 'Gallery',
      event: 'updated',
      subjectId: after.id,
      clientId: after.clientId,
      before,
      after,
      causer: ctx,
    });
    return after;
  });
  const pending = await itemsNeedingProof(gallery.id, gallery.watermarkHash);
  await enqueueGalleryProofs(pending, gallery.watermarkHash, {
    attempt: `r${now.getTime()}`,
    logger,
  });
  return { gallery, message: GALLERY_MESSAGES.reactivated };
}

/**
 * "Excluir galeria" (F.2.1-I): `delete` (= `share`); só rascunho ou encerrada (409 "Encerre a
 * galeria antes de excluir."), com o título digitado (422). A exclusão leva em cascata itens,
 * pessoas, escolha, comentários, comprovantes, trilha e .zip; a auditoria `deleted` fica. As
 * fotos continuam na biblioteca; a pasta da galeria no disco (provas, grades, .zip) sai depois do
 * commit.
 */
export async function deleteGallery(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; clientId: number }> {
  const data = parseInput(deleteGallerySchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'delete');
  const removed = await withTransaction(async (tx) => {
    const before = await lockGallery(tx, found.id);
    await assertClientActive(tx, before.clientId);
    if (!DELETABLE.includes(before.status)) {
      throw new ConflictError(GALLERY_MESSAGES.deleteNeedsClosed);
    }
    if (
      data.confirmTitle.toLocaleLowerCase('pt-BR') !==
      before.title.trim().toLocaleLowerCase('pt-BR')
    ) {
      throw ValidationError.field('confirmTitle', GALLERY_MESSAGES.deleteConfirmTitle);
    }
    await tx.delete(galleries).where(eq(galleries.id, before.id));
    await auditWebappChange(tx, {
      model: 'Gallery',
      event: 'deleted',
      subjectId: before.id,
      clientId: before.clientId,
      before,
      causer: ctx,
    });
    return before;
  });
  try {
    await getStorage().removeTree(galleryStorageFolder(removed.clientId, removed.ulid));
  } catch (error) {
    logger.warn(
      { err: error, gallery: removed.ulid },
      'Galeria excluída, mas a pasta das provas não saiu do disco',
    );
  }
  return { message: GALLERY_MESSAGES.deleted(removed.title), clientId: removed.clientId };
}
