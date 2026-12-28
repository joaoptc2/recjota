import 'server-only';
import { ContractVersionStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { definePolicy, isAgency } from '../policy';
import { contractPolicy } from './contract';
import type { ContractVersionRecord } from './records';

/**
 * Versão do contrato (ESPEC-FASES-2-4, G.4): delega ao contrato pai e, sem pai, nega. O cliente
 * (portal) nunca vê o rascunho nem a descartada; só o rascunho muda ou é descartado.
 */
const HIDDEN_FROM_CLIENT: readonly ContractVersionStatus[] = [
  ContractVersionStatus.Draft,
  ContractVersionStatus.Discarded,
];

function view(ctx: RequestContext, version: ContractVersionRecord): boolean {
  return (
    version.contract !== null &&
    contractPolicy.view(ctx, version.contract) &&
    (isAgency(ctx) || !HIDDEN_FROM_CLIENT.includes(version.status))
  );
}

function editDraft(ctx: RequestContext, version: ContractVersionRecord): boolean {
  return (
    version.contract !== null &&
    version.status === ContractVersionStatus.Draft &&
    contractPolicy.update(ctx, version.contract)
  );
}

export const contractVersionPolicy = definePolicy({
  viewAny: (ctx) => contractPolicy.viewAny(ctx),
  view,
  /** Versão nova = "Corrigir contrato" (o caso de uso confere `contractPolicy.correct` no pai). */
  create: (ctx: RequestContext) => contractPolicy.create(ctx),
  update: editDraft,
  delete: editDraft,
});
