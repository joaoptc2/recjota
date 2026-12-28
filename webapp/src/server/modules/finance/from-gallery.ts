import 'server-only';
import { and, asc, eq, sql } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { financeEntryPolicy, gallerySubmissionPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  financeCategories,
  financeEntries,
  galleries,
  galleryEvents,
  gallerySubmissions,
  NotificationType,
} from '@/server/db/schema';
import { nextDocumentNumber } from '@/server/lib/document-sequences';
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ServiceUnavailableError,
} from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { receivesAgencyPush } from '@/server/modules/approvals/records';
import { recordGalleryActivity, recordGalleryEvent } from '@/server/modules/galleries/activity';
import { assertClientActive, lockGallery } from '@/server/modules/galleries/records';
import { readExtrasDueDays } from '@/server/modules/galleries/retention-settings';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { publishingManagersAndAuthor } from '@/server/modules/notifications/recipients';
import { insertNotification } from '@/server/modules/notifications/records';
import {
  AppModule,
  DocumentSequenceScope,
  FinanceDirection,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventType,
  GalleryEventKind,
} from '@/shared/enums';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import { GALLERY_EXTRAS_CATEGORY_SYSTEM_KEY } from '@/shared/rules/finance';
import { extrasDue, GALLERY_MESSAGES, galleryExtrasEntryPlan } from '@/shared/rules/galleries';
import { galleryExtrasPaidPush } from '@/shared/rules/push';
import { billLegacyExtrasSchema } from '@/shared/schemas/galleries';
import { ensureFinanceDefaults } from './defaults';
import { cancelEntryInTx } from './entries';
import { entrySnapshot, type FinanceActor, financeActor, recordFinanceEvent } from './events';
import type { FinanceEntryRow } from './records';

/**
 * Fotos extras cobradas pelo financeiro (ESPEC-FASE-5, G.4; decisão 6 do dono: "A foto extra é
 * cobrada pelo financeiro"). Espelho de `from-quote.ts`: a escolha enviada com extras vira, na
 * **mesma transação**, um título a receber com `gallery_id` e `gallery_submission_id`.
 *
 * - `billGalleryExtras(tx, …)`: sem policy própria (é efeito de um caso de uso que já autorizou o
 *   envio); trava os títulos de extras da galeria (`FOR UPDATE`, depois da galeria e da submissão —
 *   ordem A.8: galleries → gallery_submissions → finance_entries → document_sequences); o crédito é
 *   tudo o que já foi pago nas extras da galeria; a rede de segurança cancela o saldo em aberto pelo
 *   núcleo de `cancelEntry` ("Substituído pela escolha da rodada N"); coberto → `extras_paid_at` e a
 *   nota "Cobertas pelo que já foi pago (R$ 80,00)."; senão o título nasce com a categoria "Fotos
 *   extras", o número da sequência `receivable`, competência do mês da escolha e vencimento N dias
 *   depois (Configurações › Galerias). O índice único da submissão segura a idempotência.
 * - `cancelOpenGalleryExtras`: reabrir a seleção cancela o saldo (o pago fica como crédito).
 * - `billLegacyGalleryExtras`: "Lançar cobrança no financeiro" de escolha antiga sem título.
 * - `notifyGalleryExtrasPaid`: depois do commit do recebimento que quitou o título; melhor esforço.
 */

export type GalleryRowForBilling = typeof galleries.$inferSelect;
export type GallerySubmissionRow = typeof gallerySubmissions.$inferSelect;

export type GalleryExtrasBilling =
  | { kind: 'none' }
  | { kind: 'covered'; creditedCents: number; surplusCents: number; canceledCodes: string[] }
  | {
      kind: 'billed';
      entry: FinanceEntryRow;
      code: string;
      amountCents: number;
      dueOn: string;
      creditedCents: number;
      canceledCodes: string[];
    };

export interface BillGalleryExtrasInput {
  /** A galeria já travada pelo caso de uso. */
  gallery: GalleryRowForBilling;
  /** A submissão recém-gravada (ou a vigente, no "Lançar cobrança"). */
  submission: GallerySubmissionRow;
  actor: FinanceActor;
  /** Quem da agência agiu (`created_by`); `null` no envio do cliente. */
  userId: number | null;
}

