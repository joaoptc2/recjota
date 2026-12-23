import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Situação da galeria (ESPEC-FASES-2-4, F.3.1). Só do webapp.
 *
 *   draft → open → submitted → delivered
 *     └──────────────────────────↗  (modo "Só entrega": publicar já libera)
 *   open → delivered (liberar "Todas" sem escolha)
 *   submitted → open e delivered → open (reabrir; o liberado continua liberado)
 *   open, submitted, delivered → closed (encerrar ou expirar) → a situação de antes (reativar)
 *
 * "Prazo vencido", "Travada pelo prazo" e "Expirada" são calculados
 * (`galleryTimeState`, `isSelectionLocked` em `src/shared/rules/galleries.ts`), não situação.
 * Nenhum código grava `status` direto: use `transitionGallery()` (G4), que confere aqui e, ao
 * reativar, exige voltar para `status_before_close`.
 */
const base = defineEnum(
  'GalleryStatus',
  {
    Draft: 'draft',
    Open: 'open',
    Submitted: 'submitted',
    Delivered: 'delivered',
    Closed: 'closed',
  },
  {
    draft: 'Rascunho',
    open: 'Aguardando escolha',
    submitted: 'Escolha enviada',
    delivered: 'Entregue',
    closed: 'Encerrada',
  },
);
export type GalleryStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<GalleryStatus, readonly GalleryStatus[]>> = Object.freeze({
  [S.Draft]: frozenList<GalleryStatus>(S.Open, S.Delivered),
  [S.Open]: frozenList<GalleryStatus>(S.Submitted, S.Delivered, S.Closed),
  [S.Submitted]: frozenList<GalleryStatus>(S.Open, S.Delivered, S.Closed),
  [S.Delivered]: frozenList<GalleryStatus>(S.Open, S.Closed),
  // Reativar volta para a situação de antes do encerramento (`status_before_close`).
  [S.Closed]: frozenList<GalleryStatus>(S.Open, S.Submitted, S.Delivered),
});

/** Situações em que a galeria está no ar para quem tem o link ou o portal. */
const LIVE = frozenList<GalleryStatus>(S.Open, S.Submitted, S.Delivered);

export const GalleryStatus = Object.freeze({
  ...base,

  allowedTransitions(status: GalleryStatus): readonly GalleryStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: GalleryStatus, to: GalleryStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança `InvalidStateTransition` (409) se a transição não é permitida. */
  assertCanTransitionTo(from: GalleryStatus, to: GalleryStatus): void {
    if (!TRANSITIONS[from].includes(to)) {
      throw new InvalidStateTransition(
        from,
        to,
        `Não é possível mudar a galeria de "${base.label(from)}" para "${base.label(to)}". ` +
          'Atualize a página para ver a situação atual e tente de novo.',
      );
    }
  },

  /** O cliente (link ou portal) enxerga a galeria nesta situação? Rascunho, nunca. */
  clientCanSee(status: GalleryStatus): boolean {
    return status !== S.Draft;
  },

  /** No ar: o link e o portal abrem as fotos (encerrada mostra a tela de encerrada). */
  isLive(status: GalleryStatus): boolean {
    return LIVE.includes(status);
  },
});
