import 'server-only';
import { AppModule } from '@/shared/enums';
import { hasModule } from '../modules';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/**
 * ../app/Policies/CampaignPolicy.php. A lista de campanhas é uma lista de posts (`posts.view`) e
 * exige também o módulo Campanhas (ESPEC-FASE-5, P-D6). `view` (o rótulo da campanha no calendário
 * e no post) fica sem o módulo: ler o nome de um registro de outra área não checa.
 */
export const campaignPolicy = definePolicy({
  viewAny: (ctx) =>
    allowsGlobally(ctx, Permission.PostsView) && hasModule(ctx, AppModule.Campanhas),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.PostsView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.CampaignsManage),
  update: (ctx, record: ClientOwned) => allows(ctx, Permission.CampaignsManage, record.clientId),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.CampaignsManage, record.clientId),
  restore: (ctx, record: ClientOwned) => allows(ctx, Permission.CampaignsManage, record.clientId),
  forceDelete: (ctx, record: ClientOwned) =>
    allows(ctx, Permission.CampaignsManage, record.clientId),
});