/** A categoria-modelo "Fotos extras", criando os modelos na primeira vez. */
async function extrasCategory(tx: Transaction): Promise<{ id: number; ulid: string }> {
  const find = async () =>
    (
      await tx
        .select({ id: financeCategories.id, ulid: financeCategories.ulid })
        .from(financeCategories)
        .where(eq(financeCategories.systemKey, GALLERY_EXTRAS_CATEGORY_SYSTEM_KEY))
        .limit(1)
    )[0];
  const found = await find();
  if (found !== undefined) {
    return found;
  }
  await ensureFinanceDefaults(tx);
  const created = await find();
  if (created !== undefined) {
    return created;
  }
  // A agência já tinha uma categoria de receita chamada "Fotos extras": o modelo não é recriado
  // (`ON CONFLICT DO NOTHING` no índice do nome) e a cobrança usa a dela.
  const [byName] = await tx
    .select({ id: financeCategories.id, ulid: financeCategories.ulid })
    .from(financeCategories)
    .where(
      and(
        eq(financeCategories.kind, 'income'),
        sql`lower(${financeCategories.name}) = 'fotos extras'`,
      ),
    )
    .limit(1);
  if (byName === undefined) {
    throw new Error('A categoria "Fotos extras" não existe no financeiro.');
  }
  return byName;
}

/** Os títulos de extras da galeria, travados (o mais antigo primeiro). */
async function lockGalleryExtrasEntries(
  tx: Transaction,
  gallery: Pick<GalleryRowForBilling, 'id' | 'clientId'>,
): Promise<FinanceEntryRow[]> {
  return tx
    .select()
    .from(financeEntries)
    .where(
      and(eq(financeEntries.galleryId, gallery.id), eq(financeEntries.clientId, gallery.clientId)),
    )
    .orderBy(asc(financeEntries.id))
    .for('update');
}

function creditOf(entries: readonly FinanceEntryRow[]): number {
  return entries.reduce((sum, entry) => sum + Number(entry.paidCents), 0);
}

/**
 * Cancela o saldo dos títulos de extras **em aberto** da galeria (o recebido fica como crédito).
 * Devolve os códigos cancelados e o crédito total da galeria.
 */
export async function cancelOpenGalleryExtras(
  tx: Transaction,
  input: {
    gallery: Pick<GalleryRowForBilling, 'id' | 'clientId'>;
    reason: string;
    actor: FinanceActor;
    userId: number | null;
  },
): Promise<{ canceledCodes: string[]; creditedCents: number }> {
  const entries = await lockGalleryExtrasEntries(tx, input.gallery);
  const canceledCodes: string[] = [];
  for (const entry of entries) {
    if (entry.status !== FinanceEntryStatus.Open) {
      continue;
    }
    await cancelEntryInTx(tx, {
      before: entry,
      reason: input.reason,
      actor: input.actor,
      userId: input.userId,
    });
    if (entry.code !== null) {
      canceledCodes.push(entry.code);
    }
  }
  return { canceledCodes, creditedCents: creditOf(entries) };
}

