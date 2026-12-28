import 'server-only';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { requireContextUser } from '@/server/authz/context';
import { galleryCommentPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb, withTransaction } from '@/server/db/client';
import {
  galleries,
  galleryComments,
  galleryItems,
  gallerySelectionItems,
  gallerySubmissions,
} from '@/server/db/schema';
import { ConflictError, NotFoundError } from '@/server/lib/errors';
import { dbClock, type RequestEvidence, requestEvidence } from '@/server/lib/evidence';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { financeActor } from '@/server/modules/finance/events';
import {
  billGalleryExtrasOrUnavailable,
  cancelOpenGalleryExtras,
} from '@/server/modules/finance/from-gallery';
import { GalleryEventKind, GalleryMode, GalleryReviewerRole, GalleryStatus } from '@/shared/enums';
import { formatIn } from '@/shared/rules/datetime';
import { extrasOf, GALLERY_MESSAGES, submissionSnapshotSha256 } from '@/shared/rules/galleries';
import {
  registerSelectionSchema,
  reopenSelectionSchema,
  replyToGalleryCommentSchema,
  resolveGalleryCommentSchema,
} from '@/shared/schemas/galleries';
import { recordGalleryActivity, recordGalleryEvent } from '../activity';
import { audienceLabel, galleryAudience, sendAudienceMail } from '../notify';
import { assertClientActive, findItemByUlid, lockGallery } from '../records';
import { transitionGallery } from '../transition';
import { selectionEntries } from './selection';
import { clientTimeZone, dueAtFromLocal, galleryForAction } from './shared';

/**
 * Revisão da escolha pela agência (ESPEC-FASES-2-4, F.5.1 e F.2.1-G):
 *
 * - `reopenSelection` (`share`): "Escolha enviada"/"Entregue" → "Aguardando escolha", com motivo
 *   (que o cliente vê); a última rodada recebe `reopened_*` (o comprovante continua imutável,
 *   trigger), `round + 1`, prazo novo opcional; e-mail `gallery-reopened` a quem decide;
 * - `registerSelectionOnBehalf` (`share`): a agência registra a escolha que recebeu por outro
 *   canal ("Colar lista"): substitui a escolha, grava o comprovante `channel = 'agency'` com IP e
 *   navegador de quem está na agência, passa para "Escolha enviada" e manda o comprovante a quem
 *   decide;
 * - "Marcar extras como pagas" saiu (ESPEC-FASE-5, G5-D19): as extras viram título a receber no
 *   envio (`finance/from-gallery.ts`) e ficam pagas quando o financeiro registra o recebimento;
 *   reabrir a seleção cancela o saldo em aberto (o já pago vira crédito da nova escolha);
 * - `resolveGalleryComment` / `replyToGalleryComment` (`update`).
 */

export interface ReviewOptions {
  now?: Date;
}

function dayLabel(date: Date, timeZone: string): string {
  return formatIn(date, 'dd/MM', timeZone);
}

/** "Reabrir seleção" (F.2.1-G). */
export async function reopenSelection(
  ctx: RequestContext,
  input: unknown,
  options: ReviewOptions = {},
): Promise<{ message: string; round: number }> {
  const data = parseInput(reopenSelectionSchema, input);
  const now = options.now ?? new Date();
  const actor = requireContextUser(ctx);
  const found = await galleryForAction(ctx, data.galleryUlid, 'share');
  const client = await assertClientActive(getDb(), found.clientId);
  const timeZone = clientTimeZone(client);
  const dueAt = data.newDueLocal ? dueAtFromLocal(data.newDueLocal, timeZone, 'newDueLocal') : null;

  const reopened = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.id);
    if (gallery.status === GalleryStatus.Open) {
      throw new ConflictError(GALLERY_MESSAGES.alreadyOpen);
    }
    if (
      gallery.mode !== GalleryMode.Selection ||
      (gallery.status !== GalleryStatus.Submitted && gallery.status !== GalleryStatus.Delivered)
    ) {
      throw new ConflictError(GALLERY_MESSAGES.selectionNotOpen);
    }
    const [last] = await tx
      .select({ id: gallerySubmissions.id, reopenedAt: gallerySubmissions.reopenedAt })
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, gallery.id))
      .orderBy(desc(gallerySubmissions.round))
      .limit(1);
    if (last !== undefined && last.reopenedAt === null) {
      await tx
        .update(gallerySubmissions)
        .set({ reopenedAt: now, reopenedBy: actor.id, reopenReason: data.reason, updatedAt: now })
        .where(eq(gallerySubmissions.id, last.id));
    }
    // ESPEC-FASE-5, G.4: a cobrança das extras em aberto sai (só o saldo); o pago vira crédito.
    const billing = await cancelOpenGalleryExtras(tx, {
      gallery,
      reason: GALLERY_MESSAGES.extrasCancelReasonReopen(dayLabel(now, timeZone)),
      actor: financeActor(ctx),
      userId: actor.id,
    });
    const dueChanged = dueAt !== null;
    const updated = await transitionGallery(tx, gallery, GalleryStatus.Open, {
      round: gallery.round + 1,
      submittedAt: null,
      lastActivityAt: now,
      ...(dueChanged
        ? { selectionDueAt: dueAt, deadlineReminderStage: 0, deadlineHandledAt: null }
        : {}),
    });
    await recordGalleryEvent(tx, {
      gallery: updated,
      kind: GalleryEventKind.Reopened,
      userId: actor.id,
      details: { round: updated.round, reason: data.reason },
    });
    await recordGalleryActivity(tx, {
      ctx,
      gallery: updated,
      description: 'reopened',
      properties: { round: updated.round, reason: data.reason },
    });
    await assertClientActive(tx, updated.clientId);
    return { updated, billing };
  });

  const { updated: after, billing } = reopened;
  const audience = await galleryAudience(getDb(), after, { roles: [GalleryReviewerRole.Decider] });
  await sendAudienceMail(
    'gallery-reopened',
    audience,
    (person) => ({
      recipientName: person.name,
      clientName: client.name,
      galleryTitle: after.title,
      galleryUlid: after.ulid,
      reason: data.reason,
      dueAt: after.selectionDueAt?.toISOString() ?? null,
      timezone: timeZone,
      galleryUrl: person.url,
    }),
    { clientUlid: client.ulid, galleryUlid: after.ulid },
  );
  const label = audienceLabel(audience);
  const parts = [label === null ? 'Seleção reaberta.' : GALLERY_MESSAGES.reopened(label)];
  for (const code of billing.canceledCodes) {
    parts.push(GALLERY_MESSAGES.reopenedBillingCanceled(code));
  }
  if (billing.creditedCents > 0) {
    parts.push(GALLERY_MESSAGES.reopenedCredit(billing.creditedCents));
  }
  return { round: after.round, message: parts.join(' ') };
}

