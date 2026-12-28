import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Situação da versão do orçamento (o documento; ESPEC-FASES-2-4, G.3.1). Só do webapp.
 *
 *   draft → sent → superseded;  draft → discarded
 *
 * A enviada é imutável (trigger `quote_versions_guard`) e vale até a próxima ser enviada.
 */
const base = defineEnum(
  'QuoteVersionStatus',
  { Draft: 'draft', Sent: 'sent', Superseded: 'superseded', Discarded: 'discarded' },
  { draft: 'Rascunho', sent: 'Enviada', superseded: 'Substituída', discarded: 'Descartada' },
);
export type QuoteVersionStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<QuoteVersionStatus, readonly QuoteVersionStatus[]>> =
  Object.freeze({
    [S.Draft]: frozenList<QuoteVersionStatus>(S.Sent, S.Discarded),
    [S.Sent]: frozenList<QuoteVersionStatus>(S.Superseded),
    [S.Superseded]: frozenList<QuoteVersionStatus>(),
    [S.Discarded]: frozenList<QuoteVersionStatus>(),
  });

export const QuoteVersionStatus = Object.freeze({
  ...base,

  allowedTransitions(status: QuoteVersionStatus): readonly QuoteVersionStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: QuoteVersionStatus, to: QuoteVersionStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança `InvalidStateTransition` (409) se a transição não é permitida. */
  assertCanTransitionTo(from: QuoteVersionStatus, to: QuoteVersionStatus): void {
    if (!TRANSITIONS[from].includes(to)) {
      throw new InvalidStateTransition(
        from,
        to,
        `Não é possível mudar a versão do orçamento de "${base.label(from)}" para "${base.label(to)}". ` +
          'Atualize a página para ver a situação atual e tente de novo.',
      );
    }
  },

  /** O cliente enxerga esta versão (a enviada e as substituídas)? Rascunho e descartada, nunca. */
  clientCanSee(status: QuoteVersionStatus): boolean {
    return status === S.Sent || status === S.Superseded;
  },
});
