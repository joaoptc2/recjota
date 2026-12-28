import 'server-only';
import { causerIdOf, recordActivity } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import type { DbOrTx } from '@/server/db/client';
import { galleryEvents, MorphType } from '@/server/db/schema';
import { GalleryEventKind } from '@/shared/enums';
import type { GalleryRow } from './records';

/**
 * Os dois registros das galerias (ESPEC-FASES-2-4, A.6):
 *
 * - **auditoria da agência** (`activity_log`): quem fez o quê, com `properties.client_id` (é por
 *   ele que a exclusão LGPD apaga e a exportação inclui). Criar, configurar e excluir passam por
 *   `auditWebappChange`; os eventos sem coluna própria (`published`, `pin_changed`,
 *   `pin_revealed`, `link_issued`, `link_revoked`, `closed`, `reactivated`) ficam aqui, sem
 *   nenhum segredo (nem PIN, nem token, nem URL);
 * - **trilha da galeria** (`gallery_events`): o que a tela "Atividade" mostra. IP e navegador só
 *   nos eventos de acesso (`GalleryEventKind.keepsRequestMeta`); `details` só com contagens e
 *   motivos.
 */

export type GalleryAuditEvent =
  | 'published'
  | 'pin_changed'
  | 'pin_revealed'
  | 'link_issued'
  | 'link_revoked'
  | 'closed'
  | 'reactivated'
  | 'reopened'
  | 'selection_registered'
  | 'released'
  | 'extras_paid'
  // ESPEC-FASE-5, G.4 (trilha G2): guarda e extras pelo financeiro.
  | 'extras_billed'
  | 'retention_hold_changed'
  | 'media_purged';

export async function recordGalleryActivity(
  db: DbOrTx,
  input: {
    ctx: RequestContext;
    gallery: Pick<GalleryRow, 'id' | 'ulid' | 'clientId'>;
    description: GalleryAuditEvent;
    properties?: Record<string, unknown>;
  },
): Promise<void> {
  await recordActivity(
    {
      logName: 'Gallery',
      description: input.description,
      subject: { type: MorphType.Gallery, id: input.gallery.id },
      causerId: causerIdOf(input.ctx),
      properties: {
        ...input.properties,
        gallery_ulid: input.gallery.ulid,
        client_id: input.gallery.clientId,
      },
    },
    db,
  );
}

export async function recordGalleryEvent(
  db: DbOrTx,
  input: {
    gallery: Pick<GalleryRow, 'id' | 'clientId'>;
    kind: GalleryEventKind;
    reviewerId?: number | null;
    userId?: number | null;
    itemId?: number | null;
    meta?: { ip: string | null; userAgent: string | null } | null;
    details?: Record<string, unknown> | null;
  },
): Promise<void> {
  const keepsMeta = GalleryEventKind.keepsRequestMeta(input.kind);
  await db.insert(galleryEvents).values({
    clientId: input.gallery.clientId,
    galleryId: input.gallery.id,
    kind: input.kind,
    reviewerId: input.reviewerId ?? null,
    userId: input.userId ?? null,
    itemId: input.itemId ?? null,
    ip: keepsMeta ? (input.meta?.ip ?? null) : null,
    userAgent: keepsMeta ? (input.meta?.userAgent?.slice(0, 300) ?? null) : null,
    details: input.details ?? null,
  });
}
