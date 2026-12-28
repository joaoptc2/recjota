import 'server-only';
import { AppModule } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/**
 * ../app/Policies/MediaFolderPolicy.php. Pastas são da Biblioteca (ESPEC-FASE-5, P-D6): criar,
 * renomear e excluir usam `media.upload` na área `biblioteca`. Ver a pasta continua base
 * (`media.view`): o envio para uma galeria pode escolher a pasta sem a pessoa ter a Biblioteca.
 */
function manage(ctx: RequestContext, record: ClientOwned): boolean {
  return allows(ctx, Permission.MediaUpload, record.clientId, AppModule.Biblioteca);
}

export const mediaFolderPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.MediaView),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.MediaUpload, AppModule.Biblioteca),
  update: manage,
  delete: manage,
  restore: manage,
  forceDelete: manage,
});
