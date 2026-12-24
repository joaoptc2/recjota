import 'server-only';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { withTransaction } from '@/server/db/client';
import { galleryItems, galleryReviewers } from '@/server/db/schema';
import { encryptSecret } from '@/server/lib/crypto';
import { ConflictError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { issuePublicToken } from '@/server/modules/public-links/tokens';
import {
  GalleryEventKind,
  GalleryItemKind,
  GalleryMode,
  GalleryProofStatus,
  GalleryStatus,
} from '@/shared/enums';
import { GALLERY_MESSAGES, galleryDatesProblems } from '@/shared/rules/galleries';
import { publishGallerySchema } from '@/shared/schemas/galleries';
import { recordGalleryActivity, recordGalleryEvent } from '../activity';
import { addGalleryInvite, currentReviewerLink, galleryLinkUrl } from '../notify';
import { assertClientActive, type GalleryRow, lockGallery } from '../records';
import { transitionGallery } from '../transition';
import { hasDecider } from './reviewers';
import {
  clientTimeZone,
  datesProblemsToFields,
  fieldsError,
  formError,
  galleryForAction,
} from './shared';

/** Situação das provas na hora de publicar: prontas na marca atual, refazendo e com defeito. */
export function proofsAtPublish(
  items: ReadonlyArray<{
    kind: GalleryItemKind;
    proofStatus: GalleryProofStatus;
    proofWatermarkHash: string | null;
  }>,
  hash: string,
): { pending: number; failed: number } {
  let pending = 0;
  let failed = 0;
  for (const item of items) {
    if (item.kind !== GalleryItemKind.Photo) {
      continue;
    }
    if (item.proofStatus === GalleryProofStatus.Failed) {
      failed++;
    } else if (item.proofStatus !== GalleryProofStatus.Ready || item.proofWatermarkHash !== hash) {
      pending++;
    }
  }
  return { pending, failed };
}

/**
 * "Publicar galeria" (ESPEC-FASES-2-4, F.2.1-E e F.5.1), com `share`:
 *
 * - só o rascunho publica (já publicada → 409);
 * - conferências, na ordem da tela: ao menos uma foto; todas as provas prontas na marca atual
 *   (refazendo → "Ainda estamos preparando N prévias"; com defeito → "N fotos não puderam ser
 *   preparadas"); quem decide (pessoa "Decide e envia" ou aprovador do cliente no portal);
 *   paciente com PIN e validade; prazo e validade ainda no futuro;
 * - `transitionGallery`: seleção → "Aguardando escolha"; "Só entrega" → "Entregue" com todas as
 *   fotos liberadas e `release_version + 1`;
 * - quem ainda não tem link ganha o seu; com "avisar por e-mail", cada pessoa com e-mail recebe o
 *   convite depois do commit (o que não sai é contado, sem desfazer a publicação).
 */
export async function publishGallery(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ gallery: GalleryRow; message: string; invitesFailed: number }> {
  const data = parseInput(publishGallerySchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'share');
  const actor = requireContextUser(ctx);
  const outbox = new MailOutbox();
  const gallery = await withTransaction(async (tx) => {
    const before = await lockGallery(tx, found.id);
    if (before.status !== GalleryStatus.Draft) {
      throw new ConflictError(GALLERY_MESSAGES.alreadyPublished);
    }
    const items = await tx
      .select({
        id: galleryItems.id,
        kind: galleryItems.kind,
        proofStatus: galleryItems.proofStatus,
        proofWatermarkHash: galleryItems.proofWatermarkHash,
      })
      .from(galleryItems)
      .where(eq(galleryItems.galleryId, before.id))
      .for('update');
    const reviewers = await tx
      .select()
      .from(galleryReviewers)
      .where(eq(galleryReviewers.galleryId, before.id))
      .orderBy(asc(galleryReviewers.id))
      .for('update');
    const client = await assertClientActive(tx, before.clientId);

    if (items.length === 0) {
      throw formError(GALLERY_MESSAGES.publishNeedsItems);
    }
    const proofs = proofsAtPublish(items, before.watermarkHash);
    if (proofs.pending > 0) {
      throw formError(GALLERY_MESSAGES.publishProofsPending(proofs.pending));
    }
    if (proofs.failed > 0) {
      throw formError(GALLERY_MESSAGES.publishProofsFailed(proofs.failed));
    }
    if (!(await hasDecider(tx, before))) {
      throw formError(GALLERY_MESSAGES.publishNeedsDecider);
    }
    if (before.containsPatients && (before.pinEncrypted === null || before.expiresAt === null)) {
      throw formError(GALLERY_MESSAGES.publishPatientNeedsPinAndExpiry);
    }
    const timeZone = clientTimeZone(client);
    const problems = galleryDatesProblems({
      now,
      mode: before.mode,
      selectionDueAt: before.selectionDueAt,
      expiresAt: before.expiresAt,
      containsPatients: before.containsPatients,
      timeZone,
    });
    if (Object.keys(problems).length > 0) {
      throw fieldsError(datesProblemsToFields(problems));
    }

    const delivery = before.mode === GalleryMode.Delivery;
    const after = await transitionGallery(
      tx,
      before,
      delivery ? GalleryStatus.Delivered : GalleryStatus.Open,
      {
        publishedAt: now,
        lastActivityAt: now,
        ...(delivery ? { deliveredAt: now, releaseVersion: before.releaseVersion + 1 } : {}),
      },
    );
    if (delivery) {
      await tx
        .update(galleryItems)
        .set({ releasedAt: now, releasedBy: actor.id, updatedAt: now })
        .where(and(eq(galleryItems.galleryId, before.id), isNull(galleryItems.releasedAt)));
    }

    for (const reviewer of reviewers) {
      if (reviewer.userId !== null || reviewer.linkRevokedAt !== null) {
        continue;
      }
      let url = currentReviewerLink(reviewer);
      if (reviewer.tokenHash === null) {
        const { token, tokenHash } = issuePublicToken();
        await tx
          .update(galleryReviewers)
          .set({
            tokenHash,
            tokenEncrypted: encryptSecret(token),
            tokenIssuedAt: now,
            updatedAt: now,
          })
          .where(eq(galleryReviewers.id, reviewer.id));
        url = galleryLinkUrl(token);
        await recordGalleryEvent(tx, {
          gallery: after,
          kind: GalleryEventKind.LinkIssued,
          reviewerId: reviewer.id,
          userId: actor.id,
        });
      }
      if (data.notifyByEmail && reviewer.email !== null && url !== null) {
        addGalleryInvite(outbox, {
          gallery: after,
          client,
          timeZone,
          recipient: { name: reviewer.name, email: reviewer.email },
          url,
        });
      }
    }

    await recordGalleryEvent(tx, {
      gallery: after,
      kind: GalleryEventKind.Published,
      userId: actor.id,
      details: { items: items.length },
    });
    await recordGalleryActivity(tx, {
      ctx,
      gallery: after,
      description: 'published',
      properties: { items: items.length, mode: after.mode },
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
    return after;
  });
  const invites = outbox.size;
  const flushed = invites === 0 ? null : await outbox.flush();
  const invitesFailed = flushed === null ? 0 : flushed.mails.failed;
  return {
    gallery,
    message:
      invitesFailed > 0
        ? GALLERY_MESSAGES.publishedInvitesFailed(invitesFailed)
        : GALLERY_MESSAGES.published,
    invitesFailed,
  };
}
