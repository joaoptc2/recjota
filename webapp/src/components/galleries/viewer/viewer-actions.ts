import type { ActionResult } from '@/server/lib/action-result';
import type { GallerySelectionSummary } from '@/shared/galleries-view';

/**
 * As Server Actions da tela de quem escolhe, já ligadas pela página ao token (link) ou ao ULID
 * da galeria (portal) com `.bind`. A tela chama sempre por `callActionSafely` (sem conexão → a
 * recusa com o aviso, e o coração volta ao que era).
 */
export interface GalleryViewerActions {
  select: (
    previous: null,
    formData: FormData,
  ) => Promise<ActionResult<{ summary: GallerySelectionSummary }>>;
  suggest: (previous: null, formData: FormData) => Promise<ActionResult>;
  comment: (previous: null, formData: FormData) => Promise<ActionResult>;
  submit: (previous: null, formData: FormData) => Promise<ActionResult<unknown>>;
  zip: () => Promise<ActionResult<unknown>>;
  /** "Abriu" nas visitas com cookie (só no link). */
  open?: () => Promise<ActionResult<unknown>>;
}
