import 'server-only';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { galleryPolicy, settingPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  clients,
  galleries,
  galleryEvents,
  galleryItems,
  mediaAssets,
  postMedia,
  posts,
} from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { logger as rootLogger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { deleteAssetFiles } from '@/server/modules/media/actions/delete-media';
import { getStorage } from '@/server/storage';
import { GalleryEventKind, GalleryProofStatus, GalleryStatus } from '@/shared/enums';
import { formatIn } from '@/shared/rules/datetime';
import {
  alreadyPurgedAt,
  classifyGalleryAssets,
  firstPurgedAt,
  GALLERY_LIMITS,
  GALLERY_MESSAGES,
  GALLERY_PURGE_TIMEZONE,
  type GalleryPurgeDates,
  type GalleryRetentionRule,
  galleryPurgeDates,
  type PurgeScope,
  pendingPurgeAt,
  retentionIsOff,
} from '@/shared/rules/galleries';
import {
  galleryRetentionHoldSchema,
  previewGalleryRetentionSchema,
  purgeGalleryMediaSchema,
  saveExtrasBillingSchema,
  saveGalleryRetentionSchema,
} from '@/shared/schemas/galleries';
import { recordGalleryActivity, recordGalleryEvent } from './activity';
import { expireActiveDownloads, removeDownloadFiles } from './downloads';
import { assertClientActive, findGalleryByUlid, type GalleryRow, lockGallery } from './records';
import {
  GALLERY_G2_SETTING_KEYS,
  readExtrasDueDays,
  readRetentionRule,
  readRetentionRuleLocked,
  writeAgencySetting,
} from './retention-settings';

/**
 * Tempo de guarda das galerias (ESPEC-FASE-5, G.4; decisões 4 e 5 do dono: "O link não funciona
 * mais mas as fotos permanecem no servidor até que eu exclua / O tempo de guardar vai ser
 * configurável").
 *
 * - **Regra** (Configurações › Galerias): padrão "Até eu excluir" nas duas (nada sai sem o
 *   proprietário escolher); 3, 6, 12 ou 24 meses depois do encerramento, separados para as fotos
 *   não entregues e as entregues; piso de 15 dias a partir de agora; prévia com a contagem
 *   (`confirmCount`) e "Entendi que as fotos apagadas não voltam."; salvar exige `settings.manage`
 *   **e** `galleries.purge`.
 * - **Datas**: gravadas na galeria ao encerrar (`closeGallery`/`closeExpired`) com a regra lida na
 *   mesma transação (`settings` antes de `galleries`); "Guardar até eu excluir" zera; reativar zera.
 * - **Apagar** (`purgeGalleryMediaInTx`): trava itens e mídias, confere `mediaStillReferenced` (post
 *   não excluído; outra galeria ainda não limpa), faz o soft delete, zera prova e grade, expira os
 *   .zip e grava `*_purged_at`; os arquivos saem do disco depois do commit.
 */

type DateLike = Date | null;

export interface RetentionSettingsView {
  rule: GalleryRetentionRule;
  savedAt: string | null;
  dueDays: number;
  /** `settings.manage` e `galleries.purge`: pode salvar o tempo de guarda. */
  canEditRetention: boolean;
  /** `settings.manage`: pode salvar o vencimento das extras. */
  canEditExtras: boolean;
  upcoming: UpcomingPurge[];
}

export interface UpcomingPurge {
  galleryUlid: string;
  title: string;
  clientName: string;
  purgeAt: Date;
  purgeLabel: string;
}

function dayLabel(date: Date): string {
  return formatIn(date, 'dd/MM/yyyy', GALLERY_PURGE_TIMEZONE);
}

function shortDayLabel(date: Date): string {
  return formatIn(date, 'dd/MM', GALLERY_PURGE_TIMEZONE);
}

function canManageSettings(ctx: RequestContext): boolean {
  return can(ctx, settingPolicy, 'update', { clientId: null });
}

function canEditRetention(ctx: RequestContext): boolean {
  return canManageSettings(ctx) && galleryPolicy.purgeMedia(ctx);
}

/** As linhas "Apagam nos próximos 30 dias" (galerias encerradas, sem "Guardar até eu excluir"). */
export async function upcomingPurges(
  db: DbOrTx,
  now: Date,
  days: number = GALLERY_LIMITS.purgeUpcomingDays,
): Promise<UpcomingPurge[]> {
  const limit = new Date(now.getTime() + days * 86_400_000);
  const rows = await db
    .select({
      ulid: galleries.ulid,
      title: galleries.title,
      clientName: clients.name,
      rawPurgeAfter: galleries.rawPurgeAfter,
      deliveredPurgeAfter: galleries.deliveredPurgeAfter,
      rawPurgedAt: galleries.rawPurgedAt,
      deliveredPurgedAt: galleries.deliveredPurgedAt,
    })
    .from(galleries)
    .innerJoin(clients, and(eq(clients.id, galleries.clientId), isNull(clients.deletedAt)))
    .where(
      and(
        eq(galleries.status, GalleryStatus.Closed),
        eq(galleries.retentionHold, false),
        or(
          and(isNull(galleries.rawPurgedAt), sql`${galleries.rawPurgeAfter} <= ${limit}`),
          and(
            isNull(galleries.deliveredPurgedAt),
            sql`${galleries.deliveredPurgeAfter} <= ${limit}`,
          ),
        ),
      ),
    )
    .limit(200);
  return rows
    .map((row) => ({ row, purgeAt: pendingPurgeAt(row) }))
    .filter(
      (entry): entry is { row: (typeof rows)[number]; purgeAt: Date } => entry.purgeAt !== null,
    )
    .sort((a, b) => a.purgeAt.getTime() - b.purgeAt.getTime())
    .map(({ row, purgeAt }) => ({
      galleryUlid: row.ulid,
      title: row.title,
      clientName: row.clientName,
      purgeAt,
      purgeLabel: dayLabel(purgeAt),
    }));
}

/** Configurações › Galerias: tempo de guarda, vencimento das extras e a lista dos próximos 30 dias. */
export async function loadRetentionSettings(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<RetentionSettingsView> {
  assertCan(ctx, settingPolicy, 'view', { clientId: null });
  const db = getDb();
  const stored = await readRetentionRule(db);
  return {
    rule: { rawMonths: stored.rawMonths, deliveredMonths: stored.deliveredMonths },
    savedAt: stored.savedAt,
    dueDays: await readExtrasDueDays(db),
    canEditRetention: canEditRetention(ctx),
    canEditExtras: canManageSettings(ctx),
    upcoming: await upcomingPurges(db, now),
  };
}

// ---------------------------------------------------------------------------
// Prévia e "Salvar tempo de guarda"

interface ClosedGalleryDates {
  id: number;
  closedAt: Date | null;
  retentionHold: boolean;
  rawPurgeAfter: DateLike;
  deliveredPurgeAfter: DateLike;
  rawPurgedAt: DateLike;
  deliveredPurgedAt: DateLike;
}

/**
 * As datas novas de uma galeria encerrada sob a regra nova: só a parte cujo prazo mudou é
 * recalculada (com o piso de 15 dias a partir de agora); a outra mantém a data que já tinha.
 */
function recomputeDates(
  gallery: ClosedGalleryDates,
  previous: GalleryRetentionRule,
  next: GalleryRetentionRule,
  now: Date,
): GalleryPurgeDates {
  const fresh = galleryPurgeDates({
    closedAt: gallery.closedAt,
    hold: gallery.retentionHold,
    rule: next,
    floorFrom: now,
    current: gallery,
  });
  return {
    rawPurgeAfter:
      previous.rawMonths === next.rawMonths && gallery.rawPurgeAfter !== null
        ? gallery.rawPurgeAfter
        : fresh.rawPurgeAfter,
    deliveredPurgeAfter:
      previous.deliveredMonths === next.deliveredMonths && gallery.deliveredPurgeAfter !== null
        ? gallery.deliveredPurgeAfter
        : fresh.deliveredPurgeAfter,
  };
}

const closedDateColumns = {
  id: galleries.id,
  closedAt: galleries.closedAt,
  retentionHold: galleries.retentionHold,
  rawPurgeAfter: galleries.rawPurgeAfter,
  deliveredPurgeAfter: galleries.deliveredPurgeAfter,
  rawPurgedAt: galleries.rawPurgedAt,
  deliveredPurgedAt: galleries.deliveredPurgedAt,
};

const closedNotFullyPurged = and(
  eq(galleries.status, GalleryStatus.Closed),
  or(isNull(galleries.rawPurgedAt), isNull(galleries.deliveredPurgedAt)),
);

interface RetentionPlan {
  count: number;
  first: Date | null;
  changes: { id: number; dates: GalleryPurgeDates; changed: boolean }[];
}

function planRetention(
  rows: readonly ClosedGalleryDates[],
  previous: GalleryRetentionRule,
  next: GalleryRetentionRule,
  now: Date,
): RetentionPlan {
  let count = 0;
  let first: Date | null = null;
  const changes: RetentionPlan['changes'] = [];
  for (const row of rows) {
    const dates = recomputeDates(row, previous, next, now);
    const pending = pendingPurgeAt({ ...row, ...dates });
    if (pending !== null) {
      count += 1;
      first = first === null || pending.getTime() < first.getTime() ? pending : first;
    }
    const changed =
      (dates.rawPurgeAfter?.getTime() ?? null) !== (row.rawPurgeAfter?.getTime() ?? null) ||
      (dates.deliveredPurgeAfter?.getTime() ?? null) !==
        (row.deliveredPurgeAfter?.getTime() ?? null);
    changes.push({ id: row.id, dates, changed });
  }
  return { count, first, changes };
}

function previewMessage(plan: RetentionPlan, now: Date): string {
  if (plan.first === null) {
    return GALLERY_MESSAGES.retentionPreview(0, null, null);
  }
  const days = Math.max(0, Math.ceil((plan.first.getTime() - now.getTime()) / 86_400_000));
  return GALLERY_MESSAGES.retentionPreview(plan.count, dayLabel(plan.first), days);
}

function assertCanEditRetention(ctx: RequestContext): void {
  assertCan(ctx, settingPolicy, 'update', { clientId: null });
  assertCan(ctx, galleryPolicy, 'purgeMedia');
}

/** Prévia: quantas galerias encerradas entram na fila com a regra escolhida e a primeira data. */
export async function previewGalleryRetention(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ count: number; firstLabel: string | null; message: string }> {
  assertCanEditRetention(ctx);
  const data = parseInput(previewGalleryRetentionSchema, input);
  const db = getDb();
  const previous = await readRetentionRule(db);
  const rows = await db.select(closedDateColumns).from(galleries).where(closedNotFullyPurged);
  const plan = planRetention(rows, previous, data, now);
  return {
    count: plan.count,
    firstLabel: plan.first === null ? null : dayLabel(plan.first),
    message: previewMessage(plan, now),
  };
}

/**
 * "Salvar tempo de guarda": trava a linha da regra (`FOR UPDATE`) e depois as galerias encerradas
 * (ordem por id); a contagem tem de bater com a da prévia (409 "A lista mudou…"); grava a regra e
 * as datas novas (o estágio dos avisos volta a 0 onde a data mudou).
 */
export async function saveGalleryRetention(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ message: string; queued: number }> {
  assertCanEditRetention(ctx);
  const actor = requireContextUser(ctx);
  const data = parseInput(saveGalleryRetentionSchema, input);
  const next: GalleryRetentionRule = {
    rawMonths: data.rawMonths,
    deliveredMonths: data.deliveredMonths,
  };
  const off = retentionIsOff(next);
  if (!off && !data.acknowledge) {
    throw ValidationError.field('acknowledge', GALLERY_MESSAGES.retentionAcknowledgeRequired);
  }
  const queued = await withTransaction(async (tx) => {
    const previous = await readRetentionRuleLocked(tx, 'update');
    const rows = await tx
      .select(closedDateColumns)
      .from(galleries)
      .where(closedNotFullyPurged)
      .orderBy(asc(galleries.id))
      .for('no key update');
    const plan = planRetention(rows, previous, next, now);
    if (!off && data.confirmCount !== plan.count) {
      throw new ConflictError(GALLERY_MESSAGES.retentionChanged);
    }
    await writeAgencySetting(tx, GALLERY_G2_SETTING_KEYS.retention, {
      ...next,
      savedAt: now.toISOString(),
      savedByUlid: actor.ulid,
    });
    for (const change of plan.changes) {
      if (!change.changed) {
        continue;
      }
      await tx
        .update(galleries)
        .set({ ...change.dates, purgeNoticeStage: 0, updatedAt: sql`now()` })
        .where(eq(galleries.id, change.id));
    }
    return plan.count;
  });
  return {
    queued,
    message: off ? GALLERY_MESSAGES.retentionSavedOff : GALLERY_MESSAGES.retentionSaved(queued),
  };
}

/** "Fotos extras": o vencimento da cobrança (0 a 60 dias depois da escolha). */
export async function saveExtrasBilling(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  assertCan(ctx, settingPolicy, 'update', { clientId: null });
  const data = parseInput(saveExtrasBillingSchema, input);
  await writeAgencySetting(getDb(), GALLERY_G2_SETTING_KEYS.extrasBilling, {
    dueDays: data.dueDays,
  });
  return { message: GALLERY_MESSAGES.extrasBillingSaved(data.dueDays) };
}

// ---------------------------------------------------------------------------
// Datas ao encerrar, ligar/desligar "Guardar até eu excluir" e reativar

/**
 * As datas de apagar para uma galeria que está sendo encerrada (lê a regra **na** transação, antes
 * de travar a galeria). Para `closeGallery` e `closeExpired`.
 */
export async function purgeDatesForClose(
  tx: Transaction,
  input: { closedAt: Date; hold: boolean },
): Promise<GalleryPurgeDates & { purgeNoticeStage: number }> {
  const rule = await readRetentionRuleLocked(tx, 'share');
  const dates = galleryPurgeDates({
    closedAt: input.closedAt,
    hold: input.hold,
    rule,
    floorFrom: input.closedAt,
  });
  return { ...dates, purgeNoticeStage: 0 };
}

/** O texto "Fotos não entregues: apagam em 12/03/2027. Entregues: até você excluir." */
export function retentionLineFor(gallery: {
  status: GalleryStatus;
  retentionHold: boolean;
  rawPurgeAfter: DateLike;
  deliveredPurgeAfter: DateLike;
}): string {
  if (gallery.retentionHold) {
    return GALLERY_MESSAGES.retentionHoldOnLine;
  }
  if (gallery.status !== GalleryStatus.Closed) {
    return GALLERY_MESSAGES.retentionOpenGallery;
  }
  return GALLERY_MESSAGES.retentionLine(
    gallery.rawPurgeAfter === null ? null : dayLabel(gallery.rawPurgeAfter),
    gallery.deliveredPurgeAfter === null ? null : dayLabel(gallery.deliveredPurgeAfter),
  );
}

/** Galeria por ULID para "Guardar até eu excluir" e "Apagar fotos agora" (`galleries.purge`). */
async function galleryForPurge(ctx: RequestContext, galleryUlid: string): Promise<GalleryRow> {
  const gallery = await findGalleryByUlid(galleryUlid);
  await assertClientActive(getDb(), gallery.clientId);
  assertCan(ctx, galleryPolicy, 'purgeMedia', gallery);
  return gallery;
}

/**
 * "Guardar até eu excluir" ligado: as datas pendentes saem; desligado: recalculadas com o piso de
 * 15 dias a partir de agora. Os dois zeram o estágio dos avisos.
 */
export async function setGalleryRetentionHold(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ message: string; gallery: GalleryRow }> {
  const data = parseInput(galleryRetentionHoldSchema, input);
  const found = await galleryForPurge(ctx, data.galleryUlid);
  const gallery = await withTransaction(async (tx) => {
    const rule = await readRetentionRuleLocked(tx, 'share');
    const before = await lockGallery(tx, found.id);
    await assertClientActive(tx, before.clientId);
    const dates =
      before.status === GalleryStatus.Closed
        ? galleryPurgeDates({
            closedAt: before.closedAt,
            hold: data.hold,
            rule,
            floorFrom: now,
            current: before,
          })
        : { rawPurgeAfter: null, deliveredPurgeAfter: null };
    const [after] = await tx
      .update(galleries)
      .set({ retentionHold: data.hold, ...dates, purgeNoticeStage: 0, updatedAt: now })
      .where(eq(galleries.id, before.id))
      .returning();
    if (after === undefined) {
      throw new Error('Não foi possível gravar o tempo de guarda da galeria.');
    }
    await recordGalleryActivity(tx, {
      ctx,
      gallery: after,
      description: 'retention_hold_changed',
      properties: { hold: data.hold },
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
  return {
    gallery,
    message: data.hold
      ? GALLERY_MESSAGES.holdOn
      : GALLERY_MESSAGES.holdOff(retentionLineFor(gallery)),
  };
}

/** A data das fotos apagadas e se foi a rotina (tempo de guarda) que apagou. */
export async function purgedInfo(
  db: DbOrTx,
  gallery: Pick<GalleryRow, 'id' | 'rawPurgedAt' | 'deliveredPurgedAt'>,
): Promise<{ at: Date; byRetention: boolean } | null> {
  const at = firstPurgedAt(gallery);
  if (at === null) {
    return null;
  }
  const [event] = await db
    .select({ details: galleryEvents.details })
    .from(galleryEvents)
    .where(
      and(
        eq(galleryEvents.galleryId, gallery.id),
        eq(galleryEvents.kind, GalleryEventKind.MediaPurged),
      ),
    )
    .orderBy(asc(galleryEvents.id))
    .limit(1);
  const origin = (event?.details as { origem?: unknown } | null)?.origem;
  return { at, byRetention: origin === 'guarda' };
}

/**
 * O aviso da galeria com fotos apagadas ("As fotos desta galeria foram apagadas em 12/03 (tempo de
 * guarda). A escolha e o comprovante continuam aqui…", G.5), ou nulo se nada foi apagado.
 */
export async function purgedNoticeFor(
  db: DbOrTx,
  gallery: Pick<GalleryRow, 'id' | 'rawPurgedAt' | 'deliveredPurgedAt'>,
): Promise<string | null> {
  const info = await purgedInfo(db, gallery);
  return info === null
    ? null
    : GALLERY_MESSAGES.purgedNotice(shortDayLabel(info.at), info.byRetention);
}

/** Reativar com fotos apagadas: 409 com a data (G5-D17). Para `reactivateGallery`. */
export async function assertReactivatable(tx: Transaction, gallery: GalleryRow): Promise<void> {
  const info = await purgedInfo(tx, gallery);
  if (info !== null) {
    throw new ConflictError(
      GALLERY_MESSAGES.reactivatePurged(shortDayLabel(info.at), info.byRetention),
    );
  }
}

// ---------------------------------------------------------------------------
// Apagar as fotos (núcleo, "Apagar fotos agora", exclusão com a caixa marcada e rotina)

export type PurgeOrigin = 'guarda' | 'agencia' | 'exclusao';

export interface PurgeOutcome {
  scope: PurgeScope;
  deleted: number;
  keptInPosts: number;
  keptInGalleries: number;
  /** Arquivos a apagar depois do commit (originais, miniaturas, previews, provas, grades, .zip). */
  files: {
    assets: (typeof mediaAssets.$inferSelect)[];
    derived: string[];
    zips: string[];
  };
}

/**
 * Onde cada mídia ainda é usada fora desta galeria: `post` (post não excluído) ou `gallery` (item
 * de outra galeria que ainda não foi limpa por inteiro). Comentário e termo de imagem não seguram.
 */
export async function mediaStillReferenced(
  tx: Transaction,
  ids: readonly number[],
  galleryId: number,
): Promise<Map<number, 'post' | 'gallery'>> {
  const found = new Map<number, 'post' | 'gallery'>();
  if (ids.length === 0) {
    return found;
  }
  const inPosts = await tx
    .selectDistinct({ id: postMedia.mediaAssetId })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .where(and(inArray(postMedia.mediaAssetId, [...ids]), isNull(posts.deletedAt)));
  for (const row of inPosts) {
    found.set(row.id, 'post');
  }
  const inGalleries = await tx
    .select({ media: galleryItems.mediaAssetId, final: galleryItems.finalMediaAssetId })
    .from(galleryItems)
    .innerJoin(galleries, eq(galleries.id, galleryItems.galleryId))
    .where(
      and(
        ne(galleryItems.galleryId, galleryId),
        or(
          inArray(galleryItems.mediaAssetId, [...ids]),
          inArray(galleryItems.finalMediaAssetId, [...ids]),
        ),
        or(isNull(galleries.rawPurgedAt), isNull(galleries.deliveredPurgedAt)),
      ),
    );
  const wanted = new Set(ids);
  for (const row of inGalleries) {
    for (const id of [row.media, row.final]) {
      if (id !== null && wanted.has(id) && !found.has(id)) {
        found.set(id, 'gallery');
      }
    }
  }
  return found;
}

/**
 * Núcleo do apagar (na transação de quem chama, com a galeria já travada): itens (`FOR UPDATE`) →
 * mídias por id (`FOR UPDATE`) → conferência de uso → soft delete → prova e grade zeradas → .zip
 * expirados → `*_purged_at` e estágio 0 → evento `media_purged` com as contagens.
 */
export async function purgeGalleryMediaInTx(
  tx: Transaction,
  gallery: GalleryRow,
  scope: PurgeScope,
  options: { userId: number | null; origin: PurgeOrigin; now?: Date },
): Promise<PurgeOutcome> {
  const now = options.now ?? new Date();
  const items = await tx
    .select({
      id: galleryItems.id,
      mediaAssetId: galleryItems.mediaAssetId,
      finalMediaAssetId: galleryItems.finalMediaAssetId,
      externalFinalUrl: galleryItems.externalFinalUrl,
      releasedAt: galleryItems.releasedAt,
      proofPath: galleryItems.proofPath,
      gridPath: galleryItems.gridPath,
    })
    .from(galleryItems)
    .where(eq(galleryItems.galleryId, gallery.id))
    .orderBy(asc(galleryItems.id))
    .for('update');
  const finalIds = items
    .map((item) => item.finalMediaAssetId)
    .filter((id): id is number => id !== null);
  const liveFinals =
    finalIds.length === 0
      ? new Set<number>()
      : new Set(
          (
            await tx
              .select({ id: mediaAssets.id })
              .from(mediaAssets)
              .where(and(inArray(mediaAssets.id, finalIds), isNull(mediaAssets.deletedAt)))
          ).map((row) => row.id),
        );
  const classified = classifyGalleryAssets(
    items.map((item) => ({
      mediaAssetId: item.mediaAssetId,
      finalMediaAssetId: item.finalMediaAssetId,
      finalAvailable: item.finalMediaAssetId !== null && liveFinals.has(item.finalMediaAssetId),
      externalFinalUrl: item.externalFinalUrl,
      released: item.releasedAt !== null,
    })),
  );
  const scopeIds = [
    ...(scope === 'delivered' ? [] : classified.raw),
    ...(scope === 'raw' ? [] : classified.delivered),
  ].sort((a, b) => a - b);

  const locked =
    scopeIds.length === 0
      ? []
      : await tx
          .select()
          .from(mediaAssets)
          .where(
            and(
              inArray(mediaAssets.id, scopeIds),
              eq(mediaAssets.clientId, gallery.clientId),
              isNull(mediaAssets.deletedAt),
            ),
          )
          .orderBy(asc(mediaAssets.id))
          .for('update');
  const referenced = await mediaStillReferenced(
    tx,
    locked.map((row) => row.id),
    gallery.id,
  );
  const deletable = locked.filter((row) => !referenced.has(row.id));
  if (deletable.length > 0) {
    await tx
      .update(mediaAssets)
      .set({ deletedAt: now })
      .where(
        inArray(
          mediaAssets.id,
          deletable.map((row) => row.id),
        ),
      );
  }
  const scopeSet = new Set(scopeIds);
  const touched = items.filter(
    (item) =>
      scopeSet.has(item.mediaAssetId) ||
      (item.finalMediaAssetId !== null && scopeSet.has(item.finalMediaAssetId)),
  );
  const derived = touched.flatMap((item) =>
    [item.proofPath, item.gridPath].filter((path): path is string => path !== null),
  );
  if (touched.length > 0) {
    await tx
      .update(galleryItems)
      .set({
        proofPath: null,
        gridPath: null,
        proofWatermarkHash: null,
        proofStatus: GalleryProofStatus.Pending,
        updatedAt: now,
      })
      .where(
        inArray(
          galleryItems.id,
          touched.map((item) => item.id),
        ),
      );
  }
  const zips = await expireActiveDownloads(tx, gallery.id, now);
  await tx
    .update(galleries)
    .set({
      ...(scope !== 'delivered' && gallery.rawPurgedAt === null ? { rawPurgedAt: now } : {}),
      ...(scope !== 'raw' && gallery.deliveredPurgedAt === null ? { deliveredPurgedAt: now } : {}),
      purgeNoticeStage: 0,
      updatedAt: now,
    })
    .where(eq(galleries.id, gallery.id));
  const keptInPosts = [...referenced.values()].filter((where) => where === 'post').length;
  const keptInGalleries = referenced.size - keptInPosts;
  await recordGalleryEvent(tx, {
    gallery,
    kind: GalleryEventKind.MediaPurged,
    userId: options.userId,
    details: {
      escopo: scope,
      origem: options.origin,
      apagadas: deletable.length,
      em_posts: keptInPosts,
      em_galerias: keptInGalleries,
    },
  });
  return {
    scope,
    deleted: deletable.length,
    keptInPosts,
    keptInGalleries,
    files: { assets: deletable, derived, zips },
  };
}

/** Depois do commit: apaga os arquivos (falha só vai para o log; a rotina tenta de novo). */
export async function removePurgedFiles(
  files: PurgeOutcome['files'],
  log = rootLogger,
): Promise<number> {
  let removed = 0;
  for (const asset of files.assets) {
    try {
      await deleteAssetFiles(asset);
      removed += 1;
    } catch (error) {
      log.warn({ err: error, media_ulid: asset.ulid }, 'Foto apagada da galeria ficou no disco');
    }
  }
  const storage = getStorage();
  for (const path of files.derived) {
    try {
      await storage.delete(path);
    } catch (error) {
      log.warn({ err: error }, 'Prova da galeria apagada ficou no disco');
    }
  }
  await removeDownloadFiles(files.zips, log);
  return removed;
}

function titleMatches(typed: string, title: string): boolean {
  return typed.toLocaleLowerCase('pt-BR') === title.trim().toLocaleLowerCase('pt-BR');
}

/** "Apagar fotos agora" (galeria encerrada, título digitado, o que apagar). */
export async function purgeGalleryMedia(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ message: string; outcome: PurgeOutcome }> {
  const data = parseInput(purgeGalleryMediaSchema, input);
  const actor = requireContextUser(ctx);
  const found = await galleryForPurge(ctx, data.galleryUlid);
  const outcome = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.id);
    await assertClientActive(tx, gallery.clientId);
    if (gallery.status !== GalleryStatus.Closed) {
      throw new ConflictError(GALLERY_MESSAGES.purgeNeedsClosed);
    }
    if (!titleMatches(data.confirmTitle, gallery.title)) {
      throw ValidationError.field('confirmTitle', GALLERY_MESSAGES.deleteConfirmTitle);
    }
    const done = alreadyPurgedAt(gallery, data.scope);
    if (done !== null) {
      throw new ConflictError(GALLERY_MESSAGES.purgeAlreadyDone(shortDayLabel(done)));
    }
    const result = await purgeGalleryMediaInTx(tx, gallery, data.scope, {
      userId: actor.id,
      origin: 'agencia',
      now,
    });
    await recordGalleryActivity(tx, {
      ctx,
      gallery,
      description: 'media_purged',
      properties: { scope: data.scope, deleted: result.deleted },
    });
    return result;
  });
  await removePurgedFiles(outcome.files);
  return {
    outcome,
    message: GALLERY_MESSAGES.purgeDone(
      outcome.deleted,
      outcome.keptInPosts,
      outcome.keptInGalleries,
    ),
  };
}

// ---------------------------------------------------------------------------
// Guarda de restauração (X1): quais galerias tiveram fotos apagadas depois de um ponto

export interface PurgedGalleryMark {
  galleryUlid: string;
  rawPurgedAt: string | null;
  deliveredPurgedAt: string | null;
}

/**
 * As galerias com fotos apagadas a partir de `since` (para a lista do `posts:before-restore`): um
 * backup anterior traria de volta a linha da mídia sem o arquivo no disco.
 */
export async function collectPurgedGalleries(
  db: DbOrTx,
  since: Date,
): Promise<PurgedGalleryMark[]> {
  const rows = await db
    .select({
      ulid: galleries.ulid,
      rawPurgedAt: galleries.rawPurgedAt,
      deliveredPurgedAt: galleries.deliveredPurgedAt,
    })
    .from(galleries)
    .where(
      or(
        sql`${galleries.rawPurgedAt} >= ${since}`,
        sql`${galleries.deliveredPurgedAt} >= ${since}`,
      ),
    )
    .orderBy(asc(galleries.id));
  return rows.map((row) => ({
    galleryUlid: row.ulid,
    rawPurgedAt: row.rawPurgedAt?.toISOString() ?? null,
    deliveredPurgedAt: row.deliveredPurgedAt?.toISOString() ?? null,
  }));
}

/**
 * Depois de restaurar: as galerias da lista voltam a ter `*_purged_at` (a data da lista, se o
 * banco restaurado não tinha) — o "Reativar" continua recusado e a tela mostra "Arquivo apagado".
 * Devolve quantas galerias mudaram.
 */
export async function reapplyPurgedGalleries(
  tx: Transaction,
  marks: readonly PurgedGalleryMark[],
): Promise<number> {
  let changed = 0;
  for (const mark of marks) {
    const result = await tx
      .update(galleries)
      .set({
        rawPurgedAt: sql`coalesce(${galleries.rawPurgedAt}, ${mark.rawPurgedAt}::timestamptz)`,
        deliveredPurgedAt: sql`coalesce(${galleries.deliveredPurgedAt}, ${mark.deliveredPurgedAt}::timestamptz)`,
      })
      .where(
        and(
          eq(galleries.ulid, mark.galleryUlid),
          or(
            and(isNull(galleries.rawPurgedAt), sql`${mark.rawPurgedAt}::timestamptz is not null`),
            and(
              isNull(galleries.deliveredPurgedAt),
              sql`${mark.deliveredPurgedAt}::timestamptz is not null`,
            ),
          ),
        ),
      )
      .returning({ id: galleries.id });
    changed += result.length;
  }
  return changed;
}

/** Tamanho aproximado (bytes) das fotos guardadas de galerias encerradas, para a Saúde. */
export async function closedGalleriesBytes(db: DbOrTx): Promise<number | null> {
  const result = await db.execute<{ total: string | null }>(sql`
    select sum(ma.size_bytes)::text as total
    from media_assets ma
    where ma.deleted_at is null
      and exists (
        select 1 from gallery_items gi
        join galleries g on g.id = gi.gallery_id
        where g.status = 'closed'
          and (gi.media_asset_id = ma.id or gi.final_media_asset_id = ma.id)
      )
  `);
  const total = result.rows[0]?.total;
  return total === null || total === undefined ? null : Number(total);
}
