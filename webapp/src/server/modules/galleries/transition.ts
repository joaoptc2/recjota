import 'server-only';
import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { galleries } from '@/server/db/schema';
import { InvalidStateTransition } from '@/server/lib/errors';
import { GalleryStatus } from '@/shared/enums';
import type { GalleryRow } from './records';

/**
 * Única porta de mudança de situação da galeria (ESPEC-FASES-2-4, F.3.1), no molde de
 * `transitionPost`: confere a matriz (`GalleryStatus.assertCanTransitionTo`; ilegal →
 * `InvalidStateTransition`, 409) e grava com `WHERE status = <a de antes>` — se outra transação
 * mudou a situação no meio, também 409. Reativar (`closed` → …) só volta para
 * `status_before_close`.
 */
export async function transitionGallery(
  db: DbOrTx,
  gallery: Pick<GalleryRow, 'id' | 'status' | 'statusBeforeClose'>,
  to: GalleryStatus,
  changes: Partial<Omit<typeof galleries.$inferInsert, 'id' | 'status'>> = {},
): Promise<GalleryRow> {
  GalleryStatus.assertCanTransitionTo(gallery.status, to);
  if (gallery.status === GalleryStatus.Closed) {
    const back = gallery.statusBeforeClose ?? GalleryStatus.Open;
    if (to !== back) {
      throw new InvalidStateTransition(
        gallery.status,
        to,
        `A galeria volta para "${GalleryStatus.label(back)}" ao ser reativada. Atualize a página e tente de novo.`,
      );
    }
  }
  const [updated] = await db
    .update(galleries)
    .set({ ...changes, status: to, updatedAt: new Date() })
    .where(and(eq(galleries.id, gallery.id), eq(galleries.status, gallery.status)))
    .returning();
  if (updated === undefined) {
    throw new InvalidStateTransition(
      gallery.status,
      to,
      'A situação desta galeria mudou enquanto você trabalhava nela. Atualize a página para ver a situação atual e tente de novo.',
    );
  }
  return updated;
}
