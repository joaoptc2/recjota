import 'server-only';
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import { RATE_LIMITS, throttle } from '@/server/auth/rate-limit';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  galleries,
  galleryComments,
  galleryItems,
  gallerySelectionItems,
  gallerySubmissions,
  gallerySuggestions,
  NotificationType,
} from '@/server/db/schema';
import {
  ConflictError,
  describeWait,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { dbClock, type RequestEvidence, requestEvidence } from '@/server/lib/evidence';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone } from '@/server/modules/clients/queries';
import { billGalleryExtrasOrUnavailable } from '@/server/modules/finance/from-gallery';
import { publishingManagersAndAuthor } from '@/server/modules/notifications/recipients';
import { insertNotification } from '@/server/modules/notifications/records';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import {
  AppModule,
  FinanceEventSource,
  GalleryCommentShortcut,
  GalleryEventKind,
  GalleryReviewerRole,
  GalleryStatus,
  GallerySubmissionChannel,
} from '@/shared/enums';
import type { GallerySelectionSummary } from '@/shared/galleries-view';
import { formatIn } from '@/shared/rules/datetime';
import { canonicalJson } from '@/shared/rules/evidence';
import {
  canAddToSelection,
  extrasOf,
  GALLERY_MESSAGES,
  type GallerySubmissionEntry,
  galleryFirstName,
  isSelectionLocked,
  selectionCounterText,
  sortSubmissionEntries,
  submissionSnapshotSha256,
} from '@/shared/rules/galleries';
import {
  commentOnItemSchema,
  setSelectedSchema,
  setSuggestedSchema,
  submitSelectionSchema,
} from '@/shared/schemas/galleries';
import {
  deciderDisplayName,
  type GalleryAccess,
  type GalleryActor,
  galleryAvailableUntilLabel,
  resolveGalleryActor,
} from '../access';
import { recordGalleryEvent } from '../activity';
import { queueSubmissionNotices } from '../notify';
import { assertClientActive, type GalleryRow, lockGallery } from '../records';
import { transitionGallery } from '../transition';

/**
 * A escolha do cliente (ESPEC-FASES-2-4, F.5.2), pelo link ou pelo portal:
 *
 * - **coração** (`setSelected`): só quem decide; a escolha é compartilhada entre quem decide.
 *   O `UPDATE galleries … WHERE status = 'open'` trava a galeria na mesma ordem do envio: um
 *   coração e um "Enviar" ao mesmo tempo nunca deixam uma foto fora do comprovante (o coração
 *   que chega depois recebe 409; o envio que chega depois de um coração vê a versão nova e
 *   recebe 409 "A escolha mudou…"). Incluir de novo não duplica; a versão só sobe quando a
 *   escolha muda;
 * - **sugestão** (`setSuggested`): só quem sugere; **pedido de ajuste** (`commentOnItem`): quem
 *   decide ou sugere, um atalho ou texto, sem e-mail por pedido;
 * - **envio** (`submitSelection`): só quem decide; confere situação, prazo, versão, pacote e
 *   preço, o aceite das extras; grava o comprovante imutável (retrato ordenado, SHA-256 do JSON
 *   canônico, IP e navegador, hora do banco), passa a galeria para "Escolha enviada" e avisa a
 *   equipe (in-app na transação; e-mail e push depois do commit). Envio repetido da mesma pessoa
 *   com a mesma escolha devolve o comprovante que já existe.
 *
 * Os corações não viram evento (a trilha guarda o envio).
 */

/**
 * Quem aparece no histórico do financeiro quando a escolha do cliente gera a cobrança das extras:
 * sem nome de pessoa (o histórico sobrevive à exclusão LGPD do cliente).
 */
const GALLERY_CLIENT_FINANCE_ACTOR = Object.freeze({
  userUlid: null,
  label: 'Escolha enviada na galeria',
  source: FinanceEventSource.Galeria,
});

export interface SelectionOptions {
  now?: Date;
}

function throttleKeyFor(actor: GalleryActor): string {
  return actor.rateKey;
}

