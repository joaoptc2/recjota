import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Situação do contato em negociação (ESPEC-FASES-2-4, G.3.1). Só do webapp.
 *
 *   open → converted | lost;  lost → open
 */
const base = defineEnum(
  'LeadStatus',
  { Open: 'open', Converted: 'converted', Lost: 'lost' },
  { open: 'Em negociação', converted: 'Virou cliente', lost: 'Perdido' },
);
export type LeadStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<LeadStatus, readonly LeadStatus[]>> = Object.freeze({
  [S.Open]: frozenList<LeadStatus>(S.Converted, S.Lost),
  [S.Converted]: frozenList<LeadStatus>(),
  [S.Lost]: frozenList<LeadStatus>(S.Open),
});

export const LeadStatus = Object.freeze({
  ...base,

  allowedTransitions(status: LeadStatus): readonly LeadStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: LeadStatus, to: LeadStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança `InvalidStateTransition` (409) se a transição não é permitida. */
  assertCanTransitionTo(from: LeadStatus, to: LeadStatus): void {
    if (!TRANSITIONS[from].includes(to)) {
      throw new InvalidStateTransition(
        from,
        to,
        `Não é possível mudar o contato de "${base.label(from)}" para "${base.label(to)}". ` +
          'Atualize a página para ver a situação atual e tente de novo.',
      );
    }
  },
});