/** A escolha com extras vira título a receber (ou fica coberta pelo que já foi pago). */
export async function billGalleryExtras(
  tx: Transaction,
  input: BillGalleryExtrasInput,
): Promise<GalleryExtrasBilling> {
  const { gallery, submission } = input;
  if (submission.extraCount === 0) {
    return { kind: 'none' };
  }
  const [already] = await tx
    .select()
    .from(financeEntries)
    .where(eq(financeEntries.gallerySubmissionId, submission.id))
    .limit(1);
  if (already !== undefined) {
    return {
      kind: 'billed',
      entry: already,
      code: already.code ?? '',
      amountCents: Number(already.amountCents),
      dueOn: already.dueOn,
      creditedCents: 0,
      canceledCodes: [],
    };
  }
  const { canceledCodes, creditedCents } = await cancelOpenGalleryExtras(tx, {
    gallery,
    reason: GALLERY_MESSAGES.extrasCancelReasonReplaced(submission.round),
    actor: input.actor,
    userId: input.userId,
  });
  const { dueCents, surplusCents } = extrasDue({
    totalCents: submission.extraTotalCents,
    creditedCents,
  });
  const clientUlid = await clientUlidOf(tx, gallery.clientId);

  if (dueCents <= 0) {
    await tx
      .update(gallerySubmissions)
      .set({
        extrasPaidAt: sql`now()`,
        extrasPaidBy: input.userId,
        extrasPaidNote: GALLERY_MESSAGES.extrasCovered(creditedCents),
        updatedAt: sql`now()`,
      })
      .where(eq(gallerySubmissions.id, submission.id));
    await recordGalleryEvent(tx, {
      gallery,
      kind: GalleryEventKind.ExtrasBilled,
      userId: input.userId,
      details: {
        round: submission.round,
        coberta: true,
        credited_cents: creditedCents,
        total_cents: submission.extraTotalCents,
      },
    });
    return { kind: 'covered', creditedCents, surplusCents, canceledCodes };
  }

  const plan = galleryExtrasEntryPlan({
    submittedAt: submission.submittedAt,
    dueDays: await readExtrasDueDays(tx),
    galleryTitle: gallery.title,
    amountCents: dueCents,
  });
  const category = await extrasCategory(tx);
  const number = await nextDocumentNumber(tx, DocumentSequenceScope.Receivable);
  const code = formatDocumentNumber(DocumentSequenceScope.Receivable, number.year, number.seq);
  const [entry] = await tx
    .insert(financeEntries)
    .values({
      direction: 'receivable',
      status: FinanceEntryStatus.Open,
      code,
      codeYear: number.year,
      codeSeq: number.seq,
      clientId: gallery.clientId,
      categoryId: category.id,
      competence: plan.competence,
      dueOn: plan.dueOn,
      description: plan.description,
      amountCents: plan.amountCents,
      galleryId: gallery.id,
      gallerySubmissionId: submission.id,
      clientVisible: true,
      createdBy: input.userId,
      updatedBy: input.userId,
    })
    .returning();
  if (entry === undefined) {
    throw new Error('Não foi possível gravar o título das fotos extras.');
  }
  await recordFinanceEvent(tx, {
    entity: FinanceEventEntity.Entry,
    entityUlid: entry.ulid,
    clientUlid,
    event: FinanceEventType.MaterializedFromGallery,
    actor: input.actor,
    after: {
      ...entrySnapshot(entry, { categoryUlid: category.ulid, accountUlid: null }),
      galleryUlid: gallery.ulid,
      gallerySubmissionUlid: submission.ulid,
      round: submission.round,
      creditedCents,
    },
  });
  await recordGalleryEvent(tx, {
    gallery,
    kind: GalleryEventKind.ExtrasBilled,
    userId: input.userId,
    details: {
      round: submission.round,
      coberta: false,
      entry_ulid: entry.ulid,
      code,
      amount_cents: plan.amountCents,
      credited_cents: creditedCents,
    },
  });
  return {
    kind: 'billed',
    entry,
    code,
    amountCents: plan.amountCents,
    dueOn: plan.dueOn,
    creditedCents,
    canceledCodes,
  };
}

async function clientUlidOf(tx: Transaction, clientId: number): Promise<string | null> {
  const result = await tx.execute<{ ulid: string }>(
    sql`select ulid from clients where id = ${clientId} limit 1`,
  );
  return result.rows[0]?.ulid ?? null;
}

/**
 * `billGalleryExtras` no envio da escolha: erro de domínio passa; qualquer outra falha (banco,
 * sequência, categoria) desfaz o envio inteiro com 503 — as marcações continuam salvas em
 * `gallery_selection_items`, fora da transação do envio. Só o ULID da galeria vai para o log.
 */