async function throttleAction(actor: GalleryActor, limit = RATE_LIMITS.galleryAction) {
  try {
    await throttle(limit, throttleKeyFor(actor));
  } catch (error) {
    if (error instanceof RateLimitedError) {
      throw new RateLimitedError(
        error.retryAfterSeconds,
        limit === RATE_LIMITS.galleryAction
          ? GALLERY_MESSAGES.tooManyActions
          : GALLERY_MESSAGES.rateLimited(describeWait(Math.max(1, error.retryAfterSeconds))),
      );
    }
    throw error;
  }
}

/** Quem sugere tentando decidir → 403 com o nome de quem decide. */
async function assertDecider(actor: GalleryActor, tx?: Transaction): Promise<void> {
  if (actor.role === GalleryReviewerRole.Decider) {
    return;
  }
  const name = (await deciderDisplayName(tx ?? getDb(), actor.gallery.id)) ?? 'quem decide';
  throw new ForbiddenError(GALLERY_MESSAGES.reviewerCannotSubmit(name));
}

function dateTimeLabel(date: Date, timeZone: string): string {
  return formatIn(date, "dd/MM 'às' HH:mm", timeZone);
}

/**
 * Por que a escolha não aceita mudança agora (409), com o texto da tela: enviada (por quem e
 * quando), prazo travado, encerrada ou vencida.
 */
async function selectionClosedError(
  tx: Transaction,
  gallery: GalleryRow,
  actor: GalleryActor,
  now: Date,
): Promise<ConflictError> {
  const agency = (await getAgencyBranding()).name;
  const timeZone = displayTimezone(actor.client.timezone);
  if (gallery.status === GalleryStatus.Submitted) {
    const [last] = await tx
      .select({ name: gallerySubmissions.submittedByName, at: gallerySubmissions.submittedAt })
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, gallery.id))
      .orderBy(desc(gallerySubmissions.round))
      .limit(1);
    if (last !== undefined) {
      return new ConflictError(
        GALLERY_MESSAGES.alreadySubmitted(last.name, dateTimeLabel(last.at, timeZone), agency),
      );
    }
  }
  if (gallery.status === GalleryStatus.Open && gallery.selectionDueAt !== null) {
    if (
      isSelectionLocked({
        now,
        status: gallery.status,
        selectionDueAt: gallery.selectionDueAt,
        expiresAt: null,
      })
    ) {
      return new ConflictError(
        GALLERY_MESSAGES.deadlineLocked(
          formatIn(gallery.selectionDueAt, 'dd/MM', timeZone),
          agency,
        ),
      );
    }
  }
  const expired = gallery.expiresAt !== null && gallery.expiresAt.getTime() <= now.getTime();
  if (gallery.status === GalleryStatus.Closed || expired) {
    return new ConflictError(
      GALLERY_MESSAGES.expired(galleryAvailableUntilLabel(gallery, timeZone), agency),
    );
  }
  return new ConflictError(GALLERY_MESSAGES.selectionNotOpen);
}

/** A escolha está trancada para esta galeria agora (não aberta, vencida ou prazo vencido)? */
function lockedNow(gallery: GalleryRow, now: Date): boolean {
  return isSelectionLocked({
    now,
    status: gallery.status,
    selectionDueAt: gallery.selectionDueAt,
    expiresAt: gallery.expiresAt,
  });
}

/**
 * Trava a galeria para mudar a escolha (a mesma ordem do envio): `UPDATE … WHERE status = 'open'`
 * com a última atividade. Fora de "Aguardando escolha" ou com a escolha trancada → 409.
 */
async function lockOpenGallery(
  tx: Transaction,
  actor: GalleryActor,
  now: Date,
): Promise<GalleryRow> {
  const [gallery] = await tx
    .update(galleries)
    .set({ lastActivityAt: now })
    .where(and(eq(galleries.id, actor.gallery.id), eq(galleries.status, GalleryStatus.Open)))
    .returning();
  if (gallery === undefined || lockedNow(gallery, now)) {
    const current = gallery ?? (await lockGallery(tx, actor.gallery.id));
    throw await selectionClosedError(tx, current, actor, now);
  }
  return gallery;
}

