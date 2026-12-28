import 'server-only';
import type { RequestContext } from '../context';
import { definePolicy } from '../policy';
import { contractPolicy } from './contract';
import type { ContractSignerRecord } from './records';

/**
 * Signatário do contrato (ESPEC-FASES-2-4, G.4): delega ao contrato pai e, sem pai, nega. Trocar
 * o e-mail e lembrar são `manageSigners` (só de quem não assinou, conferido no caso de uso; depois
 * da assinatura o trigger `contract_signers_guard` só deixa anular).
 */
function manage(ctx: RequestContext, signer: ContractSignerRecord): boolean {
  return signer.contract !== null && contractPolicy.manageSigners(ctx, signer.contract);
}

export const contractSignerPolicy = definePolicy({
  viewAny: (ctx) => contractPolicy.viewAny(ctx),
  view: (ctx, signer: ContractSignerRecord) =>
    signer.contract !== null && contractPolicy.view(ctx, signer.contract),
  create: (ctx: RequestContext) => contractPolicy.create(ctx),
  update: manage,
  delete: manage,
  /** Assinar no portal com a conta do signatário. */
  signInPortal: (ctx, signer: ContractSignerRecord) =>
    signer.contract !== null && contractPolicy.signInPortal(ctx, signer.contract, signer),
});
