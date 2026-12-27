import 'server-only';
import { AppModule } from '@/shared/enums';
import type { RequestContext } from '../context';
import { hasModule, type MediaUploadArea } from '../modules';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/**
 * ../app/Policies/MediaAssetPolicy.php. Módulos (ESPEC-FASE-5, P-D6):
 *
 * - `view`/`viewAny` continuam **base** (`media.view`): a entrega de qualquer arquivo (miniatura
 *   de post no calendário, na fila, no portal) não depende da Biblioteca. Para o usuário do cliente
 *   a entrega ainda corta pelo que ele vê (`resolveMediaFile`, `media/delivery.ts`).
 * - `browse`: a **tela Biblioteca** (lista, pastas, mover, excluir, importar da nuvem) exige o
 *   módulo Biblioteca.
 * - `pick`: o seletor de mídia do composer exige Calendário e posts.
 * - `create`/`update` recebem a área de onde vem o envio (`?origem=`): `biblioteca` (padrão),
 *   `conteudo` (composer), `galerias` (`?galeria=`) ou `briefings` (`?pedido=`, trilha A2).
 */
function viewAny(ctx: RequestContext): boolean {
  return allowsGlobally(ctx, Permission.MediaView);
}

export const mediaAssetPolicy = definePolicy({
  viewAny,
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaView, record.clientId),
  /** A tela Biblioteca (e o que só existe nela). */
  browse: (ctx) => viewAny(ctx) && hasModule(ctx, AppModule.Biblioteca),
  /** O seletor de mídia do composer. */
  pick: (ctx) => viewAny(ctx) && hasModule(ctx, AppModule.Conteudo),
  create: (ctx, area: MediaUploadArea = AppModule.Biblioteca) =>
    allowsGlobally(ctx, Permission.MediaUpload, area),
  update: (ctx, record: ClientOwned, area: MediaUploadArea = AppModule.Biblioteca) =>
    allows(ctx, Permission.MediaUpload, record.clientId, area),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaDelete, record.clientId),
  restore: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaDelete, record.clientId),
  forceDelete: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaDelete, record.clientId),
});
