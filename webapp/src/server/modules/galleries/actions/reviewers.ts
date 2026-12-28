import 'server-only';
import { and, count, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { galleryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import { galleryReviewers } from '@/server/db/schema';
import { encryptSecret } from '@/server/lib/crypto';
import { ConflictError, NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { approversOf } from '@/server/modules/approvals/records';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { issuePublicToken } from '@/server/modules/public-links/tokens';
import { GalleryEventKind, GalleryReviewerRole, GalleryStatus } from '@/shared/enums';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import {
  issueReviewerLinkSchema,
  reviewerRefSchema,
  saveGalleryReviewerSchema,
} from '@/shared/schemas/galleries';
import { recordGalleryActivity, recordGalleryEvent } from '../activity';
import { addGalleryInvite, currentReviewerLink, galleryLinkUrl } from '../notify';
import {
  assertClientActive,
  findReviewerByUlid,
  type GalleryReviewerRow,
  type GalleryRow,
  lockGallery,
  lockReviewer,
} from '../records';
import { clientTimeZone, galleryForAction, isUniqueViolation } from './shared';

/**
 * Pessoas e links da galeria (ESPEC-FASES-2-4, F.2.1-D e F.5.1). Tudo pede `share`
 * (`galleries.share`): o criador monta a galeria, mas não mexe em pessoas, links nem PIN.
 *
 * O token tem o hash (busca) e a cópia cifrada (`encryptSecret`, para "Copiar link" e os
 * lembretes sem derrubar quem está escolhendo). Gerar link novo troca os dois e soma
 * `link_version` (as sessões do link anterior caem na hora); desativar grava `link_revoked_at`.
 * Nenhum token, cifrado ou não, vai para log, auditoria ou trilha.
 */

/** A galeria ainda não está no ar para links (rascunho) ou já saiu dele (encerrada). */
function assertLinkable(gallery: Pick<GalleryRow, 'status'>): void {
  if (gallery.status === GalleryStatus.Draft) {
    throw new ConflictError(GALLERY_MESSAGES.linkNeedsPublished);
  }
  if (gallery.status === GalleryStatus.Closed) {
    throw new ConflictError(GALLERY_MESSAGES.linkClosed);
  }
}

/** Token novo para gravar (hash + cópia cifrada) e a URL para devolver à tela. */
function newLink(now: Date) {
  const { token, tokenHash } = issuePublicToken();
  return {
    url: galleryLinkUrl(token),
    columns: { tokenHash, tokenEncrypted: encryptSecret(token), tokenIssuedAt: now },
  };
}

/** Pessoa da galeria por ULID para um caso de uso: 404, cliente arquivado 404, `share`. */
async function reviewerForShare(ctx: RequestContext, reviewerUlid: string) {
  const found = await findReviewerByUlid(reviewerUlid);
  await assertClientActive(getDb(), found.gallery.clientId);
  assertCan(ctx, galleryPolicy, 'share', found.gallery);
  return found;
}

/** Trava a galeria e depois a pessoa (a ordem do módulo), conferindo que ela é desta galeria. */
async function lockGalleryAndReviewer(
  tx: Transaction,
  galleryId: number,
  reviewerId: number,
): Promise<{ gallery: GalleryRow; reviewer: GalleryReviewerRow }> {
  const gallery = await lockGallery(tx, galleryId);
  const reviewer = await lockReviewer(tx, reviewerId);
  if (reviewer.galleryId !== gallery.id) {
    throw new NotFoundError(GALLERY_MESSAGES.reviewerNotFound);
  }
  return { gallery, reviewer };
}

/** Já há outra pessoa com link ativo e este e-mail na galeria? */
async function emailTaken(
  tx: Transaction,
  galleryId: number,
  email: string,
  exceptId: number | null,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: galleryReviewers.id })
    .from(galleryReviewers)
    .where(
      and(
        eq(galleryReviewers.galleryId, galleryId),
        sql`lower(${galleryReviewers.email}) = ${email.toLowerCase()}`,
        isNull(galleryReviewers.linkRevokedAt),
        exceptId === null ? undefined : ne(galleryReviewers.id, exceptId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Sobra quem decide sem esta pessoa? Conta quem decide com link ativo (ou ainda sem link, no
 * rascunho) e quem decide pelo portal na galeria, e os aprovadores do cliente com acesso ao portal
 * (`client_admin` ativos), que entram sozinhos.
 */
export async function hasDecider(
  tx: Transaction,
  gallery: Pick<GalleryRow, 'id' | 'clientId'>,
  exceptReviewerId: number | null = null,
): Promise<boolean> {
  const [{ deciders } = { deciders: 0 }] = await tx
    .select({ deciders: count() })
    .from(galleryReviewers)
    .where(
      and(
        eq(galleryReviewers.galleryId, gallery.id),
        eq(galleryReviewers.role, GalleryReviewerRole.Decider),
        or(isNull(galleryReviewers.linkRevokedAt), sql`${galleryReviewers.userId} is not null`),
        exceptReviewerId === null ? undefined : ne(galleryReviewers.id, exceptReviewerId),
      ),
    );
  if (deciders > 0) {
    return true;
  }
  return (await approversOf(gallery.clientId, tx)).length > 0;
}

/**
 * "Adicionar pessoa" e editar (F.5.1): nome, e-mail (opcional, em minúsculas), WhatsApp e papel.
 * E-mail repetido com link ativo na galeria → 409. Galeria já publicada: a pessoa nova ganha o
 * link na hora (a URL volta para a tela copiar ou mandar por WhatsApp). Quem entra pelo portal não
 * é editado aqui (o nome e o e-mail vêm do cadastro).
 */
export async function saveGalleryReviewer(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ reviewer: GalleryReviewerRow; url: string | null; message: string }> {
  const data = parseInput(saveGalleryReviewerSchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'share');
  const actor = requireContextUser(ctx);
  try {
    return await withTransaction(async (tx) => {
      const gallery = await lockGallery(tx, found.id);
      let existing: GalleryReviewerRow | null = null;
      if (data.reviewerUlid !== null) {
        const { reviewer } = await findReviewerByUlid(data.reviewerUlid, tx);
        if (reviewer.galleryId !== gallery.id) {
          throw new NotFoundError(GALLERY_MESSAGES.reviewerNotFound);
        }
        existing = await lockReviewer(tx, reviewer.id);
        if (existing.userId !== null) {
          throw new ConflictError(GALLERY_MESSAGES.portalReviewerReadOnly);
        }
      }
      await assertClientActive(tx, gallery.clientId);
      if (
        data.email !== null &&
        (existing === null || existing.linkRevokedAt === null) &&
        (await emailTaken(tx, gallery.id, data.email, existing?.id ?? null))
      ) {
        throw new ConflictError(GALLERY_MESSAGES.reviewerEmailTaken);
      }
      const live =
        gallery.status !== GalleryStatus.Draft && gallery.status !== GalleryStatus.Closed;
      if (existing !== null) {
        const [updated] = await tx
          .update(galleryReviewers)
          .set({
            name: data.name,
            email: data.email,
            phone: data.phone,
            role: data.role,
            updatedAt: now,
          })
          .where(eq(galleryReviewers.id, existing.id))
          .returning();
        if (updated === undefined) {
          throw new NotFoundError(GALLERY_MESSAGES.reviewerNotFound);
        }
        return {
          reviewer: updated,
          url: currentReviewerLink(updated),
          message: GALLERY_MESSAGES.reviewerSaved(updated.name),
        };
      }
      const link = live ? newLink(now) : null;
      const [created] = await tx
        .insert(galleryReviewers)
        .values({
          clientId: gallery.clientId,
          galleryId: gallery.id,
          name: data.name,
          email: data.email,
          phone: data.phone,
          role: data.role,
          createdBy: actor.id,
          ...(link?.columns ?? {}),
        })
        .returning();
      if (created === undefined) {
        throw new Error('Não foi possível gravar a pessoa da galeria.');
      }
      if (link !== null) {
        await recordGalleryEvent(tx, {
          gallery,
          kind: GalleryEventKind.LinkIssued,
          reviewerId: created.id,
          userId: actor.id,
        });
        await recordGalleryActivity(tx, {
          ctx,
          gallery,
          description: 'link_issued',
          properties: { reviewer_ulid: created.ulid },
        });
      }
      return {
        reviewer: created,
        url: link?.url ?? null,
        message: GALLERY_MESSAGES.reviewerSaved(created.name),
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError(GALLERY_MESSAGES.reviewerEmailTaken);
    }
    throw error;
  }
}

/**
 * "Gerar link novo" (F.5.1): troca o hash e a cópia cifrada, soma `link_version` (quem entrou com
 * o link anterior sai na hora), reativa o link desativado e desbloqueia (zera PINs errados). Com
 * `sendEmail`, o convite vai para o e-mail da pessoa depois do commit; o e-mail que não sai não
 * desfaz o link novo (a tela oferece copiar ou WhatsApp).
 */
export async function issueReviewerLink(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ url: string; message: string; emailed: boolean; emailFailed: boolean }> {
  const data = parseInput(issueReviewerLinkSchema, input);
  const found = await reviewerForShare(ctx, data.reviewerUlid);
  const actor = requireContextUser(ctx);
  const outbox = new MailOutbox();
  let result: { url: string; email: string | null };
  try {
    result = await withTransaction(async (tx) => {
      const { gallery, reviewer } = await lockGalleryAndReviewer(
        tx,
        found.gallery.id,
        found.reviewer.id,
      );
      assertLinkable(gallery);
      if (reviewer.userId !== null) {
        throw new ConflictError(GALLERY_MESSAGES.portalReviewerNoLink);
      }
      const client = await assertClientActive(tx, gallery.clientId);
      if (
        reviewer.linkRevokedAt !== null &&
        reviewer.email !== null &&
        (await emailTaken(tx, gallery.id, reviewer.email, reviewer.id))
      ) {
        throw new ConflictError(GALLERY_MESSAGES.reviewerEmailTaken);
      }
      const link = newLink(now);
      await tx
        .update(galleryReviewers)
        .set({
          ...link.columns,
          linkVersion: sql`${galleryReviewers.linkVersion} + 1`,
          linkRevokedAt: null,
          linkRevokedBy: null,
          lockedAt: null,
          pinFailures: 0,
          updatedAt: now,
        })
        .where(eq(galleryReviewers.id, reviewer.id));
      await recordGalleryEvent(tx, {
        gallery,
        kind: GalleryEventKind.LinkIssued,
        reviewerId: reviewer.id,
        userId: actor.id,
      });
      await recordGalleryActivity(tx, {
        ctx,
        gallery,
        description: 'link_issued',
        properties: { reviewer_ulid: reviewer.ulid },
      });
      if (data.sendEmail && reviewer.email !== null) {
        addGalleryInvite(outbox, {
          gallery,
          client,
          timeZone: clientTimeZone(client),
          recipient: { name: reviewer.name, email: reviewer.email },
          url: link.url,
        });
      }
      return { url: link.url, email: reviewer.email };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError(GALLERY_MESSAGES.reviewerEmailTaken);
    }
    throw error;
  }
  if (!data.sendEmail) {
    return {
      url: result.url,
      message: GALLERY_MESSAGES.linkIssued,
      emailed: false,
      emailFailed: false,
    };
  }
  if (result.email === null) {
    return {
      url: result.url,
      message: `${GALLERY_MESSAGES.linkIssued} ${GALLERY_MESSAGES.reviewerNoEmail}`,
      emailed: false,
      emailFailed: false,
    };
  }
  const flushed = await outbox.flush();
  if (flushed.mails.failed > 0 || flushed.mails.queued === 0) {
    return {
      url: result.url,
      message: GALLERY_MESSAGES.linkEmailFailed,
      emailed: false,
      emailFailed: true,
    };
  }
  return {
    url: result.url,
    message: GALLERY_MESSAGES.linkIssuedEmailed(result.email),
    emailed: true,
    emailFailed: false,
  };
}

/** "Copiar link": o link atual da pessoa (nulo sem link ou com o link desativado). */
export async function getReviewerLink(
  ctx: RequestContext,
  reviewerUlid: string,
): Promise<string | null> {
  const { reviewer } = await reviewerForShare(ctx, reviewerUlid);
  return currentReviewerLink(reviewer);
}

/** "Desativar link": quem tem o link não entra mais (a sessão cai na próxima página). */
export async function revokeReviewerLink(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ message: string }> {
  const data = parseInput(reviewerRefSchema, input);
  const found = await reviewerForShare(ctx, data.reviewerUlid);
  const actor = requireContextUser(ctx);
  await withTransaction(async (tx) => {
    const { gallery, reviewer } = await lockGalleryAndReviewer(
      tx,
      found.gallery.id,
      found.reviewer.id,
    );
    if (reviewer.userId !== null) {
      throw new ConflictError(GALLERY_MESSAGES.portalReviewerNoLink);
    }
    await assertClientActive(tx, gallery.clientId);
    if (reviewer.linkRevokedAt !== null) {
      return;
    }
    await tx
      .update(galleryReviewers)
      .set({ linkRevokedAt: now, linkRevokedBy: actor.id, updatedAt: now })
      .where(eq(galleryReviewers.id, reviewer.id));
    await recordGalleryEvent(tx, {
      gallery,
      kind: GalleryEventKind.LinkRevoked,
      reviewerId: reviewer.id,
      userId: actor.id,
    });
    await recordGalleryActivity(tx, {
      ctx,
      gallery,
      description: 'link_revoked',
      properties: { reviewer_ulid: reviewer.ulid },
    });
  });
  return { message: GALLERY_MESSAGES.linkRevoked };
}

/** "Desbloquear" (link travado por 10 PINs errados): zera as falhas; o link continua o mesmo. */
export async function unlockReviewerLink(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ message: string }> {
  const data = parseInput(reviewerRefSchema, input);
  const found = await reviewerForShare(ctx, data.reviewerUlid);
  await withTransaction(async (tx) => {
    const { gallery, reviewer } = await lockGalleryAndReviewer(
      tx,
      found.gallery.id,
      found.reviewer.id,
    );
    await assertClientActive(tx, gallery.clientId);
    await tx
      .update(galleryReviewers)
      .set({ lockedAt: null, pinFailures: 0, updatedAt: now })
      .where(eq(galleryReviewers.id, reviewer.id));
  });
  return { message: GALLERY_MESSAGES.linkUnlocked };
}

/**
 * "Remover pessoa" (F.5.1): apaga a pessoa (as sugestões dela vão junto; a escolha, os pedidos e o
 * comprovante ficam com o nome copiado). Com a galeria publicada, a única pessoa que decide não
 * sai (409): sem ela, ninguém envia a escolha.
 */
export async function removeGalleryReviewer(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(reviewerRefSchema, input);
  const found = await reviewerForShare(ctx, data.reviewerUlid);
  const name = await withTransaction(async (tx) => {
    const { gallery, reviewer } = await lockGalleryAndReviewer(
      tx,
      found.gallery.id,
      found.reviewer.id,
    );
    await assertClientActive(tx, gallery.clientId);
    if (
      gallery.status !== GalleryStatus.Draft &&
      reviewer.role === GalleryReviewerRole.Decider &&
      !(await hasDecider(tx, gallery, reviewer.id))
    ) {
      throw new ConflictError(GALLERY_MESSAGES.lastDecider);
    }
    await tx.delete(galleryReviewers).where(eq(galleryReviewers.id, reviewer.id));
    if (reviewer.tokenHash !== null && reviewer.linkRevokedAt === null) {
      await recordGalleryActivity(tx, {
        ctx,
        gallery,
        description: 'link_revoked',
        properties: { reviewer_ulid: reviewer.ulid, removed: true },
      });
    }
    return reviewer.name;
  });
  return { message: GALLERY_MESSAGES.reviewerRemoved(name) };
}
