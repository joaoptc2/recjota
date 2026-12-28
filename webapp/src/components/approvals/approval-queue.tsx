'use client';

import { ImageOff, Play, X } from 'lucide-react';
import NextLink from 'next/link';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import { aprovarTodos, decidirNaFila, enviarPelaFila } from '@/app/_actions/approvals';
import { callActionSafely } from '@/components/feedback/action-connection';
import {
  focusFirstInvalidField,
  focusUnclaimedSince,
} from '@/components/feedback/field-error-focus';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button, LinkButton } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Alert, Badge, Card, EmptyState } from '@/components/ui/display';
import { FieldError, fieldA11y, Label, Textarea } from '@/components/ui/form';
import { ReviewCommentMeta } from '@/components/video/timecode-button';
import { VideoReviewPlayer, VideoReviewProvider } from '@/components/video/video-review-player';
import type { ApprovalQueuePage, QueueCard, QueueMedia } from '@/shared/approval-queue-view';
import { queueCardId } from '@/shared/approval-queue-view';
import type { IssuedLink, ReviewDelivery } from '@/shared/approvals-view';
import { ApprovalStatus } from '@/shared/enums/approval-status';
import { QUEUE_MESSAGES } from '@/shared/rules/approval-queue';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import { exceedsServerActionBodyLimit, FORM_TOO_LARGE_MESSAGE } from '@/shared/rules/form-size';
import { hasPlayableVideo } from '@/shared/rules/video-review';
import { APPROVAL_NOTE_MAX, APPROVAL_FORM_FIELDS as F } from '@/shared/schemas/approvals';
import { IssuedLinks } from './issued-links';
import { RoundsNote } from './magic-link-post';
import { ApprovalLinksDetails } from './post-approval-panel';
import { PostCommentForm } from './post-comment-form';

/**
 * Fila de aprovação (`livewire/approvals/approval-queue.blade.php`) para os
 * dois lados. O que a tela faz e por quê (ARQUITETURA, seção 22):
 *
 * - filtros como links (`?filtro=`, cada troca entra no histórico; no
 *   Laravel eram botões sem papel de aba, TELAS-430) com `aria-current`,
 *   em `ApprovalQueueFilters`, que a página põe fora da `key` da lista (o
 *   foco fica no filtro escolhido);
 * - cartões com miniatura, situação, cliente (agência), versão, "prazo
 *   vencido", legenda em 160, "{tipo} · {data} · responder até {prazo}" e
 *   os botões "Abrir"/"Fechar" (um painel por vez), "Ver post" e o envio
 *   (agência) e "Aprovar" (quem decide);
 * - painel com a legenda inteira, as mídias, o "Comentário da decisão" com
 *   "Solicitar ajustes" e "Reprovar" e a conversa com o formulário de
 *   comentário. O "Aprovar" do cartão leva o comentário do **próprio**
 *   cartão quando o painel dele está aberto (no Laravel levava o texto do
 *   painel de outro post, APROVACAO-283); fechar o painel limpa o
 *   comentário (APROVACAO-128), e a caixa "Interno" da conversa continua
 *   como estava (uma para a fila inteira, TELAS-129);
 * - retorno: o sucesso (e a recusa porque a situação mudou por fora, que
 *   relê a fila) vai para o alerta do topo — o cartão costuma sair da lista,
 *   e o foco vai para o alerta, nunca para o `<body>`; os demais erros ficam
 *   no cartão, junto do botão que agiu, com o texto digitado preservado; a
 *   nota obrigatória recusada leva o foco ao campo da nota, que o leitor de
 *   tela lê com o erro (seção 15, "Erro de campo depois do envio");
 * - os links emitidos pelo envio ficam no topo até outro envio ou "Fechar"
 *   (também ao trocar de filtro, como no Laravel, APROVACAO-313): o token
 *   em claro só existe agora.
 */

interface LinksState {
  links: IssuedLink[];
  key: number;
}

const LinksContext = createContext<{
  issued: LinksState | null;
  setIssued: (links: IssuedLink[] | null) => void;
} | null>(null);

/**
 * A caixa "Interno — o cliente não vê" da conversa, uma para a fila inteira
 * (o `$comentarioInterno` do Laravel, TELAS-129): fechar o painel ou abrir
 * outro post desmonta o formulário do comentário, mas a marca continua como
 * estava. Depois de um comentário gravado ela volta desmarcada (APROVACAO-206).
 */