/** O item da galeria do ator (mesmo `client_id` e `gallery_id`); senão 404. */
async function itemOfGallery(
  tx: Transaction,
  gallery: Pick<GalleryRow, 'id' | 'clientId'>,
  itemUlid: string,
): Promise<{ id: number; ulid: string; originalFilename: string; position: number }> {
  if (!isUlid(itemUlid)) {
    throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
  }
  const [item] = await tx
    .select({
      id: galleryItems.id,
      ulid: galleryItems.ulid,
      originalFilename: galleryItems.originalFilename,
      position: galleryItems.position,
    })
    .from(galleryItems)
    .where(
      and(
        eq(galleryItems.ulid, itemUlid),
        eq(galleryItems.galleryId, gallery.id),
        eq(galleryItems.clientId, gallery.clientId),
      ),
    )
    .limit(1);
  if (item === undefined) {
    throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
  }
  return item;
}

async function selectedCount(tx: Transaction, galleryId: number): Promise<number> {
  const [{ total } = { total: 0 }] = await tx
    .select({ total: count() })
    .from(gallerySelectionItems)
    .where(eq(gallerySelectionItems.galleryId, galleryId));
  return total;
}

/** Resumo da escolha para a barra (contador, extras, limite). */
export function selectionSummaryOf(
  gallery: Pick<
    GalleryRow,
    'selectionVersion' | 'includedCount' | 'allowExtras' | 'extraPriceCents'
  >,
  selected: number,
  locked: boolean,
): GallerySelectionSummary {
  const input = {
    selected,
    included: gallery.includedCount,
    allowExtras: gallery.allowExtras,
    priceCents: gallery.extraPriceCents,
  };
  const extras = extrasOf(input);
  return {
    selectionVersion: gallery.selectionVersion,
    selected,
    included: gallery.includedCount,
    extras: extras.blocked ? 0 : extras.extras,
    extraTotalCents: extras.totalCents,
    counterText: selectionCounterText(input),
    atLimit: !canAddToSelection(input),
    locked,
  };
}

/**
 * Coração (♡ Incluir / ♥ Na escolha). Sem extras e no limite do pacote → 409 "Tire uma foto…".
 * Devolve a versão e o resumo para a barra.
 */
export async function setSelected(
  access: GalleryAccess,
  input: unknown,
  options: SelectionOptions = {},
): Promise<{ selected: boolean; summary: GallerySelectionSummary; message: string }> {
  const data = parseInput(setSelectedSchema, input);
  const now = options.now ?? new Date();
  const actor = await resolveGalleryActor(access, now);
  await assertDecider(actor);
  await throttleAction(actor);
  return withTransaction(async (tx) => {
    let gallery = await lockOpenGallery(tx, actor, now);
    const item = await itemOfGallery(tx, gallery, data.itemUlid);
    let changed = false;
    if (data.selected) {
      const current = await selectedCount(tx, gallery.id);
      const [already] = await tx
        .select({ id: gallerySelectionItems.id })
        .from(gallerySelectionItems)
        .where(
          and(
            eq(gallerySelectionItems.galleryId, gallery.id),
            eq(gallerySelectionItems.itemId, item.id),
          ),
        )
        .limit(1);
      if (already === undefined) {
        if (
          !canAddToSelection({
            selected: current,
            included: gallery.includedCount,
            allowExtras: gallery.allowExtras,
            priceCents: gallery.extraPriceCents,
          })
        ) {
          throw new ConflictError(
            GALLERY_MESSAGES.noExtrasAtLimit(gallery.includedCount ?? current),
          );
        }
        const inserted = await tx
          .insert(gallerySelectionItems)
          .values({
            clientId: gallery.clientId,
            galleryId: gallery.id,
            itemId: item.id,
            addedByReviewerId: actor.reviewer.id,
            addedByUserId: actor.userId,
          })
          .onConflictDoNothing({
            target: [gallerySelectionItems.galleryId, gallerySelectionItems.itemId],
          })
          .returning({ id: gallerySelectionItems.id });
        changed = inserted.length > 0;
      }
    } else {
      const removed = await tx
        .delete(gallerySelectionItems)
        .where(
          and(
            eq(gallerySelectionItems.galleryId, gallery.id),
            eq(gallerySelectionItems.itemId, item.id),
          ),
        )
        .returning({ id: gallerySelectionItems.id });
      changed = removed.length > 0;
    }
    if (changed) {
      const [bumped] = await tx
        .update(galleries)
        .set({ selectionVersion: sql`${galleries.selectionVersion} + 1` })
        .where(eq(galleries.id, gallery.id))
        .returning();
      if (bumped !== undefined) {
        gallery = bumped;
      }
    }
    await assertClientActive(tx, gallery.clientId);
    const summary = selectionSummaryOf(gallery, await selectedCount(tx, gallery.id), false);
    return {
      selected: data.selected,
      summary,
      message: GALLERY_MESSAGES.selectionSaved(data.selected),
    };
  });
}