export async function billGalleryExtrasOrUnavailable(
  tx: Transaction,
  input: BillGalleryExtrasInput,
  audience: 'client' | 'agency',
): Promise<GalleryExtrasBilling> {
  try {
    return await billGalleryExtras(tx, input);
  } catch (error) {
    if (error instanceof DomainError) {
      throw error;
    }
    logger.error(
      { err: error, gallery_ulid: input.gallery.ulid, round: input.submission.round },
      'A cobrança das fotos extras não foi lançada; o envio da escolha foi desfeito',
    );
    throw new ServiceUnavailableError(
      audience === 'client'
        ? GALLERY_MESSAGES.extrasBillingUnavailable
        : GALLERY_MESSAGES.extrasBillingUnavailableAgency,
    );
  }
}

// ---------------------------------------------------------------------------
// "Lançar cobrança no financeiro" (escolha antiga com extras, G5-D24)

function dueLabel(dueOn: string): string {
  return `${dueOn.slice(8, 10)}/${dueOn.slice(5, 7)}`;
}

export async function billLegacyGalleryExtras(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; entryUlid: string | null }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(billLegacyExtrasSchema, input);
  if (!isUlid(data.submissionUlid)) {
    throw new NotFoundError(GALLERY_MESSAGES.submissionNotFound);
  }
  const [row] = await getDb()
    .select({ submission: gallerySubmissions, gallery: galleries })
    .from(gallerySubmissions)
    .innerJoin(galleries, eq(galleries.id, gallerySubmissions.galleryId))
    .where(eq(gallerySubmissions.ulid, data.submissionUlid))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(GALLERY_MESSAGES.submissionNotFound);
  }
  assertCan(ctx, gallerySubmissionPolicy, 'billExtras', { gallery: row.gallery });
  assertCan(ctx, financeEntryPolicy, 'create', {
    direction: FinanceDirection.Receivable,
    clientId: row.gallery.clientId,
  });
  await assertClientActive(getDb(), row.gallery.clientId);

  const outcome = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, row.gallery.id);
    const [submission] = await tx
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.id, row.submission.id))
      .for('update')
      .limit(1);
    if (submission === undefined) {
      throw new NotFoundError(GALLERY_MESSAGES.submissionNotFound);
    }
    const [latest] = await tx
      .select({ id: gallerySubmissions.id })
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, gallery.id))
      .orderBy(sql`${gallerySubmissions.round} desc`)
      .limit(1);
    if (latest?.id !== submission.id || submission.reopenedAt !== null) {
      throw new ConflictError(GALLERY_MESSAGES.extrasNotCurrent);
    }
    if (submission.extraCount === 0) {
      throw new ConflictError(GALLERY_MESSAGES.noExtras);
    }
    const [existing] = await tx
      .select({ code: financeEntries.code })
      .from(financeEntries)
      .where(eq(financeEntries.gallerySubmissionId, submission.id))
      .limit(1);
    if (existing !== undefined) {
      throw new ConflictError(GALLERY_MESSAGES.extrasAlreadyBilled(existing.code ?? '—'));
    }
    if (submission.extrasPaidAt !== null) {
      throw new ConflictError(GALLERY_MESSAGES.extrasAlreadyCovered);
    }
    let billing: GalleryExtrasBilling;
    try {
      billing = await billGalleryExtras(tx, {
        gallery,
        submission,
        actor: financeActor(ctx),
        userId: actor.id,
      });
    } catch (error) {
      if (error instanceof DomainError) {
        throw error;
      }
      logger.error(
        { err: error, gallery_ulid: gallery.ulid },
        'Não foi possível lançar a cobrança das fotos extras',
      );
      throw new ServiceUnavailableError(GALLERY_MESSAGES.extrasLegacyBillingUnavailable);
    }
    await recordGalleryActivity(tx, {
      ctx,
      gallery,
      description: 'extras_billed',
      properties: { round: submission.round },
    });
    await assertClientActive(tx, gallery.clientId);
    return billing;
  });

  if (outcome.kind === 'billed') {
    return {
      entryUlid: outcome.entry.ulid,
      message: GALLERY_MESSAGES.extrasBilled(
        outcome.code,
        outcome.amountCents,
        dueLabel(outcome.dueOn),
      ),
    };
  }
  if (outcome.kind === 'covered') {
    return { entryUlid: null, message: GALLERY_MESSAGES.extrasCovered(outcome.creditedCents) };
  }
  return { entryUlid: null, message: GALLERY_MESSAGES.noExtras };
}