/** "Registrar escolha pela agência" (F.2.1-G): substitui a escolha e grava o comprovante. */
export async function registerSelectionOnBehalf(
  ctx: RequestContext,
  input: unknown,
  options: ReviewOptions & { meta?: RequestEvidence } = {},
): Promise<{ submissionUlid: string; message: string }> {
  const data = parseInput(registerSelectionSchema, input);
  const actor = requireContextUser(ctx);
  const found = await galleryForAction(ctx, data.galleryUlid, 'share');
  const client = await assertClientActive(getDb(), found.clientId);
  const timeZone = clientTimeZone(client);
  const meta = options.meta ?? (await requestEvidence());

  const outcome = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.id);
    if (gallery.mode !== GalleryMode.Selection || gallery.status !== GalleryStatus.Open) {
      throw new ConflictError(GALLERY_MESSAGES.registerNotOpen);
    }
    if (gallery.selectionVersion !== data.expectedSelectionVersion) {
      throw new ConflictError(GALLERY_MESSAGES.selectionChanged);
    }
    const ulids = [...new Set(data.itemUlids)];
    const items = await tx
      .select({ id: galleryItems.id })
      .from(galleryItems)
      .where(
        and(
          eq(galleryItems.galleryId, gallery.id),
          eq(galleryItems.clientId, gallery.clientId),
          inArray(galleryItems.ulid, ulids),
        ),
      );
    if (items.length !== ulids.length) {
      throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
    }
    const extras = extrasOf({
      selected: items.length,
      included: gallery.includedCount,
      allowExtras: gallery.allowExtras,
      priceCents: gallery.extraPriceCents,
    });
    if (extras.blocked) {
      throw new ConflictError(
        GALLERY_MESSAGES.overPackageNoExtras(gallery.includedCount ?? 0, extras.extras),
      );
    }
    await tx.delete(gallerySelectionItems).where(eq(gallerySelectionItems.galleryId, gallery.id));
    await tx.insert(gallerySelectionItems).values(
      items.map((item) => ({
        clientId: gallery.clientId,
        galleryId: gallery.id,
        itemId: item.id,
        addedByUserId: actor.id,
      })),
    );
    const entries = await selectionEntries(tx, gallery.id);
    const submittedAt = await dbClock(tx);
    const submittedBy = { name: actor.name, email: actor.email };
    const snapshotSha256 = submissionSnapshotSha256({
      galleryUlid: gallery.ulid,
      round: gallery.round,
      items: entries,
      includedCount: gallery.includedCount,
      extraCount: extras.extras,
      extraUnitPriceCents: gallery.extraPriceCents,
      submittedAt,
      submittedBy,
    });
    const [submission] = await tx
      .insert(gallerySubmissions)
      .values({
        clientId: gallery.clientId,
        galleryId: gallery.id,
        round: gallery.round,
        channel: 'agency',
        reviewerId: null,
        userId: actor.id,
        submittedByName: submittedBy.name,
        submittedByEmail: submittedBy.email,
        reason: data.reason,
        ip: meta.ip,
        userAgent: meta.userAgent,
        itemCount: entries.length,
        extraCount: extras.extras,
        includedCountSnapshot: gallery.includedCount,
        extraUnitPriceCents: gallery.extraPriceCents,
        extraTotalCents: extras.totalCents,
        extrasAcknowledgedAt: null,
        items: entries,
        snapshotSha256,
        submittedAt,
      })
      .returning();
    if (submission === undefined) {
      throw new Error('O comprovante da escolha registrada não foi gravado.');
    }
    const billing = await billGalleryExtrasOrUnavailable(
      tx,
      { gallery, submission, actor: financeActor(ctx), userId: actor.id },
      'agency',
    );
    const after = await transitionGallery(tx, gallery, GalleryStatus.Submitted, {
      submittedAt,
      lastActivityAt: submittedAt,
      selectionVersion: gallery.selectionVersion + 1,
    });
    await recordGalleryEvent(tx, {
      gallery: after,
      kind: GalleryEventKind.SelectionRegistered,
      userId: actor.id,
      meta,
      details: {
        items: entries.length,
        extras: extras.extras,
        round: after.round,
        reason: data.reason,
      },
    });
    await recordGalleryActivity(tx, {
      ctx,
      gallery: after,
      description: 'selection_registered',
      properties: { items: entries.length, round: after.round, reason: data.reason },
    });
    await assertClientActive(tx, after.clientId);
    return { gallery: after, submission, billing };
  });

  const { gallery, submission, billing } = outcome;
  const audience = await galleryAudience(getDb(), gallery, {
    roles: [GalleryReviewerRole.Decider],
  });
  await sendAudienceMail(
    'gallery-receipt',
    audience,
    (person) => ({
      recipientName: person.name,
      clientName: client.name,
      galleryTitle: gallery.title,
      galleryUlid: gallery.ulid,
      channel: 'agency',
      itemCount: submission.itemCount,
      extraCount: submission.extraCount,
      extraTotalCents: submission.extraTotalCents,
      submittedAt: submission.submittedAt.toISOString(),
      timezone: timeZone,
      reason: data.reason,
      receiptCode: submission.snapshotSha256.slice(0, 12),
      galleryUrl: person.url,
    }),
    { clientUlid: client.ulid, galleryUlid: gallery.ulid },
  );
  const billed =
    billing.kind === 'billed'
      ? ` ${GALLERY_MESSAGES.extrasBilled(billing.code, billing.amountCents, `${billing.dueOn.slice(8, 10)}/${billing.dueOn.slice(5, 7)}`)}`
      : billing.kind === 'covered'
        ? ` ${GALLERY_MESSAGES.extrasCovered(billing.creditedCents)}`
        : '';
  return {
    submissionUlid: submission.ulid,
    message: `${GALLERY_MESSAGES.selectionRegistered(submission.itemCount, audienceLabel(audience))}${billed}`,
  };
}

