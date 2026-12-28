import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Situação do orçamento (o cabeçalho, `quotes.status`; ESPEC-FASES-2-4, G.3.1). Só do webapp.
 *
 *   draft     → sent                    (1º envio; rascunho nunca enviado se apaga)
 *   sent      → sent (vN+1) | accepted | declined | expired | canceled
 *   declined  → sent (vN+1) | canceled
 *   expired   → sent (vN+1) | canceled
 *   accepted  → canceled                (só sem contrato assinado; conferido no caso de uso)
 *   canceled  → (terminal)
 *
 * Nenhum código grava `status` direto: o caso de uso (`transitionQuote`, Fase 3) confere aqui.
 */
const base = defineEnum(
  'QuoteStatus',
  {
    Draft: 'draft',
    Sent: 'sent',
    Accepted: 'accepted',
    Declined: 'declined',
    Expired: 'expired',
    Canceled: 'canceled',
  },
  {
    draft: 'Rascunho',
    sent: 'Enviado',
    accepted: 'Aceito',
    declined: 'Recusado',
    expired: 'Vencido',
    canceled: 'Cancelado',
  },
);
export type QuoteStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<QuoteStatus, readonly QuoteStatus[]>> = Object.freeze({
  [S.Draft]: frozenList<QuoteStatus>(S.Sent),
  [S.Sent]: frozenList<QuoteStatus>(S.Sent, S.Accepted, S.Declined, S.Expired, S.Canceled),
  [S.Declined]: frozenList<QuoteStatus>(S.Sent, S.Canceled),
  [S.Expired]: frozenList<QuoteStatus>(S.Sent, S.Canceled),
  [S.Accepted]: frozenList<QuoteStatus>(S.Canceled),
  [S.Canceled]: frozenList<QuoteStatus>(),
});

/** Situações em que dá para abrir a versão seguinte ("Criar nova versão"). */
const REVISABLE = frozenList<QuoteStatus>(S.Sent, S.Declined, S.Expired);
/** Situações em que o rascunho ainda é editável pela agência. */
const EDITABLE = frozenList<QuoteStatus>(S.Draft, S.Sent, S.Declined, S.Expired);

export const QuoteStatus = Object.freeze({
  ...base,

  allowedTransitions(status: QuoteStatus): readonly QuoteStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: QuoteStatus, to: QuoteStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança `InvalidStateTransition` (409) se a transição não é permitida. */
  assertCanTransitionTo(from: QuoteStatus, to: QuoteStatus): void {
    if (!TRANSITIONS[from].includes(to)) {
      throw new InvalidStateTransition(
        from,
        to,
        `Não é possível mudar o orçamento de "${base.label(from)}" para "${base.label(to)}". ` +
          'Atualize a página para ver a situação atual e tente de novo.',
      );
    }
  },

  /** "Criar nova versão" vale nesta situação? */
  isRevisable(status: QuoteStatus): boolean {
    return REVISABLE.includes(status);
  },

  /** A agência ainda edita o orçamento (rascunho ou versão nova)? Aceito e cancelado, nunca. */
  isEditable(status: QuoteStatus): boolean {
    return EDITABLE.includes(status);
  },

  /** O cliente (link ou portal) enxerga o orçamento nesta situação? Rascunho, nunca. */
  clientCanSee(status: QuoteStatus): boolean {
    return status !== S.Draft;
  },
});
