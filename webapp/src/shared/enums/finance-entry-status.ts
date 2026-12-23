import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Situação gravada do título (ESPEC-FASES-2-4, H.3.1). Só do webapp.
 *
 *   open → paid      (quando `paid_cents` chega a `amount_cents`)
 *   open → canceled  (com motivo; com recebimento parcial, cancela o saldo)
 *   paid → open      (estorno)
 *   canceled → open  (reabrir)
 *   paid → canceled  proibido: estorne antes
 *
 * "Vencido", "Pago em parte" e "Vencido · pago em parte" são calculados (`displayStatus` em
 * `src/shared/rules/finance.ts`), nunca gravados. Nenhum código grava `status` direto: use
 * `transitionFinanceEntry()` (F4-3), que confere aqui.
 */
const base = defineEnum(
  'FinanceEntryStatus',
  {
    Open: 'open',
    Paid: 'paid',
    Canceled: 'canceled',
  },
  {
    open: 'Em aberto',
    paid: 'Pago',
    canceled: 'Cancelado',
  },
);
export type FinanceEntryStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<FinanceEntryStatus, readonly FinanceEntryStatus[]>> =
  Object.freeze({
    [S.Open]: frozenList<FinanceEntryStatus>(S.Paid, S.Canceled),
    [S.Paid]: frozenList<FinanceEntryStatus>(S.Open),
    [S.Canceled]: frozenList<FinanceEntryStatus>(S.Open),
  });

/** Texto da transição proibida que tem resposta própria (H.3.1). */
export const FINANCE_ENTRY_PAID_CANNOT_CANCEL =
  'Este título já está pago. Estorne o recebimento antes de cancelar.';

export const FinanceEntryStatus = Object.freeze({
  ...base,

  allowedTransitions(status: FinanceEntryStatus): readonly FinanceEntryStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: FinanceEntryStatus, to: FinanceEntryStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança `InvalidStateTransition` (409) se a transição não é permitida. */
  assertCanTransitionTo(from: FinanceEntryStatus, to: FinanceEntryStatus): void {
    if (TRANSITIONS[from].includes(to)) {
      return;
    }
    throw new InvalidStateTransition(
      from,
      to,
      from === S.Paid && to === S.Canceled
        ? FINANCE_ENTRY_PAID_CANNOT_CANCEL
        : `Não é possível mudar o título de "${base.label(from)}" para "${base.label(to)}". ` +
            'Atualize a página para ver a situação atual e tente de novo.',
    );
  },

  /** Título que ainda pode ser cobrado (Pix, link, lembretes). */
  isCollectible(status: FinanceEntryStatus): boolean {
    return status === S.Open;
  },
});
