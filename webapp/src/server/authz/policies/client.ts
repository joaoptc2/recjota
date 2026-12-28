import 'server-only';
import { AppModule } from '@/shared/enums';
import type { RequestContext } from '../context';
import { hasModule } from '../modules';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientRecord } from './records';

/**
 * ../app/Policies/ClientPolicy.php (AUTH-141). O registro é o próprio
 * cliente: a coluna de tenant é `clients.id`.
 *
 * Módulos (ESPEC-FASE-5, P-D6): `view` continua **base** — responde "alcança este cliente e vê o
 * nome" nas outras áreas (galeria, comercial, financeiro...). A **área Clientes** (lista e página
 * do cliente, edição, LGPD) exige o módulo: `viewAny` e a ação nova `open`. As permissões
 * compartilhadas dizem a área: `clients.create` e `clients.manage_team` em `clientes` aqui; a
 * conversão de contato usa a área `comercial` (`linkLeadOwner` e `commercialLeadPolicy.convert`).
 * `users.manage` do `client_admin` passa pela área `clientes`, que o portal não tem (P-D20).
 */
const deleteClient = (ctx: Parameters<typeof allows>[0], client: ClientRecord) =>
  allows(ctx, Permission.ClientsDelete, client.id);

function view(ctx: RequestContext, client: ClientRecord): boolean {
  return allows(ctx, Permission.ClientsView, client.id);
}

export const clientPolicy = definePolicy({
  viewAny: (ctx) =>
    allowsGlobally(ctx, Permission.ClientsView) && hasModule(ctx, AppModule.Clientes),
  view,
  /** Abrir a página do cliente (detalhe, edição, LGPD): `view` + módulo Clientes (P-D6). */
  open: (ctx, client: ClientRecord) => view(ctx, client) && hasModule(ctx, AppModule.Clientes),
  create: (ctx) => allowsGlobally(ctx, Permission.ClientsCreate, AppModule.Clientes),
  update: (ctx, client: ClientRecord) => allows(ctx, Permission.ClientsUpdate, client.id),
  /** Só o owner exclui cliente (AUTH-165). */
  delete: deleteClient,
  restore: deleteClient,
  forceDelete: deleteClient,
  manageTeam: (ctx, client: ClientRecord) =>
    allows(ctx, Permission.ClientsManageTeam, client.id, AppModule.Clientes) ||
    allows(ctx, Permission.UsersManage, client.id, AppModule.Clientes),
  /**
   * Na conversão de contato em cliente, dar acesso ao responsável pelo contato (gestor ou criador):
   * `clients.manage_team` na área `comercial` (`commercial/actions/convert-lead.ts`).
   */
  linkLeadOwner: (ctx, client: ClientRecord) =>
    allows(ctx, Permission.ClientsManageTeam, client.id, AppModule.Comercial),
});
