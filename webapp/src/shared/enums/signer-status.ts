import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Situação do signatário (ESPEC-FASES-2-4, G.3.1). Só do webapp.
 *
 *   pending → signed | declined | voided
 *   signed | declined → voided   ("Corrigir contrato" anula as assinaturas da versão anterior,
 *                                 inclusive a da RecJota; G.2.4, item 5)
 *
 * Depois de `signed`, o trigger `contract_signers_guard` só deixa mudar para `voided`.
 */
const base = defineEnum(
  'SignerStatus',
  { Pending: 'pending', Signed: 'signed', Declined: 'declined', Voided: 'voided' },
  { pending: 'Aguardando', signed: 'Assinou', declined: 'Recusou', voided: 'Anulada' },
);
export type SignerStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<SignerStatus, readonly SignerStatus[]>> = Object.freeze({
  [S.Pending]: frozenList<SignerStatus>(S.Signed, S.Declined, S.Voided),
  [S.Signed]: frozenList<SignerStatus>(S.Voided),
  [S.Declined]: frozenList<SignerStatus>(S.Voided),
  [S.Voided]: frozenList<SignerStatus>(),
});

export const SignerStatus = Object.freeze({
  ...base,

  allowedTransitions(status: SignerStatus): readonly SignerStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: SignerStatus, to: SignerStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança `InvalidStateTransition` (409) se a transição não é permitida. */
  assertCanTransitionTo(from: SignerStatus, to: SignerStatus): void {
    if (!TRANSITIONS[from].includes(to)) {
      throw new InvalidStateTransition(
        from,
        to,
        `Não é possível mudar a assinatura de "${base.label(from)}" para "${base.label(to)}". ` +
          'Atualize a página para ver a situação atual e tente de novo.',
      );
    }
  },
});
