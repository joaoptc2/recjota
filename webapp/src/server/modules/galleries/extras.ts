import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { financeEntryPolicy, gallerySubmissionPolicy } from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { financeEntries, galleries, gallerySubmissions } from '@/server/db/schema';
import { FinanceDirection, type FinanceEntryStatus, type GalleryStatus } from '@/shared/enums';
import { FINANCE_ROUTES } from '@/shared/finance-view';
import { formatIn } from '@/shared/rules/datetime';
import {
  extrasDue,
  GALLERY_MESSAGES,
  GALLERY_PURGE_TIMEZONE,
  type GalleryExtrasState,
  galleryExtrasState,
} from '@/shared/rules/galleries';

/**
 * Leitura, pela galeria, da cobrança das fotos extras no financeiro (ESPEC-FASE-5, G.4). Toda
 * leitura do título confere `entry.client_id = gallery.client_id` (um título de outro cliente nunca
 * aparece aqui, mesmo com o `gallery_id` trocado à mão). O link para o título é decidido pela tela
 * com `financeEntryPolicy.view`; quem não pode vê só a situação ("Em aberto", "Paga").
 */

export interface GalleryExtrasEntryView {
  id: number;
  ulid: string;
  code: string | null;
  status: FinanceEntryStatus;
  amountCents: number;
  paidCents: number;
  dueOn: string;
  paidOn: string | null;
  clientId: number;
}

export interface SubmissionExtras {
  submissionId: number;
  submissionUlid: string;
  round: number;
  current: boolean;
  extraCount: number;
  extraUnitPriceCents: number | null;
  extraTotalCents: number;
  extrasPaidAt: Date | null;
  extrasPaidNote: string | null;
  state: GalleryExtrasState;
  entry: GalleryExtrasEntryView | null;
  /** Tudo o que o cliente já pagou nas extras desta galeria (todas as rodadas). */
  creditedCents: number;
  /** Pago a mais do que as extras da escolha vigente (devolução ou abatimento). */
  surplusCents: number;
}

/** As extras da escolha mais recente da galeria (sem escolha: `null`). */
export async function latestSubmissionExtras(
  db: DbOrTx,
  gallery: { id: number; clientId: number },
): Promise<SubmissionExtras | null> {
  const [last] = await db
    .select()
    .from(gallerySubmissions)
    .where(
      and(
        eq(gallerySubmissions.galleryId, gallery.id),
        eq(gallerySubmissions.clientId, gallery.clientId),
      ),
    )
    .orderBy(desc(gallerySubmissions.round))
    .limit(1);
  if (last === undefined) {
    return null;
  }
  const entries = await db
    .select({
      id: financeEntries.id,
      ulid: financeEntries.ulid,
      code: financeEntries.code,
      status: financeEntries.status,
      amountCents: financeEntries.amountCents,
      paidCents: financeEntries.paidCents,
      dueOn: financeEntries.dueOn,
      paidOn: financeEntries.paidOn,
      clientId: financeEntries.clientId,
      submissionId: financeEntries.gallerySubmissionId,
    })
    .from(financeEntries)
    .where(
      and(eq(financeEntries.galleryId, gallery.id), eq(financeEntries.clientId, gallery.clientId)),
    );
  const credited = entries.reduce((sum, entry) => sum + Number(entry.paidCents), 0);
  const own = entries.find((entry) => entry.submissionId === last.id);
  const entry: GalleryExtrasEntryView | null =
    own === undefined || own.clientId === null
      ? null
      : {
          id: own.id,
          ulid: own.ulid,
          code: own.code,
          status: own.status,
          amountCents: Number(own.amountCents),
          paidCents: Number(own.paidCents),
          dueOn: own.dueOn,
          paidOn: own.paidOn,
          clientId: own.clientId,
        };
  const state = galleryExtrasState({
    extraCount: last.extraCount,
    extrasPaidAt: last.extrasPaidAt,
    entry: entry === null ? null : { status: entry.status, paidCents: entry.paidCents },
  });
  return {
    submissionId: last.id,
    submissionUlid: last.ulid,
    round: last.round,
    current: last.reopenedAt === null,
    extraCount: last.extraCount,
    extraUnitPriceCents: last.extraUnitPriceCents,
    extraTotalCents: last.extraTotalCents,
    extrasPaidAt: last.extrasPaidAt,
    extrasPaidNote: last.extrasPaidNote,
    state,
    entry,
    creditedCents: credited,
    surplusCents:
      last.extraCount === 0
        ? 0
        : extrasDue({ totalCents: last.extraTotalCents, creditedCents: credited }).surplusCents,
  };
}

