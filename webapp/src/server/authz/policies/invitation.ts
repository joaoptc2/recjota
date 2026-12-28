import 'server-only';
import { AppModule } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency, reachesClient, seesEveryClient } from '../policy';
import { RoleName, UserType } from '../roles';
import type { InvitationRecord } from './records';

/**
 * ../app/Policies/InvitationPolicy.php (AUTH-147), sempre com `users.invite`:
 * - convite da agência (sem cliente) é assunto de owner/admin;
 * - convite de **papel de agência** também, mesmo com cliente (divergência do
 *   webapp, docs/ARQUITETURA.md seção 5.1): no Laravel convite da agência
 *   nunca tinha cliente (AUTH-038); aqui o owner/admin pode convidar um
 *   gestor já vinculado a um cliente, e sem esta regra o client_admin ou o
 *   gestor daquele cliente cancelaria ou trocaria (pelo reconvite) uma
 *   decisão de owner/admin;
 * - convite de papel de cliente, de quem alcança o cliente;
 * - **criar** convite é só da equipe da agência (divergência do webapp, B-02,
 *   ARQUITETURA §5.1): o `users.invite` do client_admin existe na matriz
 *   (AUTH-147), mas no Laravel só owner/admin chegavam à tela de convite
 *   (AUTH-038) e o portal não tem tela de convite. Sem esta regra, o
 *   aprovador chamaria a Server Action à mão e saberia quem tem conta.
 *
 * Módulos (ESPEC-FASE-5, P.4): `users.invite` é compartilhada. Convite sem cliente ou de papel de
 * agência é da área `configuracoes` (Configurações e equipe); convite de papel de cliente, da área
 * `clientes` (a página do cliente).
 */
function invitesAnywhere(ctx: RequestContext): boolean {
  return (
    allowsGlobally(ctx, Permission.UsersInvite, AppModule.Configuracoes) ||
    allowsGlobally(ctx, Permission.UsersInvite, AppModule.Clientes)
  );
}

function view(ctx: RequestContext, invitation: InvitationRecord): boolean {
  if (invitation.clientId === null || RoleName.userType(invitation.role) === UserType.Agency) {
    return (
      allowsGlobally(ctx, Permission.UsersInvite, AppModule.Configuracoes) && seesEveryClient(ctx)
    );
  }
  return (
    allowsGlobally(ctx, Permission.UsersInvite, AppModule.Clientes) &&
    reachesClient(ctx, invitation.clientId)
  );
}

export const invitationPolicy = definePolicy({
  viewAny: invitesAnywhere,
  view,
  create: (ctx) => isAgency(ctx) && invitesAnywhere(ctx),
  update: view,
  delete: view,
  revoke: view,
});