const CommentInternalContext = createContext<{
  internal: boolean;
  setInternal: (internal: boolean) => void;
} | null>(null);

/**
 * Guarda os links emitidos fora da `key` da fila: trocar de filtro ou de
 * cliente recria a fila (o retorno do topo some), mas os links continuam
 * até outro envio ou "Fechar". Guarda também a caixa "Interno" da conversa.
 */
export function QueueLinksProvider({ children }: { children: ReactNode }) {
  const [issued, setState] = useState<LinksState | null>(null);
  const counter = useRef(0);
  const setIssued = useCallback((links: IssuedLink[] | null) => {
    counter.current += 1;
    setState(links === null || links.length === 0 ? null : { links, key: counter.current });
  }, []);
  const value = useMemo(() => ({ issued, setIssued }), [issued, setIssued]);
  const [internal, setInternal] = useState(false);
  const internalValue = useMemo(() => ({ internal, setInternal }), [internal]);
  return (
    <LinksContext.Provider value={value}>
      <CommentInternalContext.Provider value={internalValue}>
        {children}
      </CommentInternalContext.Provider>
    </LinksContext.Provider>
  );
}

function useIssuedLinks() {
  const context = useContext(LinksContext);
  return context ?? { issued: null, setIssued: () => undefined };
}

/** Painel "Links de aprovação emitidos" do último envio, com "Fechar". */
function IssuedLinksPanel({ onClose }: { onClose: () => void }) {
  const { issued, setIssued } = useIssuedLinks();
  if (issued === null) {
    return null;
  }
  return (
    <div className="relative mb-4" data-testid="queue-issued-links">
      <IssuedLinks key={issued.key} links={issued.links} />
      <button
        type="button"
        className="absolute right-2 top-2 rounded p-1 text-slate-500 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-brand-600 dark:text-slate-400 dark:hover:bg-slate-800"
        aria-label="Fechar os links emitidos"
        onClick={() => {
          setIssued(null);
          onClose();
        }}
      >
        <X aria-hidden="true" size={16} />
      </button>
    </div>
  );
}

const OVERDUE_BADGE =
  'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30';
const INTERNAL_BADGE =
  'bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/30';

/**
 * Filtros da fila ("Situação dos posts na fila"). A página os põe **fora** da
 * subárvore que leva a `key` do filtro (a lista e o retorno do topo): assim o
 * link ativado pelo teclado continua montado na tela nova e o foco fica nele.
 * Dentro da `key`, o link era destruído e recriado e o foco caía no `<body>`
 * (WCAG 2.4.3; ARQUITETURA, seções 15 e 22).
 */
export function ApprovalQueueFilters({ filters }: { filters: ApprovalQueuePage['filters'] }) {
  return (
    <nav
      aria-label="Situação dos posts na fila"
      className="mb-4 flex flex-wrap gap-1"
      data-testid="queue-filters"
    >
      {filters.map((filter) => (
        <NextLink
          key={filter.value}
          href={filter.href}
          prefetch={false}
          aria-current={filter.current ? 'page' : undefined}
          className={cn(
            'rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
            filter.current
              ? 'bg-brand-600 text-white'
              : 'bg-white text-slate-700 ring-1 ring-slate-200 ring-inset hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800',
          )}
        >
          {filter.label}
        </NextLink>
      ))}
    </nav>
  );
}

