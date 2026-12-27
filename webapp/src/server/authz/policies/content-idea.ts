import 'server-only';
import { AppModule, ContentIdeaStatus } from '@/shared/enums';
import { approvalRoleDecides } from '@/shared/rules/approval-roles';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency, isClient } from '../policy';
import type { ContentIdeaRecord } from './records';

/**
 * Tema da pauta do mês (ESPEC-FASE-5, A-D13 a A-D18 e FA.4; só do webapp). Os casos de uso são da
 * trilha A3.
 *
 * - Ver: `posts.view` no cliente; o usuário do cliente nunca vê rascunho.
 * - Montar (criar, editar, criar post a partir do tema): agência com `posts.create`.
 * - Excluir: só rascunho ou cancelado (tema enviado ou decidido é histórico da conversa).
 * - Enviar ao cliente: agência com `approvals.request`.
 * - Decidir: usuário do cliente com `approvals.decide` na área `aprovacoes` e o papel efetivo
 *   "Decide" naquele cliente (`ctx.approvalRoles`), como `postPolicy.decide`.
 */
function view(ctx: RequestContext, idea: ContentIdeaRecord): boolean {
  if (!allows(ctx, Permission.PostsView, idea.clientId)) {
    return false;
  }
  return !isClient(ctx) || idea.status !== ContentIdeaStatus.Draft;
}

function edit(ctx: RequestContext, idea: ContentIdeaRecord): boolean {
  return isAgency(ctx) && allows(ctx, Permission.PostsCreate, idea.clientId);
}

export const contentIdeaPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  view,
  create: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.PostsCreate),
  update: edit,
  delete: (ctx, idea: ContentIdeaRecord) =>
    edit(ctx, idea) &&
    (idea.status === ContentIdeaStatus.Draft || idea.status === ContentIdeaStatus.Canceled),
  send: (ctx, idea: ContentIdeaRecord) =>
    isAgency(ctx) && allows(ctx, Permission.ApprovalsRequest, idea.clientId),
  decide: (ctx, idea: ContentIdeaRecord) =>
    isClient(ctx) &&
    view(ctx, idea) &&
    allows(ctx, Permission.ApprovalsDecide, idea.clientId, AppModule.Aprovacoes) &&
    approvalRoleDecides(ctx.approvalRoles.get(idea.clientId) ?? null),
  createPost: edit,
});
