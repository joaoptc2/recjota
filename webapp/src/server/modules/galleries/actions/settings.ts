import 'server-only';
import { and, count, eq, sql } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import type { RequestContext } from '@/server/authz/context';
import { galleryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb, withTransaction } from '@/server/db/client';
import { galleries, galleryItems } from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { GalleryItemKind, GalleryStatus } from '@/shared/enums';
import { GALLERY_MESSAGES, galleryDatesProblems, galleryProofHash } from '@/shared/rules/galleries';
import { gallerySettingsSchema, saveGalleryWatermarkSchema } from '@/shared/schemas/galleries';
import { freezeGalleryPackage, samePackageOrigin } from '../package';
import { enqueueGalleryProofs, itemsNeedingProof } from '../proofs';
import { assertClientActive, type GalleryRow, lockGallery } from '../records';
import { assertWatermarkUsable } from '../watermark-settings';
import {
  clientTimeZone,
  datesProblemsToFields,
  dueAtFromLocal,
  expiresAtFromDay,
  fieldsError,
  galleryForAction,
  sameInstant,
} from './shared';

/** Situações em que a escolha já foi enviada: pacote e preço não mudam sem reabrir. */
const PACKAGE_LOCKED: readonly GalleryStatus[] = [GalleryStatus.Submitted, GalleryStatus.Delivered];

/**
 * Aba "Configurações" da galeria (ESPEC-FASES-2-4, F.5.1, `updateGallerySettings`):
 *
 * - `update` (`galleries.manage`); com a galeria publicada, mudar pacote, preço, prazo, validade
 *   ou "tem fotos de paciente" exige também `share` (é o que o cliente combinou ou vê);
 * - trava otimista: a versão lida pela tela tem de ser a atual (`UPDATE … WHERE lock_version`);
 *   senão 409 "Outra pessoa salvou…";
 * - pacote ou preço com a escolha enviada → 409 (reabrir antes); modo só muda no rascunho;
 * - só as datas que mudaram são conferidas (um prazo vencido não impede corrigir o título); prazo
 *   novo zera os lembretes, validade nova zera os avisos de expiração;
 * - galeria publicada que passa a ter paciente precisa de PIN (422).
 */
