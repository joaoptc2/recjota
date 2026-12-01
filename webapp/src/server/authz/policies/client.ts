import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientRecord } from './records';

/**
 * ../app/Policies/ClientPolicy.php (AUTH-141). O registro é o próprio
 * cliente: a coluna de tenant é `clients.id`.
 */
const deleteClient = (ctx: Parameters<typeof allows>[0], client: ClientRecord) =>
  allows(ctx, Permission.ClientsDelete, client.id);

export const clientPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.ClientsView),
  view: (ctx, client: ClientRecord) => allows(ctx, Permission.ClientsView, client.id),
  create: (ctx) => allowsGlobally(ctx, Permission.ClientsCreate),
  update: (ctx, client: ClientRecord) => allows(ctx, Permission.ClientsUpdate, client.id),
  /** Só o owner exclui cliente (AUTH-165). */
  delete: deleteClient,
  restore: deleteClient,
  forceDelete: deleteClient,
  manageTeam: (ctx, client: ClientRecord) =>
    allows(ctx, Permission.ClientsManageTeam, client.id) ||
    allows(ctx, Permission.UsersManage, client.id),
});
