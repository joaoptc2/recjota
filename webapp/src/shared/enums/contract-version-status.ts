import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Situação da versão do contrato (ESPEC-FASES-2-4, G.3.1). Só do webapp.
 *
 *   draft → sent → signed | superseded;  draft → discarded
 *
 * A enviada é imutável (trigger `contract_versions_guard`): corrigir abre a versão seguinte e
 * anula as assinaturas da anterior.
 */
const base = defineEnum(
  'ContractVersionStatus',
  {
    Draft: 'draft',
    Sent: 'sent',
    Superseded: 'superseded',
    Signed: 'signed',
    Discarded: 'discarded',
  },
  {
    draft: 'Rascunho',
    sent: 'Enviada para assinatura',
    superseded: 'Substituída',
    signed: 'Assinada',
    discarded: 'Descartada',
  },
);
export type ContractVersionStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<ContractVersionStatus, readonly ContractVersionStatus[]>> =
  Object.freeze({
    [S.Draft]: frozenList<ContractVersionStatus>(S.Sent, S.Discarded),
    [S.Sent]: frozenList<ContractVersionStatus>(S.Signed, S.Superseded),
    [S.Superseded]: frozenList<ContractVersionStatus>(),
    [S.Signed]: frozenList<ContractVersionStatus>(),
    [S.Discarded]: frozenList<ContractVersionStatus>(),
  });

export const ContractVersionStatus = Object.freeze({
  ...base,

  allowedTransitions(status: ContractVersionStatus): readonly ContractVersionStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: ContractVersionStatus, to: ContractVersionStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança `InvalidStateTransition` (409) se a transição não é permitida. */
  assertCanTransitionTo(from: ContractVersionStatus, to: ContractVersionStatus): void {
    if (!TRANSITIONS[from].includes(to)) {
      throw new InvalidStateTransition(
        from,
        to,
        `Não é possível mudar a versão do contrato de "${base.label(from)}" para "${base.label(to)}". ` +
          'Atualize a página para ver a situação atual e tente de novo.',
      );
    }
  },
});
