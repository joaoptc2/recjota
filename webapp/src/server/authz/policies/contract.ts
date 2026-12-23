import 'server-only';
import { ContractStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency, isClient } from '../policy';
import type { ContractRecord, ContractSignerRecord } from './records';

/**
 * Contrato (ESPEC-FASES-2-4, G.4; só do webapp). Sempre de um cliente: a agência decide pelo
 * alcance do cliente (`allows`); o `client_admin` vê o contrato do próprio cliente fora do
 * rascunho e assina no portal só quando o e-mail da conta é o do signatário. Nunca se apaga
 * (`delete` sempre falso): sai por "Cancelar contrato" (antes de assinado) ou pela exclusão LGPD
 * do cliente. Assinar pela agência exige `contracts.sign_for_agency` (owner e admin; o
 * representante cadastrado é conferido no caso de uso).
 */

function agency(ctx: RequestContext, contract: ContractRecord, permission: WebappPermission) {
  return isAgency(ctx) && allows(ctx, permission, contract.clientId);
}

function portal(ctx: RequestContext, contract: ContractRecord): boolean {
  return (
    isClient(ctx) &&
    ContractStatus.clientCanSee(contract.status) &&
    allows(ctx, WebappPermission.CommercialPortal, contract.clientId)
  );
}

function view(ctx: RequestContext, contract: ContractRecord): boolean {
  return agency(ctx, contract, WebappPermission.CommercialView) || portal(ctx, contract);
}

function manage(ctx: RequestContext, contract: ContractRecord): boolean {
  return agency(ctx, contract, WebappPermission.CommercialManage);
}

const awaiting = (contract: ContractRecord) =>
  contract.status === ContractStatus.AwaitingSignatures;

export const contractPolicy = definePolicy({
  viewAny: (ctx) =>
    (isAgency(ctx) && allowsGlobally(ctx, WebappPermission.CommercialView)) ||
    (isClient(ctx) && allowsGlobally(ctx, WebappPermission.CommercialPortal)),
  view,
  /** Gerar contrato: `commercial.manage`; com o cliente informado, também o alcance dele. */
  create: (ctx: RequestContext, target?: { clientId: number }) =>
    isAgency(ctx) &&
    (target === undefined
      ? allowsGlobally(ctx, WebappPermission.CommercialManage)
      : allows(ctx, WebappPermission.CommercialManage, target.clientId)),
  /** Editar os campos: só o rascunho. */
  update: (ctx, contract: ContractRecord) =>
    manage(ctx, contract) && contract.status === ContractStatus.Draft,
  delete: (_ctx, _contract: ContractRecord) => false,
  send: (ctx, contract: ContractRecord) =>
    manage(ctx, contract) && contract.status === ContractStatus.Draft,
  /** Corrigir: abre a versão seguinte e anula as assinaturas (só enquanto aguarda). */
  correct: (ctx, contract: ContractRecord) => manage(ctx, contract) && awaiting(contract),
  cancel: (ctx, contract: ContractRecord) =>
    manage(ctx, contract) &&
    ContractStatus.canTransitionTo(contract.status, ContractStatus.Canceled),
  /** Trocar e-mail e lembrar o signatário (antes da conclusão). */
  manageSigners: (ctx, contract: ContractRecord) =>
    manage(ctx, contract) && (contract.status === ContractStatus.Draft || awaiting(contract)),
  viewTrail: (ctx, contract: ContractRecord) =>
    agency(ctx, contract, WebappPermission.CommercialView),
  signAsAgency: (ctx, contract: ContractRecord) =>
    agency(ctx, contract, WebappPermission.ContractsSignForAgency) && awaiting(contract),
  /** Assinar no portal: `client_admin` do cliente e e-mail da conta igual ao do signatário. */
  signInPortal: (ctx, contract: ContractRecord, signer: Pick<ContractSignerRecord, 'email'>) =>
    portal(ctx, contract) &&
    awaiting(contract) &&
    ctx.user !== null &&
    ctx.user.email.trim().toLowerCase() === signer.email.trim().toLowerCase(),
  downloadFinal: (ctx, contract: ContractRecord) =>
    view(ctx, contract) && contract.status === ContractStatus.Signed,
});
