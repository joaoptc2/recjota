import 'server-only';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import type { ClientOwned } from './records';

/**
 * Perfil CFM do cliente (ESPEC-FASE-5, CFM-D1 a CFM-D4 e C.4; só do webapp). Só a agência: ver é de
 * quem alcança o cliente; criar, editar, excluir e conferir a bio exigem `clients.update` no cliente.
 * `create` aceita o cliente (o perfil nasce no cadastro ou na edição do cliente); sem ele, a
 * checagem é global.
 */
function edit(ctx: RequestContext, record: ClientOwned): boolean {
  return isAgency(ctx) && allows(ctx, Permission.ClientsUpdate, record.clientId);
}

export const clientCompliancePolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.ClientsView),
  view: (ctx, record: ClientOwned) =>
    isAgency(ctx) && allows(ctx, Permission.ClientsView, record.clientId),
  create: (ctx, record?: ClientOwned) =>
    record === undefined
      ? isAgency(ctx) && allowsGlobally(ctx, Permission.ClientsUpdate)
      : edit(ctx, record),
  update: edit,
  delete: edit,
  checkBio: edit,
});