/** Sugestão (👍 Sugerir) de quem só sugere; a escolha não muda. */
export async function setSuggested(
  access: GalleryAccess,
  input: unknown,
  options: SelectionOptions = {},
): Promise<{ suggested: boolean; message: string }> {
  const data = parseInput(setSuggestedSchema, input);
  const now = options.now ?? new Date();
  const actor = await resolveGalleryActor(access, now);
  if (actor.role !== GalleryReviewerRole.Reviewer) {
    throw new ForbiddenError(GALLERY_MESSAGES.deciderCannotSuggest);
  }
  await throttleAction(actor);
  await withTransaction(async (tx) => {
    const gallery = await lockOpenGallery(tx, actor, now);
    const item = await itemOfGallery(tx, gallery, data.itemUlid);
    if (data.suggested) {
      await tx
        .insert(gallerySuggestions)
        .values({
          clientId: gallery.clientId,
          galleryId: gallery.id,
          itemId: item.id,
          reviewerId: actor.reviewer.id,
        })
        .onConflictDoNothing({
          target: [gallerySuggestions.reviewerId, gallerySuggestions.itemId],
        });
    } else {
      await tx
        .delete(gallerySuggestions)
        .where(
          and(
            eq(gallerySuggestions.reviewerId, actor.reviewer.id),
            eq(gallerySuggestions.itemId, item.id),
          ),
        );
    }
    await assertClientActive(tx, gallery.clientId);
  });
  return { suggested: data.suggested, message: GALLERY_MESSAGES.suggestionSaved(data.suggested) };
}

/**
 * "Pedir ajuste" numa foto: um atalho ("Clarear"…) ou texto até 500 caracteres, de quem decide ou
 * sugere, na rodada atual. Com a escolha enviada → 409 "Para pedir ajustes, fale com a agência".
 */
export async function commentOnItem(
  access: GalleryAccess,
  input: unknown,
  options: SelectionOptions = {},
): Promise<{ commentUlid: string; message: string }> {
  const data = parseInput(commentOnItemSchema, input);
  const now = options.now ?? new Date();
  const actor = await resolveGalleryActor(access, now);
  await throttleAction(actor);
  const agency = (await getAgencyBranding()).name;
  const commentUlid = await withTransaction(async (tx) => {
    const [gallery] = await tx
      .update(galleries)
      .set({ lastActivityAt: now })
      .where(and(eq(galleries.id, actor.gallery.id), eq(galleries.status, GalleryStatus.Open)))
      .returning();
    if (gallery === undefined || lockedNow(gallery, now)) {
      const current = gallery ?? (await lockGallery(tx, actor.gallery.id));
      if (current.status === GalleryStatus.Submitted) {
        throw new ConflictError(GALLERY_MESSAGES.commentAfterSubmit(agency));
      }
      throw await selectionClosedError(tx, current, actor, now);
    }
    const item = await itemOfGallery(tx, gallery, data.itemUlid);
    const [comment] = await tx
      .insert(galleryComments)
      .values({
        clientId: gallery.clientId,
        galleryId: gallery.id,
        itemId: item.id,
        reviewerId: actor.reviewer.id,
        userId: actor.userId,
        authorName: actor.name,
        shortcut: data.shortcut,
        body: data.body,
        round: gallery.round,
      })
      .returning({ ulid: galleryComments.ulid });
    await assertClientActive(tx, gallery.clientId);
    if (comment === undefined) {
      throw new Error('O pedido de ajuste não foi gravado.');
    }
    return comment.ulid;
  });
  const label =
    data.shortcut !== null ? GalleryCommentShortcut.label(data.shortcut) : (data.body ?? '');
  return { commentUlid, message: GALLERY_MESSAGES.commentSaved(label) };
}

