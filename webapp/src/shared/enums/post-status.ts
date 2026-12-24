import { InvalidStateTransition } from '../errors';
import { defineEnum, frozenList } from './define';

/**
 * Máquina de estados do post (`../app/Support/Enums/PostStatus.php`, Seção 5).
 *
 *   draft → in_review → awaiting_client → approved → scheduled → publishing → published
 *                ↓             ↓              ↓          ↓
 *      changes_requested   rejected       canceled   canceled
 *                                                        failed → (retry) → publishing
 *
 * Além do Laravel (Fase 1, o organizador; ARQUITETURA §34): approved → published e
 * scheduled → published, o "Marcar como publicado" de quem postou à mão no Instagram.
 *
 * Toda transição ilegal lança InvalidStateTransition. Nenhum código de
 * aplicação deve gravar `status` diretamente: use `transitionPost()`.
 */
const base = defineEnum(
  'PostStatus',
  {
    Draft: 'draft',
    InReview: 'in_review',
    AwaitingClient: 'awaiting_client',
    ChangesRequested: 'changes_requested',
    Rejected: 'rejected',
    Approved: 'approved',
    Scheduled: 'scheduled',
    Publishing: 'publishing',
    Published: 'published',
    Failed: 'failed',
    Canceled: 'canceled',
  },
  {
    draft: 'Rascunho',
    in_review: 'Em revisão interna',
    awaiting_client: 'Aguardando cliente',
    changes_requested: 'Ajustes solicitados',
    rejected: 'Reprovado',
    approved: 'Aprovado',
    scheduled: 'Agendado',
    publishing: 'Publicando',
    published: 'Publicado',
    failed: 'Falhou',
    canceled: 'Cancelado',
  },
);
export type PostStatus = (typeof base.values)[number];

const S = base;

const TRANSITIONS: Readonly<Record<PostStatus, readonly PostStatus[]>> = Object.freeze({
  // Um cliente sem aprovação obrigatória pula direto para approved.
  [S.Draft]: frozenList<PostStatus>(S.InReview, S.AwaitingClient, S.Approved, S.Canceled),
  [S.InReview]: frozenList<PostStatus>(
    S.AwaitingClient,
    S.ChangesRequested,
    S.Approved,
    S.Rejected,
    S.Draft,
    S.Canceled,
  ),
  [S.AwaitingClient]: frozenList<PostStatus>(
    S.Approved,
    S.Rejected,
    S.ChangesRequested,
    S.Draft,
    S.Canceled,
  ),
  [S.ChangesRequested]: frozenList<PostStatus>(S.Draft, S.InReview, S.AwaitingClient, S.Canceled),
  [S.Rejected]: frozenList<PostStatus>(S.Draft, S.Canceled),
  // Editar um post aprovado devolve ele para o cliente (Seção 6.6).
  // `published` no fim (aprovado e agendado): o "Marcar como publicado" da Fase 1, quando a
  // equipe posta à mão no Instagram (divergência do Laravel, ARQUITETURA §34).
  [S.Approved]: frozenList<PostStatus>(
    S.Scheduled,
    S.Publishing,
    S.AwaitingClient,
    S.Draft,
    S.Canceled,
    S.Published,
  ),
  [S.Scheduled]: frozenList<PostStatus>(
    S.Publishing,
    S.AwaitingClient,
    S.Approved,
    S.Draft,
    S.Canceled,
    S.Published,
  ),
  [S.Publishing]: frozenList<PostStatus>(S.Published, S.Failed),
  // Retry controlado pela regra de negócio, não pelo mecanismo da fila.
  [S.Failed]: frozenList<PostStatus>(S.Publishing, S.Scheduled, S.Approved, S.Draft, S.Canceled),
  [S.Canceled]: frozenList<PostStatus>(S.Draft),
  [S.Published]: frozenList<PostStatus>(),
});

/** De onde vale o "Marcar como publicado" (as transições manuais → published da Fase 1). */
const MANUAL_PUBLISH_FROM = frozenList<PostStatus>(S.Approved, S.Scheduled);

const EDITABLE = frozenList<PostStatus>(
  S.Draft,
  S.InReview,
  S.ChangesRequested,
  S.Rejected,
  S.AwaitingClient,
  S.Approved,
  S.Scheduled,
  S.Failed,
);

const BLOCKING = frozenList<PostStatus>(
  S.InReview,
  S.AwaitingClient,
  S.ChangesRequested,
  S.Rejected,
  S.Failed,
);

const BADGES: Readonly<Record<PostStatus, string>> = Object.freeze({
  draft:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
  in_review:
    'bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/30',
  awaiting_client:
    'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
  changes_requested:
    'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/30',
  rejected:
    'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30',
  approved:
    'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30',
  scheduled:
    'bg-indigo-50 text-indigo-700 ring-indigo-600/20 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/30',
  publishing:
    'bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-500/10 dark:text-blue-300 dark:ring-blue-400/30',
  published:
    'bg-teal-50 text-teal-700 ring-teal-600/20 dark:bg-teal-500/10 dark:text-teal-300 dark:ring-teal-400/30',
  failed:
    'bg-red-100 text-red-800 ring-red-600/30 dark:bg-red-500/15 dark:text-red-300 dark:ring-red-400/30',
  canceled:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-400 dark:ring-slate-400/30',
});

export const PostStatus = Object.freeze({
  ...base,

  /**
   * Transições permitidas a partir de `status`, na ordem do PHP; as manuais da Fase 1
   * (`MANUAL_PUBLISH_FROM` → published) vêm no fim.
   */
  allowedTransitions(status: PostStatus): readonly PostStatus[] {
    return TRANSITIONS[status];
  },

  canTransitionTo(from: PostStatus, to: PostStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },

  /** Lança InvalidStateTransition (409) se a transição não é permitida. */
  assertCanTransitionTo(from: PostStatus, to: PostStatus): void {
    if (!TRANSITIONS[from].includes(to)) {
      throw new InvalidStateTransition(
        from,
        to,
        `Não é possível mudar o post de "${base.label(from)}" para "${base.label(to)}". ` +
          'Atualize a página para ver o status atual e tente de novo.',
      );
    }
  },

  /** Estado final: nada mais acontece com o post. */
  isTerminal(status: PostStatus): boolean {
    return TRANSITIONS[status].length === 0;
  },

  /** O post ainda pode ser editado livremente pela equipe? */
  isEditable(status: PostStatus): boolean {
    return EDITABLE.includes(status);
  },

  /** Post que já saiu (ou está saindo) não se move no calendário. */
  isMovableInCalendar(status: PostStatus): boolean {
    return status !== S.Publishing && status !== S.Published;
  },

  /**
   * Estados de onde a equipe marca o post como publicado à mão (Fase 1, ARQUITETURA §34): os
   * mesmos do motor — aprovado e agendado.
   */
  canBeMarkedPublished(status: PostStatus): boolean {
    return MANUAL_PUBLISH_FROM.includes(status);
  },

  /** Estados elegíveis para o motor de publicação (Seção 6.7). */
  isPublishable(status: PostStatus): boolean {
    return status === S.Approved || status === S.Scheduled;
  },

  /** Estados que demandam ação de alguém — alimenta o painel "o que está travado". */
  isBlocking(status: PostStatus): boolean {
    return BLOCKING.includes(status);
  },

  badgeClasses(status: PostStatus): string {
    return BADGES[status];
  },
});
