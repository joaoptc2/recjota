import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Situação do contrato (ESPEC-FASES-2-4, G.3.1). Só do webapp.
 *
 *   draft → awaiting_signatures → signed
 *   awaiting_signatures → draft          (corrigir: abre a versão seguinte)
 *   draft | awaiting_signatures → canceled
 *   signed, canceled: terminais (o aditivo e a rescisão ainda não estão no sistema)
 */
const base = defineEnum(
  'ContractStatus',
  {
    Draft: 'draft',
    AwaitingSignatures: 'awaiting_signatures',
    Signed: 'signed',
    Canceled: 'canceled',
  },
  {
    draft: 'Rascunho',
    awaiting_signatures: 'Aguardando assinaturas',
    signed: 'Assinado',
    canceled: 'Cancelado',
  },
);
export type ContractStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<ContractStatus, readonly ContractStatus[]>> = Object.freeze({
  [S.Draft]: frozenList<ContractStatus>(S.AwaitingSignatures, S.Canceled),
  [S.AwaitingSignatures]: frozenList<ContractStatus>(S.Signed, S.Draft, S.Canceled),
  [S.Signed]: frozenList<ContractStatus>(),
  [S.Canceled]: frozenList<ContractStatus>(),
});

export const ContractStatus = Object.freeze({
  ...base,

  allowedTransitions(status: ContractStatus): readonly ContractStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: ContractStatus, to: ContractStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança `InvalidStateTransition` (409) se a transição não é permitida. */
  assertCanTransitionTo(from: ContractStatus, to: ContractStatus): void {
    if (!TRANSITIONS[from].includes(to)) {
      throw new InvalidStateTransition(
        from,
        to,
        `Não é possível mudar o contrato de "${base.label(from)}" para "${base.label(to)}". ` +
          'Atualize a página para ver a situação atual e tente de novo.',
      );
    }
  },

  /** O cliente enxerga o contrato nesta situação? Rascunho, nunca. */
  clientCanSee(status: ContractStatus): boolean {
    return status !== S.Draft;
  },
});