// ---------------------------------------------------------------------------
// Aba "Escolha": as linhas da cobrança das extras (ESPEC-FASE-5, G.5)

export interface SelectionExtrasView {
  submissionUlid: string;
  lines: string[];
  /** Link "Ver no financeiro" (só com `financeEntryPolicy.view`). */
  entryHref: string | null;
  /** "Lançar cobrança no financeiro" (escolha vigente sem título, `billExtras` + `create`). */
  canBillLegacy: boolean;
}

function dayMonth(isoDay: string): string {
  return `${isoDay.slice(8, 10)}/${isoDay.slice(5, 7)}`;
}

export async function selectionExtrasView(
  ctx: RequestContext,
  gallery: { id: number; clientId: number; status: GalleryStatus; containsPatients: boolean },
  db: DbOrTx = getDb(),
): Promise<SelectionExtrasView | null> {
  const extras = await latestSubmissionExtras(db, gallery);
  if (extras === null || extras.extraCount === 0) {
    return null;
  }
  const lines = [
    GALLERY_MESSAGES.extrasLine(
      extras.extraCount,
      extras.extraUnitPriceCents,
      extras.extraTotalCents,
    ),
  ];
  const entry = extras.entry;
  switch (extras.state) {
    case 'open':
      lines.push(
        GALLERY_MESSAGES.extrasEntryOpen(entry?.code ?? '—', dayMonth(entry?.dueOn ?? '')),
      );
      break;
    case 'partial':
      lines.push(
        GALLERY_MESSAGES.extrasEntryPartial(entry?.paidCents ?? 0, entry?.amountCents ?? 0),
      );
      break;
    case 'paid':
      lines.push(GALLERY_MESSAGES.extrasEntryPaid(dayMonth(entry?.paidOn ?? '')));
      break;
    case 'canceled':
      lines.push(GALLERY_MESSAGES.extrasEntryCanceled);
      break;
    case 'covered':
      lines.push(
        extras.extrasPaidNote?.startsWith('Cobertas')
          ? extras.extrasPaidNote
          : GALLERY_MESSAGES.extrasMarkedPaidLegacy(
              extras.extrasPaidAt === null
                ? '—'
                : formatIn(extras.extrasPaidAt, 'dd/MM', GALLERY_PURGE_TIMEZONE),
            ),
      );
      break;
    case 'not_billed':
      lines.push(GALLERY_MESSAGES.extrasNotBilled);
      break;
    default:
      break;
  }
  if (extras.surplusCents > 0) {
    lines.push(GALLERY_MESSAGES.extrasCredit(extras.surplusCents));
  }
  const canSeeEntry =
    entry !== null &&
    entry.clientId === gallery.clientId &&
    can(ctx, financeEntryPolicy, 'view', {
      direction: FinanceDirection.Receivable,
      clientId: entry.clientId,
      status: entry.status,
      clientVisible: true,
    });
  return {
    submissionUlid: extras.submissionUlid,
    lines,
    entryHref: canSeeEntry && entry !== null ? FINANCE_ROUTES.entry(entry.ulid) : null,
    canBillLegacy:
      extras.state === 'not_billed' &&
      extras.current &&
      can(ctx, gallerySubmissionPolicy, 'billExtras', { gallery }) &&
      can(ctx, financeEntryPolicy, 'create', {
        direction: FinanceDirection.Receivable,
        clientId: gallery.clientId,
      }),
  };
}

/** Para a página da galeria: carrega a galeria pelo ULID (a página já autorizou a leitura). */
export async function selectionExtrasViewByUlid(
  ctx: RequestContext,
  galleryUlid: string,
): Promise<SelectionExtrasView | null> {
  const [gallery] = await getDb()
    .select({
      id: galleries.id,
      clientId: galleries.clientId,
      status: galleries.status,
      containsPatients: galleries.containsPatients,
    })
    .from(galleries)
    .where(eq(galleries.ulid, galleryUlid))
    .limit(1);
  return gallery === undefined ? null : selectionExtrasView(ctx, gallery);
}