export interface SubmissionResult {
  submissionUlid: string;
  round: number;
  itemCount: number;
  extraCount: number;
  extraTotalCents: number;
  submittedAt: Date;
  /** O mesmo envio de novo (duplo clique): nada foi gravado. */
  repeated: boolean;
  message: string;
}

/** As fotos da escolha, na ordem da galeria, como entram no retrato do comprovante. */
export async function selectionEntries(
  tx: Transaction,
  galleryId: number,
): Promise<GallerySubmissionEntry[]> {
  const rows = await tx
    .select({
      ulid: galleryItems.ulid,
      filename: galleryItems.originalFilename,
      position: galleryItems.position,
    })
    .from(gallerySelectionItems)
    .innerJoin(galleryItems, eq(galleryItems.id, gallerySelectionItems.itemId))
    .where(eq(gallerySelectionItems.galleryId, galleryId))
    .orderBy(asc(galleryItems.position), asc(galleryItems.id));
  return sortSubmissionEntries(
    rows.map((row) => ({ u: row.ulid, f: row.filename, p: row.position })),
  );
}

/**
 * "Enviar minha escolha" (F.5.2): só quem decide; 10 por hora por pessoa. Galeria travada
 * (`FOR NO KEY UPDATE`); já enviada pela mesma pessoa com a mesma escolha → devolve o comprovante
 * (idempotente); senão: aberta, sem trava de prazo, versão revisada igual, pacote e preço iguais
 * aos da revisão, ao menos uma foto, extras aceitas. Grava o comprovante, passa para "Escolha
 * enviada", grava o aviso in-app da equipe; depois do commit, e-mail e push à equipe e o
 * comprovante para quem enviou (com e-mail).
 */