export function ApprovalQueueBoard({ page }: { page: ApprovalQueuePage }) {
  const [openUlid, setOpenUlid] = useState<string | null>(page.openPostUlid);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const show = usePageFeedback();

  return (
    <div data-testid="approval-queue" data-area={page.area}>
      <IssuedLinksPanel onClose={() => listHeading.current?.focus()} />

      {page.approveAll !== null && (
        <div className="mb-4 flex justify-end">
          <ApproveAllButton
            items={page.approveAll}
            remaining={page.approveAllRemaining}
            show={show}
          />
        </div>
      )}

      {page.overdueCount > 0 && (
        <div
          className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/60"
          data-testid="queue-overdue"
        >
          <p className="font-semibold text-amber-900 dark:text-amber-200">
            {QUEUE_MESSAGES.overdueTitle(page.overdueCount)}
          </p>
          <p className="mt-0.5 text-amber-800 dark:text-amber-300">{QUEUE_MESSAGES.overdueHint}</p>
        </div>
      )}

      <h2 ref={listHeading} tabIndex={-1} className="sr-only outline-none">
        Posts da fila
      </h2>
      {page.cards.length === 0 ? (
        <Card data-testid="queue-empty">
          <EmptyState title={QUEUE_MESSAGES.emptyTitle}>
            {page.filter === 'pendentes' ? QUEUE_MESSAGES.emptyPending : QUEUE_MESSAGES.emptyOther}
          </EmptyState>
        </Card>
      ) : (
        <ul className="space-y-4" data-testid="queue-list">
          {page.cards.map((card) => (
            <QueueCardItem
              key={card.postUlid}
              card={card}
              page={page}
              open={openUlid === card.postUlid}
              onToggle={() =>
                setOpenUlid((current) => (current === card.postUlid ? null : card.postUlid))
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * "Aprovar todos" (portal, aprovador, "Pendentes"): confirma num diálogo e
 * manda os posts e as versões que a lista mostra; o retorno vai para o topo
 * (a lista esvazia e o botão some: o foco vai para o alerta).
 */
function ApproveAllButton({
  items,
  remaining,
  show,
}: {
  items: NonNullable<ApprovalQueuePage['approveAll']>;
  remaining: number;
  show: ReturnType<typeof usePageFeedback>;
}) {
  return (
    <ConfirmButton
      title={QUEUE_MESSAGES.approveAllConfirm}
      description={QUEUE_MESSAGES.approveAllDescription(items.length, remaining)}
      confirmLabel="Aprovar todos"
      cancelLabel="Voltar"
      pendingLabel="Aprovando…"
      variant="primary"
      confirmVariant="primary"
      onConfirm={async () => {
        const data = new FormData();
        for (const item of items) {
          data.append(F.item, `${item.postUlid}:${item.version}`);
        }
        // Sem conexão (ou com a resposta inesperada do servidor): o aviso no topo, sem afirmar
        // que nada mudou.
        show(await callActionSafely(() => aprovarTodos(null, data), QUEUE_MESSAGES.connectionLost));
      }}
    >
      Aprovar todos
    </ConfirmButton>
  );
}

type Busy = 'send' | ApprovalStatus | null;

interface CardError {
  origin: 'actions' | 'panel';
  message: string;
  blockers: string[];
  noteErrors: readonly string[] | undefined;
}

function QueueCardItem({
  card,
  page,
  open,
  onToggle,
}: {
  card: QueueCard;
  page: ApprovalQueuePage;
  open: boolean;
  onToggle: () => void;
}) {
  const ids = useId();
  const captionId = `${ids}-legenda`;
  const panelId = `${ids}-painel`;
  const noteId = `${ids}-nota`;
  const show = usePageFeedback();
  const { setIssued } = useIssuedLinks();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<CardError | null>(null);
  const [, startTransition] = useTransition();
  const inFlight = useRef(false);
  /** O painel no instante em que a resposta chega (o erro do painel fechado vai para o cartão). */
  const openNow = useRef(open);
  useEffect(() => {
    openNow.current = open;
  }, [open]);
  const panelRef = useRef<HTMLDivElement>(null);
  /** Quem tinha o foco ao agir (o botão do painel); a recusa da nota o leva ao campo. */
  const focusAtRun = useRef<Element | null>(null);
  /** A recusa da nota chegou com o painel aberto: o efeito abaixo leva o foco ao campo. */
  const focusNote = useRef(false);
  // A nota obrigatória recusada ("Descreva o ajuste desejado."): o foco vai ao campo, com o erro
  // à vista e lido pelo leitor de tela (ARQUITETURA §15, "Erro de campo depois do envio"); quem
  // já foi para outro controle enquanto o servidor respondia continua onde está.
  useEffect(() => {
    if (!focusNote.current || error === null) {
      return;
    }
    focusNote.current = false;
    if (focusUnclaimedSince([focusAtRun.current])) {
      focusFirstInvalidField(panelRef.current);
    }
  }, [error]);

  // Fechar o painel (inclusive ao abrir outro cartão, que fecha este) limpa o comentário da
  // decisão e o erro dele, como o `focus()` do Laravel (APROVACAO-128/TELAS-129): reabrir mostra
  // o campo vazio, e o "Aprovar" do cartão nunca leva um texto esquecido num painel fechado.
  const [panelWasOpen, setPanelWasOpen] = useState(open);
  if (panelWasOpen !== open) {
    setPanelWasOpen(open);
    if (!open) {
      setNote('');
      setError((current) => (current?.origin === 'panel' ? null : current));
    }
  }

  /** Uma ação por vez (o duplo clique não sai duas vezes; o servidor também confere). */
  function run(kind: Exclude<Busy, null>, origin: CardError['origin'], data: FormData) {
    if (inFlight.current) {
      return;
    }
    if (exceedsServerActionBodyLimit(data.entries())) {
      setError({ origin, message: FORM_TOO_LARGE_MESSAGE, blockers: [], noteErrors: undefined });
      return;
    }
    inFlight.current = true;
    focusAtRun.current = document.activeElement;
    focusNote.current = false;
    setBusy(kind);
    setError(null);
    startTransition(async () => {
      const outcome = await callActionSafely<Awaited<ReturnType<typeof enviarPelaFila>>>(
        () => (kind === 'send' ? enviarPelaFila(null, data) : decidirNaFila(null, data)),
        QUEUE_MESSAGES.connectionLost,
      );
      inFlight.current = false;
      setBusy(null);
      if (outcome.ok) {
        if (kind === 'send') {
          setIssued(outcome.data?.links ?? null);
        } else {
          setNote('');
        }
        show(outcome);
        return;
      }
      if (outcome.status === 409) {
        // A situação mudou por fora e a fila foi relida: o cartão pode ter saído da lista.
        show(outcome);
        return;
      }
      const blockers = outcome.errors.blockers ?? [];
      const noteErrors = outcome.errors[F.note];
      focusNote.current =
        origin === 'panel' && openNow.current && noteErrors !== undefined && noteErrors.length > 0;
      setError({
        // Painel fechado durante o envio: o erro aparece junto dos botões do cartão.
        origin: origin === 'panel' && !openNow.current ? 'actions' : origin,
        message: outcome.message,
        blockers: [...blockers],
        noteErrors,
      });
    });
  }

  function decide(decision: ApprovalStatus, origin: CardError['origin']) {
    const data = new FormData();
    data.set(F.postUlid, card.postUlid);
    data.set(F.decision, decision);
    data.set(F.expectedVersion, String(card.version));
    // O comentário só vai do painel aberto deste cartão.
    if (open && note.trim() !== '') {
      data.set(F.note, note);
    }
    run(decision, origin, data);
  }

  function send() {
    const data = new FormData();
    data.set(F.postUlid, card.postUlid);
    data.set(F.expectedVersion, String(card.version));
    data.set(F.expectedStatus, card.status);
    run('send', 'actions', data);
  }

  const cover = card.media[0] ?? null;
  return (
    <li
      id={queueCardId(card.postUlid)}
      className="card min-w-0 scroll-mt-24 overflow-hidden"
      data-testid="queue-card"
      data-post={card.postUlid}
    >
      <div className="flex min-w-0 flex-col gap-3 p-4 sm:flex-row">
        <Thumb media={cover} count={card.media.length} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge classes={card.statusClasses}>{card.statusLabel}</Badge>
            {card.clientName !== null && (
              <span
                className="min-w-0 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400"
                data-testid="queue-card-client"
              >
                {card.clientName}
              </span>
            )}
            <span className="text-xs text-slate-500 dark:text-slate-400">v{card.version}</span>
            {card.deliveryLabel !== null && (
              <span className="text-xs text-slate-600 dark:text-slate-300">
                {card.deliveryLabel}
              </span>
            )}
            {card.overdue && <Badge classes={OVERDUE_BADGE}>prazo vencido</Badge>}
            {card.roundBadge !== null && (
              <Badge
                classes={card.roundBadge === 'Rodada extra' ? ROUND_EXTRA_BADGE : ROUND_BADGE}
                data-testid="queue-round-badge"
              >
                {card.roundBadge}
              </Badge>
            )}
          </div>
          <p
            id={captionId}
            className="mt-1.5 min-w-0 text-sm [overflow-wrap:anywhere]"
            data-testid="queue-card-caption"
          >
            {card.captionExcerpt}
          </p>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            {card.metaLine}
            {card.dueLine !== null && ` · ${card.dueLine}`}
          </p>
          {card.waitingNote !== null && (
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">{card.waitingNote}</p>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              className="px-3 py-1.5 text-xs"
              aria-expanded={open}
              aria-controls={panelId}
              aria-describedby={captionId}
              onClick={onToggle}
              data-testid="queue-toggle"
            >
              {open ? 'Fechar' : 'Abrir'}
            </Button>
            {card.postHref !== null && (
              <LinkButton
                href={card.postHref}
                prefetch={false}
                variant="secondary"
                className="px-3 py-1.5 text-xs"
                aria-describedby={captionId}
              >
                Ver post
              </LinkButton>
            )}
            {card.sendLabel !== null && (
              <Button
                className="px-3 py-1.5 text-xs"
                pending={busy === 'send'}
                pendingLabel="Enviando…"
                aria-describedby={captionId}
                onClick={send}
                data-testid="queue-send"
              >
                {card.sendLabel}
              </Button>
            )}
            {card.canDecide && (
              <Button
                className="px-3 py-1.5 text-xs"
                pending={busy === ApprovalStatus.Approved}
                pendingLabel="Aprovando…"
                aria-describedby={captionId}
                onClick={() => decide(ApprovalStatus.Approved, 'actions')}
                data-testid="queue-approve"
              >
                Aprovar
              </Button>
            )}
          </div>
          <CardErrorRegion error={error?.origin === 'actions' ? error : null} />
        </div>
      </div>

      {open && (
        <VideoReviewProvider
          deliveries={queueDeliveries(card)}
          canComment={page.canComment && card.canComment}
        >
          <div
            ref={panelRef}
            id={panelId}
            className="min-w-0 border-t border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60"
            data-testid="queue-panel"
          >
            {card.caption !== '' && (
              <p className="whitespace-pre-line text-sm [overflow-wrap:anywhere]">{card.caption}</p>
            )}
            {hasPlayableVideo(card.media) ? (
              <VideoReviewPlayer className="mt-3" />
            ) : (
              <MediaStrip media={card.media} />
            )}

            {card.canDecide && (
              <div className="mt-4">
                <div className="mb-2">
                  <RoundsNote rounds={card.rounds} />
                </div>
                {card.reviewerComments !== null && (
                  <p
                    className="mb-2 text-sm text-slate-700 dark:text-slate-200"
                    data-testid="reviewer-comments"
                  >
                    {APPROVAL_ROLE_MESSAGES.reviewerComments(card.reviewerComments)}
                    {card.reviewerComments > 0 && ' — veja na conversa abaixo antes de decidir.'}
                  </p>
                )}
                <Label htmlFor={noteId}>Comentário da decisão</Label>
                <Textarea
                  {...fieldA11y(noteId, error?.noteErrors)}
                  rows={3}
                  maxLength={APPROVAL_NOTE_MAX}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder={QUEUE_MESSAGES.decisionNotePlaceholder}
                />
                <FieldError id={noteId} messages={error?.noteErrors} />
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    className="px-3 py-2 text-xs"
                    pending={busy === ApprovalStatus.ChangesRequested}
                    pendingLabel="Enviando…"
                    onClick={() => decide(ApprovalStatus.ChangesRequested, 'panel')}
                  >
                    Solicitar ajustes
                  </Button>
                  <Button
                    variant="secondary"
                    className="px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
                    pending={busy === ApprovalStatus.Rejected}
                    pendingLabel="Enviando…"
                    onClick={() => decide(ApprovalStatus.Rejected, 'panel')}
                  >
                    Reprovar
                  </Button>
                </div>
                <CardErrorRegion error={error?.origin === 'panel' ? error : null} />
              </div>
            )}

            {card.links.length > 0 && (
              <div className="mt-4 text-sm">
                <ApprovalLinksDetails links={card.links} />
              </div>
            )}

            <QueueConversation card={card} page={page} />
          </div>
        </VideoReviewProvider>
      )}
    </li>
  );
}

const ROUND_BADGE =
  'bg-slate-100 text-slate-800 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-100 dark:ring-slate-500/30';
const ROUND_EXTRA_BADGE =
  'bg-amber-50 text-amber-900 ring-amber-600/30 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-400/30';

/** As mídias do cartão no formato do player (só a versão atual; "Vídeo 1", "Foto 2"). */
function queueDeliveries(card: QueueCard): ReviewDelivery[] {
  if (!hasPlayableVideo(card.media)) {
    return [];
  }
  const number =
    card.deliveryLabel === null ? null : Number(/^V(\d+)$/.exec(card.deliveryLabel)?.[1] ?? NaN);
  return [
    {
      key: 'atual',
      number: number !== null && Number.isFinite(number) ? number : null,
      label: card.deliveryLabel ?? 'Versão atual',
      media: card.media.map((item, index) => ({
        key: item.ulid,
        kind: item.isVideo ? 'video' : 'image',
        label: `${item.isVideo ? 'Vídeo' : 'Foto'} ${index + 1}`,
        videoUrl: item.videoUrl,
        posterUrl: item.previewUrl,
        alt: item.alt,
        durationMs: item.durationMs,
        processing: item.isVideo && item.videoUrl === null && item.placeholder === 'Processando…',
      })),
    },
  ];
}

/** Erro do cartão (fora do campo): junto do botão que agiu, com a lista do que falta no envio. */
function CardErrorRegion({ error }: { error: CardError | null }) {
  const message =
    error === null
      ? null
      : error.noteErrors !== undefined && error.noteErrors[0] === error.message
        ? null
        : error.message;
  return (
    <div aria-live="polite" className="min-w-0" data-testid="queue-card-error">
      {message !== null && error !== null && (
        <Alert type="error" live={false} className="mt-3">
          {message}
          {error.blockers.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {error.blockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
    </div>
  );
}

function Thumb({ media, count }: { media: QueueMedia | null; count: number }) {
  return (
    <span className="relative flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-100 text-center text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
      {media === null ? null : media.thumbUrl !== null ? (
        // biome-ignore lint/performance/noImgElement: miniatura autenticada (rota com a policy)
        <img src={media.thumbUrl} alt="" loading="lazy" className="size-full object-cover" />
      ) : (
        <span className="flex flex-col items-center gap-1 p-1">
          <ImageOff aria-hidden="true" size={16} />
          {media.placeholder}
        </span>
      )}
      {media?.isVideo && (
        <Play
          aria-hidden="true"
          size={14}
          className="absolute left-1 top-1 text-white drop-shadow"
        />
      )}
      {count > 1 && (
        <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1 text-[10px] font-semibold text-white">
          {count} itens
        </span>
      )}
    </span>
  );
}

/** Mídias do post no painel (prévias de 1080 px pela rota autenticada, carregadas só ao abrir). */
function MediaStrip({ media }: { media: QueueMedia[] }) {
  if (media.length === 0) {
    return null;
  }
  return (
    <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Mídias do post">
      {media.map((item, index) => (
        <li
          key={item.key}
          className="relative aspect-square min-w-0 overflow-hidden rounded-lg bg-slate-100 dark:bg-slate-800"
        >
          {(item.previewUrl ?? item.thumbUrl) !== null ? (
            // biome-ignore lint/performance/noImgElement: prévia autenticada (rota com a policy)
            <img
              src={item.previewUrl ?? item.thumbUrl ?? ''}
              alt={item.alt}
              loading="lazy"
              className="size-full object-cover"
            />
          ) : (
            <span className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-xs text-slate-600 dark:text-slate-400">
              <ImageOff aria-hidden="true" size={18} />
              <span className="sr-only">{item.alt}: </span>
              {item.placeholder}
            </span>
          )}
          {item.isVideo && (
            <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
              <Play aria-hidden="true" size={12} />
              Vídeo
            </span>
          )}
          <span className="absolute right-1.5 top-1.5 rounded bg-black/60 px-1.5 text-[10px] font-semibold text-white">
            {index + 1}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * "Conversa" do painel (APROVACAO-130): do mais novo para o mais antigo, com
 * "interno" e a versão de cada comentário (a agência vê todos; o cliente, só
 * os não internos — o filtro é da consulta) e o formulário de comentário.
 */
function QueueConversation({ card, page }: { card: QueueCard; page: ApprovalQueuePage }) {
  const commentInternal = useContext(CommentInternalContext);
  return (
    <section className="mt-4" aria-label="Conversa" data-testid="queue-conversation">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
        Conversa
      </h3>
      {card.comments.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">Nenhum comentário ainda.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {card.comments.map((comment) => (
            <li key={comment.key} className="rounded-lg bg-white p-3 dark:bg-slate-900">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <p className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
                  {comment.authorName}
                </p>
                {comment.isInternal && <Badge classes={INTERNAL_BADGE}>interno</Badge>}
                {comment.version !== null && (
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    v{comment.version}
                  </span>
                )}
              </div>
              <ReviewCommentMeta comment={comment} />
              <p className="mt-1 whitespace-pre-line text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
                {comment.body}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {comment.createdAtLabel}
              </p>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 overflow-hidden rounded-lg bg-white dark:bg-slate-900">
        <PostCommentForm
          postUlid={card.postUlid}
          canComment={page.canComment && card.canComment}
          canCommentInternally={page.canCommentInternally && card.canComment}
          internal={commentInternal?.internal}
          onInternalChange={commentInternal?.setInternal}
        />
      </div>
    </section>
  );
}