/** "Marcar como feito" / "Marcar como pendente" num pedido de ajuste. */
export async function resolveGalleryComment(
  ctx: RequestContext,
  input: unknown,
  options: ReviewOptions = {},
): Promise<{ message: string }> {
  const data = parseInput(resolveGalleryCommentSchema, input);
  const now = options.now ?? new Date();
  const actor = requireContextUser(ctx);
  if (!isUlid(data.commentUlid)) {
    throw new NotFoundError(GALLERY_MESSAGES.commentNotFound);
  }
  const [row] = await getDb()
    .select({ comment: galleryComments, gallery: galleries })
    .from(galleryComments)
    .innerJoin(galleries, eq(galleries.id, galleryComments.galleryId))
    .where(eq(galleryComments.ulid, data.commentUlid))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(GALLERY_MESSAGES.commentNotFound);
  }
  await assertClientActive(getDb(), row.gallery.clientId);
  assertCan(ctx, galleryCommentPolicy, 'resolve', { gallery: row.gallery });
  await getDb()
    .update(galleryComments)
    .set(
      data.resolved
        ? { resolvedAt: now, resolvedBy: actor.id, updatedAt: now }
        : { resolvedAt: null, resolvedBy: null, updatedAt: now },
    )
    .where(eq(galleryComments.id, row.comment.id));
  return { message: GALLERY_MESSAGES.commentResolved(data.resolved) };
}

/** Resposta da agência num pedido de ajuste (fica na foto, com o nome de quem respondeu). */
export async function replyToGalleryComment(
  ctx: RequestContext,
  input: unknown,
): Promise<{ commentUlid: string; message: string }> {
  const data = parseInput(replyToGalleryCommentSchema, input);
  const actor = requireContextUser(ctx);
  const { item, gallery } = await findItemByUlid(data.itemUlid);
  await assertClientActive(getDb(), gallery.clientId);
  assertCan(ctx, galleryCommentPolicy, 'resolve', { gallery });
  const [comment] = await getDb()
    .insert(galleryComments)
    .values({
      clientId: gallery.clientId,
      galleryId: gallery.id,
      itemId: item.id,
      userId: actor.id,
      authorName: actor.name,
      body: data.body,
      round: gallery.round,
    })
    .returning({ ulid: galleryComments.ulid });
  if (comment === undefined) {
    throw new Error('A resposta ao pedido de ajuste não foi gravada.');
  }
  return { commentUlid: comment.ulid, message: GALLERY_MESSAGES.commentReplied };
}