export async function submitSelection(
  access: GalleryAccess,
  input: unknown,
  options: SelectionOptions & { meta?: RequestEvidence } = {},
): Promise<SubmissionResult> {
  const data = parseInput(submitSelectionSchema, input);
  const now = options.now ?? new Date();
  const actor = await resolveGalleryActor(access, now);
  await assertDecider(actor);
  await throttleAction(actor, RATE_LIMITS.gallerySubmit);
  const meta = options.meta ?? (await requestEvidence());
  const branding = await getAgencyBranding();
  const timeZone = displayTimezone(actor.client.timezone);

  const outcome = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, actor.gallery.id);
    const entries = await selectionEntries(tx, gallery.id);

    if (gallery.status === GalleryStatus.Submitted) {
      const [last] = await tx
        .select()
        .from(gallerySubmissions)
        .where(
          and(
            eq(gallerySubmissions.galleryId, gallery.id),
            eq(gallerySubmissions.round, gallery.round),
          ),
        )
        .limit(1);
      if (
        last !== undefined &&
        last.reviewerId === actor.reviewer.id &&
        canonicalJson(sortSubmissionEntries(last.items)) === canonicalJson(entries)
      ) {
        return { repeated: true as const, submission: last, gallery };
      }
      throw await selectionClosedError(tx, gallery, actor, now);
    }
    if (gallery.status !== GalleryStatus.Open || lockedNow(gallery, now)) {
      throw await selectionClosedError(tx, gallery, actor, now);
    }
    if (gallery.selectionVersion !== data.expectedSelectionVersion) {
      throw new ConflictError(GALLERY_MESSAGES.selectionChanged);
    }
    if (
      data.expectedIncludedCount !== undefined &&
      data.expectedIncludedCount !== gallery.includedCount
    ) {
      throw new ConflictError(GALLERY_MESSAGES.packageChanged(gallery.includedCount));
    }
    if (
      data.expectedExtraPriceCents !== undefined &&
      data.expectedExtraPriceCents !== gallery.extraPriceCents
    ) {
      throw new ConflictError(GALLERY_MESSAGES.priceChanged(gallery.extraPriceCents ?? 0));
    }
    if (entries.length === 0) {
      throw ValidationError.field('items', GALLERY_MESSAGES.submitNeedsItems);
    }
    const extras = extrasOf({
      selected: entries.length,
      included: gallery.includedCount,
      allowExtras: gallery.allowExtras,
      priceCents: gallery.extraPriceCents,
    });
    if (extras.blocked) {
      throw new ConflictError(
        GALLERY_MESSAGES.overPackageNoExtras(gallery.includedCount ?? 0, extras.extras),
      );
    }
    if (extras.extras > 0 && !data.acknowledgeExtras) {
      throw ValidationError.field(
        'acknowledgeExtras',
        GALLERY_MESSAGES.acknowledgeExtras(extras.extras, extras.totalCents),
      );
    }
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
        channel:
          actor.channel === 'link'
            ? GallerySubmissionChannel.Link
            : GallerySubmissionChannel.Portal,
        reviewerId: actor.reviewer.id,
        userId: actor.userId,
        submittedByName: submittedBy.name,
        submittedByEmail: submittedBy.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
        itemCount: entries.length,
        extraCount: extras.extras,
        includedCountSnapshot: gallery.includedCount,
        extraUnitPriceCents: gallery.extraPriceCents,
        extraTotalCents: extras.totalCents,
        extrasAcknowledgedAt: extras.extras > 0 ? submittedAt : null,
        items: entries,
        snapshotSha256,
        submittedAt,
      })
      .returning();
    if (submission === undefined) {
      throw new Error('O comprovante da escolha não foi gravado.');
    }
    // ESPEC-FASE-5, G.4: as extras viram título a receber na mesma transação; falha desfaz o envio.
    await billGalleryExtrasOrUnavailable(
      tx,
      { gallery, submission, actor: GALLERY_CLIENT_FINANCE_ACTOR, userId: null },
      'client',
    );
    const after = await transitionGallery(tx, gallery, GalleryStatus.Submitted, {
      submittedAt,
      lastActivityAt: submittedAt,
    });
    await recordGalleryEvent(tx, {
      gallery: after,
      kind: GalleryEventKind.Submitted,
      reviewerId: actor.reviewer.id,
      userId: actor.userId,
      meta,
      details: { items: entries.length, extras: extras.extras, round: after.round },
    });
    const team = await publishingManagersAndAuthor(
      tx,
      after.clientId,
      after.createdBy,
      AppModule.Galerias,
    );
    for (const person of team) {
      await insertNotification(tx, NotificationType.GallerySelectionSubmitted, person.id, {
        client_ulid: actor.client.ulid,
        gallery_ulid: after.ulid,
        submission_ulid: submission.ulid,
        gallery_title: after.title,
        items: entries.length,
        extras: extras.extras,
        submitted_by: galleryFirstName(submittedBy.name),
      });
    }
    await assertClientActive(tx, after.clientId);
    return { repeated: false as const, submission, gallery: after, team };
  });

  const { submission } = outcome;
  if (!outcome.repeated) {
    await queueSubmissionNotices({
      actor,
      gallery: outcome.gallery,
      submission,
      team: outcome.team,
      timeZone,
      agencyName: branding.name,
    });
  }
  return {
    submissionUlid: submission.ulid,
    round: submission.round,
    itemCount: submission.itemCount,
    extraCount: submission.extraCount,
    extraTotalCents: submission.extraTotalCents,
    submittedAt: submission.submittedAt,
    repeated: outcome.repeated,
    message: GALLERY_MESSAGES.submitted(
      dateTimeLabel(submission.submittedAt, timeZone),
      branding.name,
    ),
  };
}
