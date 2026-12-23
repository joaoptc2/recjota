import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Situação do fee mensal (ESPEC-FASES-2-4, H.3.1). Só do webapp.
 *
 *   active ⇄ paused     (pausa não gera retroativo: ao retomar, o cursor pula para o mês atual)
 *   active, paused → ended
 */
const base = defineEnum(
  'FinanceRecurrenceStatus',
  {
    Active: 'active',
    Paused: 'paused',
    Ended: 'ended',
  },
  {
    active: 'Ativo',
    paused: 'Pausado',
    ended: 'Encerrado',
  },
);
export type FinanceRecurrenceStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<FinanceRecurrenceStatus, readonly FinanceRecurrenceStatus[]>> =
  Object.freeze({
    [S.Active]: frozenList<FinanceRecurrenceStatus>(S.Paused, S.Ended),
    [S.Paused]: frozenList<FinanceRecurrenceStatus>(S.Active, S.Ended),
    [S.Ended]: frozenList<FinanceRecurrenceStatus>(),
  });

export const FinanceRecurrenceStatus = Object.freeze({
  ...base,

  allowedTransitions(status: FinanceRecurrenceStatus): readonly FinanceRecurrenceStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: FinanceRecurrenceStatus, to: FinanceRecurrenceStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança `InvalidStateTransition` (409) se a transição não é permitida. */
  assertCanTransitionTo(from: FinanceRecurrenceStatus, to: FinanceRecurrenceStatus): void {
    if (!TRANSITIONS[from].includes(to)) {
      throw new InvalidStateTransition(
        from,
        to,
        from === S.Ended
          ? 'Este fee já foi encerrado. Para voltar a cobrar, crie um fee novo.'
          : `Não é possível mudar o fee de "${base.label(from)}" para "${base.label(to)}". ` +
              'Atualize a página para ver a situação atual e tente de novo.',
      );
    }
  },

  /** Gera parcelas (a rotina diária só olha os ativos). */
  generates(status: FinanceRecurrenceStatus): boolean {
    return status === S.Active;
  },
});
