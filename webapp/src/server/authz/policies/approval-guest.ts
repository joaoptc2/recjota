import 'server-only';
import { AppModule } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import type { ClientOwned } from './records';

/**
 * Pessoa da aprovação sem conta (ESPEC-FASE-5, A-D12 e FA.4; só do webapp). Quem configura é só a
 * agência, com `clients.manage_team` na área `clientes`, no cliente alcançado. O cliente nunca vê
 * nem mexe na lista (a decisão de quem recebe é da agência).
 */
function manage(ctx: RequestContext, guest: ClientOwned): boolean {
  return (
    isAgency(ctx) && allows(ctx, Permission.ClientsManageTeam, guest.clientId, AppModule.Clientes)
  );
}

function manageGlobally(ctx: RequestContext): boolean {
  return isAgency(ctx) && allowsGlobally(ctx, Permission.ClientsManageTeam, AppModule.Clientes);
}

export const approvalGuestPolicy = definePolicy({
  viewAny: manageGlobally,
  view: manage,
  create: manageGlobally,
  update: manage,
  /** Sai por `removed_at` (o caso de uso nunca apaga a linha). */
  delete: manage,
});
