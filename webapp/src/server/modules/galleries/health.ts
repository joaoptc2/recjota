import 'server-only';
import { and, count, eq, isNull, lt, sql, sum } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients, galleries, galleryDownloads, galleryItems } from '@/server/db/schema';
import { GalleryDownloadStatus } from '@/shared/enums/gallery-download-status';
import { GalleryItemKind } from '@/shared/enums/gallery-item-kind';
import { GalleryProofStatus } from '@/shared/enums/gallery-proof-status';
import { GalleryStatus } from '@/shared/enums/gallery-status';
import { GALLERY_LIMITS } from '@/shared/rules/galleries';

/**
 * Números da linha "Galerias" da Saúde do sistema (Fase 2, ESPEC A.17): as prévias que esperam
 * há mais de 15 min (as mesmas que a rotina `gallery-routines` devolve à fila: foto `pending`,
 * galeria não encerrada, cliente ativo) e os .zip prontos guardados no disco (quantos e quanto
 * ocupam). Pelo escopo de quem abriu (a tela é da agência com `settings.manage`, que vê todos).
 */
export interface GalleryHealth {
  stuckProofs: number;
  storedZips: number;
  storedZipBytes: number;
}

export async function readGalleryHealth(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<GalleryHealth> {
  const cutoff = new Date(now.getTime() - GALLERY_LIMITS.proofStuckMinutes * 60_000);
  const db = getDb();
  const [proofs] = await db
    .select({ total: count() })
    .from(galleryItems)
    .innerJoin(galleries, eq(galleries.id, galleryItems.galleryId))
    .innerJoin(clients, and(eq(clients.id, galleryItems.clientId), isNull(clients.deletedAt)))
    .where(
      and(
        tenantScope(ctx, galleryItems.clientId),
        eq(galleryItems.kind, GalleryItemKind.Photo),
        eq(galleryItems.proofStatus, GalleryProofStatus.Pending),
        lt(galleryItems.updatedAt, cutoff),
        sql`${galleries.status} <> ${GalleryStatus.Closed}`,
      ),
    );
  const [zips] = await db
    .select({ total: count(), bytes: sum(galleryDownloads.sizeBytes) })
    .from(galleryDownloads)
    .where(
      and(
        tenantScope(ctx, galleryDownloads.clientId),
        eq(galleryDownloads.status, GalleryDownloadStatus.Ready),
      ),
    );
  return {
    stuckProofs: Number(proofs?.total ?? 0),
    storedZips: Number(zips?.total ?? 0),
    storedZipBytes: Number(zips?.bytes ?? 0),
  };
}
