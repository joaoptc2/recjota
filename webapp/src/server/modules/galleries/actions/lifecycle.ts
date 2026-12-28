import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { galleryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb, withTransaction } from '@/server/db/client';
import { galleries } from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { getStorage } from '@/server/storage';
import {
  GalleryClosedReason,
  GalleryEventKind,
  GalleryMode,
  GalleryReviewerRole,
  GalleryStatus,
} from '@/shared/enums';
import { galleryDueDateTimeLabel } from '@/shared/galleries-view';
import { formatIn } from '@/shared/rules/datetime';
import {
  GALLERY_MESSAGES,
  galleryDatesProblems,
  galleryPurgeDates,
} from '@/shared/rules/galleries';
import {
  deleteGallerySchema,
  extendDeadlineSchema,
  galleryRefSchema,
  reactivateGallerySchema,
} from '@/shared/schemas/galleries';
import { recordGalleryActivity, recordGalleryEvent } from '../activity';
import { audienceLabel, galleryAudience, sendAudienceMail } from '../notify';
import { enqueueGalleryProofs, galleryStorageFolder, itemsNeedingProof } from '../proofs';
import { assertClientActive, type GalleryRow, lockGallery } from '../records';
import {
  assertReactivatable,
  type PurgeOutcome,
  purgeGalleryMediaInTx,
  removePurgedFiles,
} from '../retention';
import { readRetentionRuleLocked } from '../retention-settings';
import { transitionGallery } from '../transition';
import {
  clientTimeZone,
  dueAtFromLocal,
  expiresAtFromDay,
  galleryForAction,
  sameInstant,
} from './shared';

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
    // ESPEC-FASE-5, G.4: a regra do tempo de guarda é lida (FOR SHARE) antes de travar a galeria.
    const rule = await readRetentionRuleLocked(tx, 'share');
    const before = await lockGallery(tx, found.id);
    await assertClientActive(tx, before.clientId);
    const after = await transitionGallery(tx, before, GalleryStatus.Closed, {
      statusBeforeClose: before.status,
      closedAt: now,
      closedReason: GalleryClosedReason.Agency,
      ...galleryPurgeDates({ closedAt: now, hold: before.retentionHold, rule, floorFrom: now }),
      purgeNoticeStage: 0,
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
    // ESPEC-FASE-5, G5-D17: com fotos apagadas pelo tempo de guarda (ou à mão) não reativa.
    await assertReactivatable(tx, before);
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
        rawPurgeAfter: null,
        deliveredPurgeAfter: null,
        purgeNoticeStage: 0,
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

/** Situações em que a escolha já foi enviada: não há prazo para prorrogar. */
const ALREADY_SUBMITTED: readonly GalleryStatus[] = [
  GalleryStatus.Submitted,
  GalleryStatus.Delivered,
];

/**
 * "Prorrogar prazo" (ESPEC-FASE-5, G5-D8 e G.4, `extendSelectionDeadline`):
 *
 * - `galleryPolicy.extendDeadline` (= `share`); trava a galeria e confere a versão da tela (409);
 * - só galeria de seleção **aberta**: escolha já enviada → 409 "A escolha já foi enviada…";
 *   rascunho, encerrada ou só entrega → 409 com o próximo passo;
 * - o novo prazo (no fuso do cliente) precisa ser depois de agora e antes de "Disponível até"
 *   (422 no campo, com o que fazer);
 * - grava o prazo, zera os lembretes (`deadline_reminder_stage`) e o aviso de vencido
 *   (`deadline_handled_at`), `lock_version + 1`, e o evento `deadline_extended {de, para}`. O
 *   mesmo link volta a abrir (o token não muda);
 * - depois do commit, com "Avisar por e-mail", `gallery-deadline-extended` a quem decide e tem
 *   e-mail (Redis fora não desfaz a prorrogação: só o log).
 */
export async function extendSelectionDeadline(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ gallery: GalleryRow; message: string }> {
  const data = parseInput(extendDeadlineSchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'extendDeadline');
  const actor = requireContextUser(ctx);
  const { gallery, client, timeZone } = await withTransaction(async (tx) => {
    const before = await lockGallery(tx, found.id);
    const lockedClient = await assertClientActive(tx, before.clientId);
    if (ALREADY_SUBMITTED.includes(before.status)) {
      throw new ConflictError(GALLERY_MESSAGES.extendAlreadySubmitted);
    }
    if (before.status !== GalleryStatus.Open || before.mode !== GalleryMode.Selection) {
      throw new ConflictError(GALLERY_MESSAGES.extendNotOpen);
    }
    if (before.lockVersion !== data.lockVersion) {
      throw new ConflictError(GALLERY_MESSAGES.staleForm);
    }
    const zone = clientTimeZone(lockedClient);
    const dueAt = dueAtFromLocal(data.newDueLocal, zone, 'newDueLocal');
    if (dueAt === null) {
      throw ValidationError.field('newDueLocal', GALLERY_MESSAGES.extendDueRequired);
    }
    if (dueAt.getTime() <= now.getTime()) {
      throw ValidationError.field('newDueLocal', GALLERY_MESSAGES.extendDueMustBeFuture);
    }
    if (before.expiresAt !== null && before.expiresAt.getTime() <= dueAt.getTime()) {
      throw ValidationError.field(
        'newDueLocal',
        GALLERY_MESSAGES.extendAfterExpiry(formatIn(before.expiresAt, 'dd/MM', zone)),
      );
    }
    const [after] = await tx
      .update(galleries)
      .set({
        selectionDueAt: dueAt,
        deadlineReminderStage: 0,
        deadlineHandledAt: null,
        lockVersion: sql`${galleries.lockVersion} + 1`,
        updatedAt: now,
      })
      .where(and(eq(galleries.id, before.id), eq(galleries.lockVersion, data.lockVersion)))
      .returning();
    if (after === undefined) {
      throw new ConflictError(GALLERY_MESSAGES.staleForm);
    }
    await recordGalleryEvent(tx, {
      gallery: after,
      kind: GalleryEventKind.DeadlineExtended,
      userId: actor.id,
      details: {
        de: before.selectionDueAt?.toISOString() ?? null,
        para: dueAt.toISOString(),
      },
    });
    await auditWebappChange(tx, {
      model: 'Gallery',
      event: 'updated',
      subjectId: after.id,
      clientId: after.clientId,
      before,
      after,
      causer: ctx,
    });
    return { gallery: after, client: lockedClient, timeZone: zone };
  });

  const due = gallery.selectionDueAt ?? now;
  let notified: string | null = null;
  if (data.notify) {
    const audience = await galleryAudience(getDb(), gallery, {
      roles: [GalleryReviewerRole.Decider],
    });
    await sendAudienceMail(
      'gallery-deadline-extended',
      audience,
      (person) => ({
        recipientName: person.name,
        clientName: client.name,
        galleryTitle: gallery.title,
        galleryUlid: gallery.ulid,
        dueAt: due.toISOString(),
        timezone: timeZone,
        galleryUrl: person.url,
      }),
      { clientUlid: client.ulid, galleryUlid: gallery.ulid },
    );
    notified = audienceLabel(audience);
  }
  return {
    gallery,
    message: GALLERY_MESSAGES.deadlineExtended(galleryDueDateTimeLabel(due, timeZone), notified),
  };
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
): Promise<{ message: string; clientId: number; purged: boolean }> {
  const data = parseInput(deleteGallerySchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'delete');
  if (data.alsoPurgeMedia) {
    // "Apagar também da biblioteca as fotos que não estão em post" exige `galleries.purge`.
    assertCan(ctx, galleryPolicy, 'purgeMedia', found);
  }
  const actor = requireContextUser(ctx);
  let purged: PurgeOutcome | null = null;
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
    if (data.alsoPurgeMedia) {
      purged = await purgeGalleryMediaInTx(tx, before, 'all', {
        userId: actor.id,
        origin: 'exclusao',
      });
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
  const outcome = purged as PurgeOutcome | null;
  if (outcome !== null) {
    await removePurgedFiles(outcome.files, logger);
    return {
      message: GALLERY_MESSAGES.deletedWithPurge(removed.title, outcome.deleted),
      clientId: removed.clientId,
      purged: true,
    };
  }
  return {
    message: GALLERY_MESSAGES.deleted(removed.title),
    clientId: removed.clientId,
    purged: false,
  };
}
