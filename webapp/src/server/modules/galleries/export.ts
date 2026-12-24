import 'server-only';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { gallerySubmissionPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import {
  galleryComments,
  galleryItems,
  galleryReviewers,
  gallerySelectionItems,
  gallerySubmissions,
  gallerySuggestions,
  users,
} from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { contentDisposition } from '@/server/lib/file-response';
import { GallerySubmissionChannel } from '@/shared/enums';
import type { GallerySubmissionView } from '@/shared/galleries-view';
import { formatIn } from '@/shared/rules/datetime';
import { GALLERY_MESSAGES, galleryFirstName, lightroomList } from '@/shared/rules/galleries';
import { buildCsv, type CsvCell, csvText } from '@/shared/rules/metrics';
import { clientTimeZone, galleryForAction } from './actions/shared';
import { assertClientActive, findGalleryByUlid } from './records';

/**
 * Saídas da escolha para a agência (ESPEC-FASES-2-4, F.2.1-G e F.6.1):
 *
 * - CSV (`/api/galerias/[ulid]/escolha.csv`, `viewActivity`): uma linha por foto da galeria, na
 *   ordem da grade: número, arquivo, escolhida, sugerida por (primeiros nomes), liberada, pedidos
 *   de ajuste; `;` e BOM como os outros CSVs (abre direto no Excel), texto que pareceria fórmula
 *   com `'` na frente. Nenhum token, PIN, e-mail ou IP;
 * - "Copiar nomes para o Lightroom": os nomes das escolhidas sem extensão, separados por ", ";
 * - comprovante de uma rodada (`gallerySubmissionPolicy.view`), para a página imprimível.
 */

const CSV_HEADER: readonly string[] = Object.freeze([
  'Número',
  'Arquivo',
  'Escolhida',
  'Sugerida por',
  'Liberada',
  'Pedidos de ajuste',
]);

/** Nome do anexo: "Escolha - {cliente} - {título}.csv". */
function csvFilename(clientName: string, title: string): string {
  const name = `Escolha - ${clientName} - ${title}.csv`;
  return Array.from(name, (char) =>
    char.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(char) ? ' ' : char,
  )
    .join('')
    .replace(/ {2,}/g, ' ');
}

export interface SelectionCsv {
  filename: string;
  body: string;
}

/** O CSV da escolha (agência, `viewActivity`). */
export async function getSelectionCsv(
  ctx: RequestContext,
  galleryUlid: string,
): Promise<SelectionCsv> {
  const gallery = await galleryForAction(ctx, galleryUlid, 'viewActivity');
  const client = await assertClientActive(getDb(), gallery.clientId);
  const db = getDb();
  const items = await db
    .select({
      id: galleryItems.id,
      filename: galleryItems.originalFilename,
      releasedAt: galleryItems.releasedAt,
    })
    .from(galleryItems)
    .where(and(eq(galleryItems.galleryId, gallery.id), eq(galleryItems.clientId, gallery.clientId)))
    .orderBy(asc(galleryItems.position), asc(galleryItems.id));
  const selected = new Set(
    (
      await db
        .select({ itemId: gallerySelectionItems.itemId })
        .from(gallerySelectionItems)
        .where(eq(gallerySelectionItems.galleryId, gallery.id))
    ).map((row) => row.itemId),
  );
  const suggestions = new Map<number, string[]>();
  for (const row of await db
    .select({ itemId: gallerySuggestions.itemId, name: galleryReviewers.name })
    .from(gallerySuggestions)
    .innerJoin(galleryReviewers, eq(galleryReviewers.id, gallerySuggestions.reviewerId))
    .where(eq(gallerySuggestions.galleryId, gallery.id))
    .orderBy(asc(gallerySuggestions.id))) {
    const name = galleryFirstName(row.name);
    if (name !== null) {
      suggestions.set(row.itemId, [...(suggestions.get(row.itemId) ?? []), name]);
    }
  }
  const comments = new Map<number, number>();
  for (const row of await db
    .select({ itemId: galleryComments.itemId })
    .from(galleryComments)
    .where(
      and(eq(galleryComments.galleryId, gallery.id), eq(galleryComments.round, gallery.round)),
    )) {
    comments.set(row.itemId, (comments.get(row.itemId) ?? 0) + 1);
  }
  const rows: CsvCell[][] = [[...CSV_HEADER]];
  items.forEach((item, index) => {
    rows.push([
      index + 1,
      csvText(item.filename),
      selected.has(item.id) ? 'Sim' : 'Não',
      csvText((suggestions.get(item.id) ?? []).join(', ')),
      item.releasedAt === null ? 'Não' : 'Sim',
      comments.get(item.id) ?? 0,
    ]);
  });
  return { filename: csvFilename(client.name, gallery.title), body: buildCsv(rows) };
}

/** Resposta do CSV: anexo, `nosniff`, `no-store`. */
export function selectionCsvResponse(csv: SelectionCsv): Response {
  return new Response(csv.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': contentDisposition('attachment', csv.filename),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** "Copiar nomes para o Lightroom": nomes das escolhidas, sem extensão, na ordem da grade. */
export async function getLightroomNames(
  ctx: RequestContext,
  galleryUlid: string,
): Promise<{ text: string; count: number; message: string }> {
  const gallery = await galleryForAction(ctx, galleryUlid, 'viewActivity');
  const rows = await getDb()
    .select({ filename: galleryItems.originalFilename })
    .from(gallerySelectionItems)
    .innerJoin(galleryItems, eq(galleryItems.id, gallerySelectionItems.itemId))
    .where(eq(gallerySelectionItems.galleryId, gallery.id))
    .orderBy(asc(galleryItems.position), asc(galleryItems.id));
  const text = lightroomList(rows.map((row) => row.filename));
  const count = text === '' ? 0 : text.split(', ').length;
  return { text, count, message: GALLERY_MESSAGES.lightroomCopied(count) };
}

function dateTimeLabel(date: Date, timeZone: string): string {
  return formatIn(date, "dd/MM/yyyy 'às' HH:mm", timeZone);
}

/**
 * Comprovante de uma rodada para a página imprimível (`gallerySubmissionPolicy.view`: agência ou
 * quem decide no portal). Sem IP nem navegador na tela; o código do comprovante é o SHA-256.
 */
export async function getGallerySubmission(
  ctx: RequestContext,
  galleryUlid: string,
  round: number,
): Promise<GallerySubmissionView & { galleryTitle: string; clientName: string }> {
  const gallery = await findGalleryByUlid(galleryUlid);
  const client = await assertClientActive(getDb(), gallery.clientId);
  assertCan(ctx, gallerySubmissionPolicy, 'view', { gallery });
  if (!Number.isInteger(round) || round < 1) {
    throw new NotFoundError(GALLERY_MESSAGES.submissionNotFound);
  }
  const [submission] = await getDb()
    .select()
    .from(gallerySubmissions)
    .where(and(eq(gallerySubmissions.galleryId, gallery.id), eq(gallerySubmissions.round, round)))
    .orderBy(desc(gallerySubmissions.id))
    .limit(1);
  if (submission === undefined) {
    throw new NotFoundError(GALLERY_MESSAGES.submissionNotFound);
  }
  const timeZone = clientTimeZone(client);
  const ulids = submission.items.map((entry) => entry.u);
  const positions = new Map<string, number>();
  if (ulids.length > 0) {
    const all = await getDb()
      .select({ ulid: galleryItems.ulid })
      .from(galleryItems)
      .where(eq(galleryItems.galleryId, gallery.id))
      .orderBy(asc(galleryItems.position), asc(galleryItems.id));
    all.forEach((row, index) => {
      positions.set(row.ulid, index + 1);
    });
  }
  const peopleIds = [submission.reopenedBy, submission.extrasPaidBy].filter(
    (id): id is number => id !== null,
  );
  const names = new Map<number, string>();
  if (peopleIds.length > 0) {
    for (const row of await getDb()
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, peopleIds))) {
      names.set(row.id, row.name);
    }
  }
  const reopenedLabel =
    submission.reopenedAt === null
      ? null
      : `Reaberta em ${dateTimeLabel(submission.reopenedAt, timeZone)}${
          submission.reopenedBy === null
            ? ''
            : ` por ${names.get(submission.reopenedBy) ?? 'alguém da equipe'}`
        }${submission.reopenReason === null ? '' : `: ${submission.reopenReason}`}`;
  const extrasPaidLabel =
    submission.extrasPaidAt === null
      ? null
      : GALLERY_MESSAGES.extrasPaid(
          formatIn(submission.extrasPaidAt, 'dd/MM', timeZone),
          submission.extrasPaidBy === null
            ? 'alguém da equipe'
            : (names.get(submission.extrasPaidBy) ?? 'alguém da equipe'),
        );
  return {
    ulid: submission.ulid,
    round: submission.round,
    channelLabel: GallerySubmissionChannel.label(submission.channel),
    submittedByName: submission.submittedByName,
    submittedByEmail: submission.submittedByEmail,
    submittedAtLabel: dateTimeLabel(submission.submittedAt, timeZone),
    itemCount: submission.itemCount,
    extraCount: submission.extraCount,
    extraTotalCents: submission.extraTotalCents,
    snapshotSha256: submission.snapshotSha256,
    reopenedLabel,
    extrasPaidLabel,
    items: submission.items.map((entry) => ({
      number: positions.get(entry.u) ?? entry.p,
      filename: entry.f,
      itemUlid: entry.u,
    })),
    galleryTitle: gallery.title,
    clientName: client.name,
  };
}