export async function updateGallerySettings(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ gallery: GalleryRow; message: string }> {
  const data = parseInput(gallerySettingsSchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'update');
  const gallery = await withTransaction(async (tx) => {
    const before = await lockGallery(tx, found.id);
    const client = await assertClientActive(tx, before.clientId);
    if (before.lockVersion !== data.lockVersion) {
      throw new ConflictError(GALLERY_MESSAGES.staleForm);
    }
    const timeZone = clientTimeZone(client);
    const selectionDueAt = dueAtFromLocal(data.dueLocal, timeZone);
    const expiresAt = expiresAtFromDay(data.expiresOn, timeZone);
    const dueChanged = !sameInstant(selectionDueAt, before.selectionDueAt);
    const expiryChanged = !sameInstant(expiresAt, before.expiresAt);
    // G5-D3: a mesma origem fica como está (arquivar o pacote não mexe na galeria); outra é relida.
    const frozen = await freezeGalleryPackage(tx, ctx, before.clientId, data.package, {
      packageSource: before.packageSource,
      packageCatalogItemId: before.packageCatalogItemId,
      packageContractId: before.packageContractId,
      packageName: before.packageName,
      packagePriceCents: before.packagePriceCents,
    });
    const packageChanged =
      data.includedCount !== before.includedCount ||
      data.allowExtras !== before.allowExtras ||
      data.extraPrice !== before.extraPriceCents ||
      !samePackageOrigin(before, frozen);
    const patientsChanged = data.containsPatients !== before.containsPatients;
    const published = before.status !== GalleryStatus.Draft;

    if (data.mode !== before.mode && published) {
      throw new ConflictError(GALLERY_MESSAGES.modeLocked);
    }
    if (packageChanged && PACKAGE_LOCKED.includes(before.status)) {
      throw new ConflictError(
        GALLERY_MESSAGES.packageLocked(before.includedCount, before.extraPriceCents),
      );
    }
    if (published && (packageChanged || dueChanged || expiryChanged || patientsChanged)) {
      assertCan(ctx, galleryPolicy, 'share', before);
    }

    const problems = galleryDatesProblems({
      now,
      mode: data.mode,
      selectionDueAt,
      expiresAt,
      containsPatients: data.containsPatients,
      timeZone,
    });
    const relevant: Record<string, string> = {};
    if (problems.selectionDue !== undefined && dueChanged) {
      relevant.selectionDue = problems.selectionDue;
    }
    if (problems.expiresOn !== undefined && (expiryChanged || dueChanged || patientsChanged)) {
      relevant.expiresOn = problems.expiresOn;
    }
    if (Object.keys(relevant).length > 0) {
      throw fieldsError(datesProblemsToFields(relevant));
    }
    if (published && data.containsPatients && before.pinEncrypted === null) {
      throw ValidationError.field('containsPatients', GALLERY_MESSAGES.patientNeedsPin);
    }

    const [after] = await tx
      .update(galleries)
      .set({
        title: data.title,
        message: data.message,
        sessionDate: data.sessionDate,
        mode: data.mode,
        includedCount: data.includedCount,
        allowExtras: data.allowExtras,
        extraPriceCents: data.extraPrice,
        selectionDueAt,
        expiresAt,
        ...frozen,
        containsPatients: data.containsPatients,
        ...(dueChanged ? { deadlineReminderStage: 0, deadlineHandledAt: null } : {}),
        ...(expiryChanged ? { expiryNoticeStage: 0 } : {}),
        lockVersion: sql`${galleries.lockVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(galleries.id, before.id), eq(galleries.lockVersion, data.lockVersion)))
      .returning();
    if (after === undefined) {
      throw new ConflictError(GALLERY_MESSAGES.staleForm);
    }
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
  return { gallery, message: GALLERY_MESSAGES.settingsSaved };
}

/**
 * Aba "Marca d'água" (F.2.1-C, `saveGalleryWatermark`): `update`, trava otimista, marca com logo
 * só se o logo existe (422). Grava a marca e o hash novo (`galleryProofHash`, que inclui "marcar
 * também as miniaturas"); depois do commit enfileira as provas com hash diferente. A prova
 * anterior continua no ar até a nova ficar pronta. O `jobId` leva a versão da galeria: voltar a
 * uma marca usada antes (A → B → A) refaz as provas em vez de esbarrar no job antigo.
 */
export async function saveGalleryWatermark(
  ctx: RequestContext,
  input: unknown,
): Promise<{ gallery: GalleryRow; message: string; queued: boolean }> {
  const data = parseInput(saveGalleryWatermarkSchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'update');
  await assertWatermarkUsable(data.watermark);
  const hash = galleryProofHash(data.watermark, data.watermarkOnGrid);
  const gallery = await withTransaction(async (tx) => {
    const before = await lockGallery(tx, found.id);
    await assertClientActive(tx, before.clientId);
    if (before.lockVersion !== data.lockVersion) {
      throw new ConflictError(GALLERY_MESSAGES.staleForm);
    }
    const [after] = await tx
      .update(galleries)
      .set({
        watermark: data.watermark,
        watermarkOnGrid: data.watermarkOnGrid,
        watermarkHash: hash,
        lockVersion: sql`${galleries.lockVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(galleries.id, before.id), eq(galleries.lockVersion, data.lockVersion)))
      .returning();
    if (after === undefined) {
      throw new ConflictError(GALLERY_MESSAGES.staleForm);
    }
    return after;
  });
  const pending = await itemsNeedingProof(gallery.id, hash);
  const queued = await enqueueGalleryProofs(pending, hash, { attempt: `v${gallery.lockVersion}` });
  const [{ photos } = { photos: 0 }] = await getDb()
    .select({ photos: count() })
    .from(galleryItems)
    .where(
      and(eq(galleryItems.galleryId, gallery.id), eq(galleryItems.kind, GalleryItemKind.Photo)),
    );
  return { gallery, message: GALLERY_MESSAGES.watermarkSaved(photos), queued };
}
