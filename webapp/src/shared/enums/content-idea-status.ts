import { defineEnum, frozenList } from './define';

/**
 * Situação de um tema da pauta do mês (`content_ideas.status`, ESPEC-FASE-5, A-D15; migration 0018).
 * "Em produção" é rótulo derivado (aprovado com post ligado), não um valor. As transições ficam na
 * regra pura da pauta (trilha A3). Só do webapp.
 */
const base = defineEnum(
  'ContentIdeaStatus',
  {
    Draft: 'draft',
    AwaitingClient: 'awaiting_client',
    Approved: 'approved',
    ChangesRequested: 'changes_requested',
    Rejected: 'rejected',
    Canceled: 'canceled',
  },
  {
    draft: 'Rascunho',
    awaiting_client: 'Aguardando o cliente',
    approved: 'Aprovado',
    changes_requested: 'Ajuste pedido',
    rejected: 'Descartado pelo cliente',
    canceled: 'Cancelado',
  },
);
export type ContentIdeaStatus = (typeof base.values)[number];

/**
 * Situações que vêm de uma decisão do cliente (aprovar, pedir ajuste, descartar): só elas têm
 * `decided_at` e `decided_version` (CHECK `content_ideas_decision_coherence_check`).
 */
const DECIDED = frozenList<ContentIdeaStatus>(base.Approved, base.ChangesRequested, base.Rejected);

export const ContentIdeaStatus = Object.freeze({
  ...base,
  decided: DECIDED,

  /** O tema traz uma decisão do cliente? */
  isDecided(status: ContentIdeaStatus): boolean {
    return DECIDED.includes(status);
  },
});
