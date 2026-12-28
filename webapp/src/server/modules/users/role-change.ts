import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { userPolicy } from '@/server/authz/policies';
import type { UserTarget } from '@/server/authz/policies/records';
import { can, seesEveryClient } from '@/server/authz/policy';

/**
 * Quem pode mudar o papel de `target` (AUTH-312, docs/ARQUITETURA.md seção
 * 16): só owner/admin da agência (`seesEveryClient`), e com `update` da
 * UserPolicy no alvo. A UserPolicy sozinha não basta: o aprovador do cliente
 * (`client_admin`) tem `users.manage` e enxerga os colegas do cliente, e
 * passaria no `update` — promoveria um visualizador ou rebaixaria outro
 * aprovador, desfazendo uma decisão da agência, e a troca alcançaria o
 * vínculo do alvo com um cliente que ele não vê (o papel de todos os vínculos
 * acompanha o papel global). Usado pelo caso de uso e pelas telas (o controle
 * só aparece para quem pode).
 */
export function canChangeRoleOf(ctx: RequestContext, target: UserTarget): boolean {
  return seesEveryClient(ctx) && can(ctx, userPolicy, 'update', target);
}
