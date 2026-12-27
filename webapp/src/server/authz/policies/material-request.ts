import 'server-only';
import { MaterialRequestStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency, isClient } from '../policy';
import type { MaterialRequestRecord } from './records';

/**
 * Pedido de material ao cliente (ESPEC-FASE-5, A-D19 a A-D26 e FA.4; só do webapp). Os casos de uso
 * são da trilha A2.
 *
 * - Ver: `briefs.view` no cliente; o usuário do cliente nunca vê rascunho.
 * - Criar, editar, excluir, enviar e revisar (aceitar ou dispensar itens): agência com
 *   `briefs.manage`.
 * - Marcar item (enviei, não tenho): usuário do cliente com `briefs.create`, só em pedido aberto.
 */
function view(ctx: RequestContext, request: MaterialRequestRecord): boolean {
  if (!allows(ctx, Permission.BriefsView, request.clientId)) {
    return false;
  }
  return !isClient(ctx) || request.status !== MaterialRequestStatus.Draft;
}

function manage(ctx: RequestContext, request: MaterialRequestRecord): boolean {
  return isAgency(ctx) && allows(ctx, Permission.BriefsManage, request.clientId);
}

function mark(ctx: RequestContext, request: MaterialRequestRecord): boolean {
  return (
    isClient(ctx) &&
    request.status === MaterialRequestStatus.Open &&
    allows(ctx, Permission.BriefsCreate, request.clientId)
  );
}

export const materialRequestPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.BriefsView),
  view,
  create: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.BriefsManage),
  update: manage,
  delete: manage,
  send: manage,
  review: manage,
  mark,
});
