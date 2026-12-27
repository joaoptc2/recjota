import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import type { ClientOwned } from './records';

/**
 * Termo de autorização de uso de imagem (ESPEC-FASE-5, CFM-D9 a CFM-D15 e C.4; só do webapp). Dado
 * de saúde: só a agência, nunca papel de cliente (CFM-D14), mesmo que um dia alguém dê a permissão.
 *
 * - Ver a lista, o termo e baixar o arquivo: `consents.view`.
 * - Cadastrar (global), editar, ligar a mídias, revogar, excluir e registrar a retirada de um post
 *   publicado: `consents.manage` no cliente.
 */
function manage(ctx: RequestContext, consent: ClientOwned): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.ConsentsManage, consent.clientId);
}

function view(ctx: RequestContext, consent: ClientOwned): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.ConsentsView, consent.clientId);
}

export const imageConsentPolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.ConsentsView),
  view,
  viewFile: view,
  create: (ctx, record?: ClientOwned) =>
    record === undefined
      ? isAgency(ctx) && allowsGlobally(ctx, WebappPermission.ConsentsManage)
      : manage(ctx, record),
  update: manage,
  link: manage,
  revoke: manage,
  delete: manage,
  acknowledgeTakedown: manage,
});