// ---------------------------------------------------------------------------
// Recebimento que quita o título de extras (depois do commit do `registerPayment`)

/**
 * Aviso "Extras pagas" à equipe da galeria (notificação in-app, push e evento `extras_paid` com
 * `entry_ulid`). Melhor esforço e idempotente: transação curta que **não** trava a galeria (o
 * recebimento nunca trava galeria, A.8); um `pg_advisory_xact_lock` por título serializa dois
 * recebimentos que fecham o mesmo título; se o evento desse título já existe, não avisa de novo.
 * Falha só vai para o log com o ULID do título: o recebimento já está gravado.
 */
export async function notifyGalleryExtrasPaid(entryId: number): Promise<void> {
  try {
    const outbox = new MailOutbox();
    const sent = await withTransaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('gallery-extras-paid'), ${entryId})`,
      );
      const [row] = await tx
        .select({
          entryUlid: financeEntries.ulid,
          status: financeEntries.status,
          entryClientId: financeEntries.clientId,
          galleryId: galleries.id,
          galleryUlid: galleries.ulid,
          galleryTitle: galleries.title,
          galleryClientId: galleries.clientId,
          createdBy: galleries.createdBy,
          clientUlid: sql<string>`(select ulid from clients where id = ${galleries.clientId})`,
          clientName: sql<string>`(select name from clients where id = ${galleries.clientId})`,
          clientDeletedAt: sql<Date | null>`(select deleted_at from clients where id = ${galleries.clientId})`,
          round: gallerySubmissions.round,
        })
        .from(financeEntries)
        .innerJoin(galleries, eq(galleries.id, financeEntries.galleryId))
        .leftJoin(gallerySubmissions, eq(gallerySubmissions.id, financeEntries.gallerySubmissionId))
        .where(eq(financeEntries.id, entryId))
        .limit(1);
      if (
        row === undefined ||
        row.status !== FinanceEntryStatus.Paid ||
        row.entryClientId !== row.galleryClientId ||
        row.clientDeletedAt !== null
      ) {
        return false;
      }
      const [seen] = await tx
        .select({ id: galleryEvents.id })
        .from(galleryEvents)
        .where(
          and(
            eq(galleryEvents.galleryId, row.galleryId),
            eq(galleryEvents.kind, GalleryEventKind.ExtrasPaid),
            sql`${galleryEvents.details}->>'entry_ulid' = ${row.entryUlid}`,
          ),
        )
        .limit(1);
      if (seen !== undefined) {
        return false;
      }
      const gallery = { id: row.galleryId, clientId: row.galleryClientId };
      await recordGalleryEvent(tx, {
        gallery,
        kind: GalleryEventKind.ExtrasPaid,
        details: { entry_ulid: row.entryUlid, round: row.round ?? null, via: 'financeiro' },
      });
      const team = await publishingManagersAndAuthor(
        tx,
        row.galleryClientId,
        row.createdBy,
        AppModule.Galerias,
      );
      for (const person of team) {
        await insertNotification(tx, NotificationType.GalleryExtrasPaid, person.id, {
          client_ulid: row.clientUlid,
          gallery_ulid: row.galleryUlid,
          gallery_title: row.galleryTitle,
          entry_ulid: row.entryUlid,
        });
        if (await receivesAgencyPush(person.id, tx)) {
          outbox.push(
            person.id,
            galleryExtrasPaidPush({
              clientName: row.clientName,
              galleryTitle: row.galleryTitle,
              galleryUlid: row.galleryUlid,
              entryUlid: row.entryUlid,
            }),
            { clientUlid: row.clientUlid },
          );
        }
      }
      return true;
    });
    if (sent) {
      await outbox.flush();
    }
  } catch (error) {
    const [entry] = await getDb()
      .select({ ulid: financeEntries.ulid })
      .from(financeEntries)
      .where(eq(financeEntries.id, entryId))
      .limit(1)
      .catch(() => []);
    logger.warn(
      { err: error, entry_ulid: entry?.ulid ?? null },
      'Recebimento gravado, mas o aviso de extras pagas da galeria falhou',
    );
  }
}
