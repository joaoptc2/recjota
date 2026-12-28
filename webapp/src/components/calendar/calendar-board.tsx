'use client';

import {
  type Announcements,
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { CalendarDays, GripVertical, X } from 'lucide-react';
import Link from 'next/link';
import {
  createContext,
  type FormEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from 'react';
import { moverPostParaDia } from '@/app/_actions/calendar';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { DialogContent, DialogRoot } from '@/components/ui/dialog';
import { Alert, Badge, EmptyState } from '@/components/ui/display';
import { errorId, FieldError, Input, Label } from '@/components/ui/form';
import { isFocusUnclaimed } from '@/components/ui/form-keyboard';
import {
  type CalendarDayCell,
  type CalendarEventItem,
  type CalendarMoveData,
  type CalendarPostItem,
  CLEAR_FILTERS_FOCUS_ID,
} from '@/shared/calendar-view';
import { CALENDAR_MESSAGES, parseDayKey, WEEKDAY_HEADERS } from '@/shared/rules/calendar';
import { CalendarThumb } from './calendar-thumb';

/**
 * Mês, Semana e Lista do calendário editorial, com o reagendamento por
 * arrastar e soltar (`@dnd-kit/core`) e pelo menu "Reagendar" (POSTS-097 a
 * POSTS-099, POSTS-191 a POSTS-194; Adaptações para a VPS, item 3).
 *
 * - Quem pode reagendar vê, em cada post que se move, o puxador ("⠿"):
 *   arrastá-lo (mouse, caneta ou dedo: o puxador tem `touch-action: none`,
 *   e o resto do cartão continua rolando a página no celular) e soltar num
 *   dia muda a data, mantendo a hora no fuso do cliente do post. Clicar (ou
 *   Enter/Espaço) no mesmo puxador abre o menu "Reagendar", com o campo do
 *   dia: a alternativa de teclado e de leitor de tela ao arrastar (no
 *   Laravel só havia arrastar HTML5 no desktop, POSTS-239, POSTS-345).
 * - Desktop (a partir de 768 px): Mês e Semana na grade de 7 colunas. No
 *   celular: a grade compacta (número do dia e um ponto por post, na cor do
 *   status) e, abaixo, a lista do período, com os mesmos puxadores; os dias
 *   da grade compacta e os da lista aceitam soltar. Na Lista, os dias da
 *   lista aceitam soltar.
 * - O post vai para o dia novo na hora (`useOptimistic`, "movendo…") e a
 *   resposta do servidor (que relê a tela com `refresh()`) confirma ou
 *   desfaz. O retorno fica num alerta logo acima do calendário — verde no
 *   sucesso, vermelho na recusa (no Laravel a recusa saía em verde,
 *   TELAS-221) —, com "Fechar aviso", e some ao navegar (TELAS-385).
 * - A camada de eventos (reunião, prazo, data comemorativa...; tela do
 *   webapp, POSTS-121): cada evento aparece no dia dele, antes dos posts, com
 *   borda tracejada e o tipo; o link abre a página do evento. Eventos não se
 *   arrastam (mudam pela página do evento).
 */

type BoardPost = CalendarPostItem & { moving?: boolean };
type BoardView = 'mes' | 'semana' | 'lista';
type MoveResult =
  | { ok: true; message?: string; data?: CalendarMoveData }
  | { ok: false; message: string; status: number; errors: Record<string, string[]> };

/**
 * Chama a Server Action sem deixar a falha de comunicação derrubar a tela: o `fetch` da
 * Server Action rejeita quando a conexão cai (comum no celular), o 502 do proxy no deploy
 * chega como resposta inesperada, e o erro dentro do `startTransition` trocava o calendário
 * pela página "Erro 500 — Algo deu errado do nosso lado… O ocorrido foi registrado", falsa
 * nas duas afirmações. Vira uma recusa com o aviso (status 0: não se sabe se o servidor
 * recebeu o pedido).
 */
function requestMove(postUlid: string, dayKey: string): Promise<MoveResult> {
  return callActionSafely<MoveResult>(
    () => moverPostParaDia(postUlid, dayKey),
    CALENDAR_MESSAGES.offline,
  );
}

interface BoardApi {
  aggregated: boolean;
  dayLabel(key: string): string;
  move(post: BoardPost, dayKey: string): void;
  openMenu(post: BoardPost): void;
  /** Um clique logo depois de soltar (o mesmo gesto) não abre o menu. */
  clickIsDragTail(): boolean;
  dragEnded(): void;
}

const BoardContext = createContext<BoardApi | null>(null);

function useBoard(): BoardApi {
  const api = useContext(BoardContext);
  if (api === null) {
    throw new Error('Componente do calendário fora do <CalendarBoard>.');
  }
  return api;
}

interface Feedback {
  type: 'success' | 'error';
  message: string;
  key: number;
}

function groupByDay(posts: readonly BoardPost[]): Map<string, BoardPost[]> {
  const byDay = new Map<string, BoardPost[]>();
  for (const post of posts) {
    const list = byDay.get(post.dayKey) ?? [];
    list.push(post);
    byDay.set(post.dayKey, list);
  }
  return byDay;
}

function groupEventsByDay(events: readonly CalendarEventItem[]): Map<string, CalendarEventItem[]> {
  const byDay = new Map<string, CalendarEventItem[]>();
  for (const event of events) {
    const list = byDay.get(event.dayKey) ?? [];
    list.push(event);
    byDay.set(event.dayKey, list);
  }
  return byDay;
}

function postName(post: CalendarPostItem): string {
  return `“${post.listText}” (${post.dateTimeLabel})`;
}

export function CalendarBoard({
  view,
  days,
  posts,
  events = [],
  aggregated,
  filtered,
  clearFiltersHref,
  newPostHref,
}: {
  view: BoardView;
  days: readonly CalendarDayCell[];
  posts: readonly CalendarPostItem[];
  /** Eventos do período (a camada de eventos; não se arrastam). */
  events?: readonly CalendarEventItem[];
  aggregated: boolean;
  filtered: boolean;
  clearFiltersHref: string;
  newPostHref: string | null;
}) {
  const [items, applyMove] = useOptimistic<BoardPost[], { ulid: string; dayKey: string }>(
    posts as BoardPost[],
    (state, move) =>
      state.map((post) =>
        post.ulid === move.ulid ? { ...post, dayKey: move.dayKey, moving: true } : post,
      ),
  );
  const [, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [menuPost, setMenuPost] = useState<BoardPost | null>(null);
  /** Quem abriu o menu "Reagendar" (o puxador): o foco volta para ele ao fechar sem mover. */
  const menuOpener = useRef<HTMLElement | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const counter = useRef(0);
  const dragTailUntil = useRef(0);
  /**
   * Foco depois de um arrastar: o post que mudou de dia é montado de novo em
   * outro lugar e o foco cairia no `<body>`. Só nesse caso (foco perdido) ele
   * vai para o alerta do retorno. `after-refresh`: a tela relida ainda não
   * chegou quando o retorno apareceu.
   */
  const focusPending = useRef<null | 'now' | 'after-refresh'>(null);

  const dayLabels = useMemo(
    () => new Map(days.map((day) => [day.key, day.accessibleLabel])),
    [days],
  );

  const showResult = useCallback((result: MoveResult) => {
    counter.current += 1;
    setFeedback({
      type: result.ok ? 'success' : 'error',
      message: result.message ?? '',
      key: counter.current,
    });
  }, []);

  const move = useCallback(
    (post: BoardPost, dayKey: string) => {
      startTransition(async () => {
        applyMove({ ulid: post.ulid, dayKey });
        const result = await requestMove(post.ulid, dayKey);
        focusPending.current =
          result.ok || result.status === 404 || result.status === 409 ? 'after-refresh' : 'now';
        showResult(result);
      });
    },
    [applyMove, showResult],
  );

  const api = useMemo<BoardApi>(
    () => ({
      aggregated,
      dayLabel: (key) => dayLabels.get(key) ?? key,
      move,
      openMenu: (post) => {
        menuOpener.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setMenuPost(post);
      },
      clickIsDragTail: () => Date.now() < dragTailUntil.current,
      dragEnded: () => {
        dragTailUntil.current = Date.now() + 400;
      },
    }),
    [aggregated, dayLabels, move],
  );

  // O alerta do retorno vai para a tela (o mínimo de rolagem) a cada resposta.
  useEffect(() => {
    if (feedback !== null) {
      feedbackRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [feedback]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: roda de novo quando a tela relida (`posts`) chega depois do retorno
  useEffect(() => {
    const pending = focusPending.current;
    if (pending === null || feedback === null) {
      return;
    }
    if (isFocusUnclaimed(document.activeElement, document.body, [feedbackRef.current])) {
      feedbackRef.current?.focus({ preventScroll: true });
      focusPending.current = null;
    } else {
      focusPending.current = pending === 'after-refresh' ? 'now' : null;
    }
  }, [feedback, posts]);

  const byDay = groupByDay(items);
  const eventsByDay = useMemo(() => groupEventsByDay(events), [events]);

  return (
    <BoardContext.Provider value={api}>
      <div
        ref={feedbackRef}
        tabIndex={-1}
        aria-live="polite"
        className="scroll-mt-20 scroll-mb-24 outline-none"
        data-testid="calendar-feedback"
      >
        {feedback !== null && (
          <Alert
            key={feedback.key}
            type={feedback.type}
            live={false}
            className="mb-3 items-start pr-2"
            data-testid={feedback.type === 'success' ? 'calendar-success' : 'calendar-error'}
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{feedback.message}</div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="-my-0.5 rounded p-0.5 opacity-70 hover:opacity-100"
                aria-label="Fechar aviso"
              >
                <X aria-hidden="true" size={16} strokeWidth={1.7} />
              </button>
            </div>
          </Alert>
        )}
      </div>

      {view === 'lista' ? (
        <DndArea>
          <DayList
            days={days}
            byDay={byDay}
            eventsByDay={eventsByDay}
            filtered={filtered}
            clearFiltersHref={clearFiltersHref}
            newPostHref={newPostHref}
            testId="calendar-list"
          />
        </DndArea>
      ) : (
        <>
          <div className="hidden md:block" data-testid="calendar-wide">
            {items.length === 0 && (
              <EmptyNote
                filtered={filtered}
                clearFiltersHref={clearFiltersHref}
                newPostHref={newPostHref}
              />
            )}
            <DndArea>
              <WideGrid view={view} days={days} byDay={byDay} eventsByDay={eventsByDay} />
            </DndArea>
          </div>
          <div className="md:hidden" data-testid="calendar-narrow">
            <DndArea>
              <CompactGrid view={view} days={days} byDay={byDay} eventsByDay={eventsByDay} />
              <DayList
                days={days}
                byDay={byDay}
                eventsByDay={eventsByDay}
                filtered={filtered}
                clearFiltersHref={clearFiltersHref}
                newPostHref={newPostHref}
                testId="calendar-narrow-list"
              />
            </DndArea>
          </div>
        </>
      )}

      <RescheduleDialog
        post={menuPost}
        onClose={() => setMenuPost(null)}
        onMoved={(result) => {
          showResult(result);
        }}
        onRefusalWithoutOpener={(message) => {
          showResult({ ok: false, message, status: 409, errors: {} });
        }}
        focusTarget={feedbackRef}
        openerRef={menuOpener}
      />
    </BoardContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Arrastar e soltar

/** O dia sob o ponteiro (ou, sem ponteiro, o que mais cobre o cartão arrastado). */
const collision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  return within.length > 0 ? within : rectIntersection(args);
};

function DndArea({ children }: { children: ReactNode }) {
  const board = useBoard();
  const id = useId();
  const sensors = useSensors(
    // 6 px de movimento antes de começar: um toque ou clique sem mover abre o menu.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const [active, setActive] = useState<BoardPost | null>(null);

  const announcements = useMemo<Announcements>(
    () => ({
      onDragStart: ({ active: item }) => {
        const post = item.data.current?.post as BoardPost | undefined;
        return post ? `Post ${postName(post)} pego. Solte num dia para reagendar.` : '';
      },
      onDragOver: ({ over }) =>
        over
          ? `Sobre ${board.dayLabel(String(over.data.current?.dayKey ?? ''))}.`
          : 'Fora dos dias.',
      onDragEnd: ({ over }) =>
        over
          ? `Solto em ${board.dayLabel(String(over.data.current?.dayKey ?? ''))}.`
          : 'Solto fora dos dias: a data não mudou.',
      onDragCancel: () => 'Arraste cancelado: a data não mudou.',
    }),
    [board],
  );

  function onDragStart(event: DragStartEvent) {
    setActive((event.active.data.current?.post as BoardPost | undefined) ?? null);
  }

  function onDragEnd(event: DragEndEvent) {
    setActive(null);
    board.dragEnded();
    const post = event.active.data.current?.post as BoardPost | undefined;
    const dayKey = event.over?.data.current?.dayKey;
    if (post !== undefined && typeof dayKey === 'string') {
      board.move(post, dayKey);
    }
  }

  return (
    <DndContext
      id={id}
      sensors={sensors}
      collisionDetection={collision}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            'Para reagendar, pressione Enter ou Espaço e escolha o dia. Com o mouse ou o dedo, arraste até outro dia.',
        },
      }}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setActive(null);
        board.dragEnded();
      }}
    >
      {children}
      <DragOverlay dropAnimation={null}>
        {active === null ? null : (
          <div
            className={cn(
              'max-w-56 truncate rounded px-2 py-1 text-xs shadow-lg ring-1 ring-inset',
              active.statusClasses,
            )}
          >
            {active.timeLabel} {active.chipText}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function useDropDay(prefix: string, dayKey: string) {
  return useDroppable({ id: `${prefix}:${dayKey}`, data: { dayKey } });
}

/** O puxador: arrastar muda o dia; clique, Enter ou Espaço abre o menu "Reagendar". */
function MoveHandle({
  post,
  prefix,
  className,
}: {
  post: BoardPost;
  prefix: string;
  className?: string;
}) {
  const board = useBoard();
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, isDragging } = useDraggable({
    id: `${prefix}:${post.ulid}`,
    data: { post },
    disabled: post.moving === true,
    attributes: { roleDescription: 'botão arrastável' },
  });
  return (
    <button
      type="button"
      ref={(node) => {
        setNodeRef(node);
        setActivatorNodeRef(node);
      }}
      {...attributes}
      {...listeners}
      data-move-handle={post.ulid}
      aria-label={`Reagendar ${postName(post)}`}
      title="Arraste para outro dia, ou clique para escolher o dia"
      disabled={post.moving === true}
      onClick={() => {
        if (!board.clickIsDragTail()) {
          board.openMenu(post);
        }
      }}
      className={cn(
        'flex shrink-0 cursor-grab touch-none items-center justify-center rounded text-current/80 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600 active:cursor-grabbing disabled:cursor-wait dark:hover:bg-white/10',
        isDragging && 'opacity-40',
        className,
      )}
    >
      <GripVertical aria-hidden="true" size={14} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Desktop: grade de 7 colunas (Mês e Semana)

function WideGrid({
  view,
  days,
  byDay,
  eventsByDay,
}: {
  view: BoardView;
  days: readonly CalendarDayCell[];
  byDay: Map<string, BoardPost[]>;
  eventsByDay: Map<string, CalendarEventItem[]>;
}) {
  return (
    <div>
      <div
        aria-hidden="true"
        className="grid grid-cols-7 gap-px rounded-t-lg bg-slate-200 text-center text-xs font-medium dark:bg-slate-800"
      >
        {WEEKDAY_HEADERS.map((weekday) => (
          <div key={weekday} className="bg-slate-50 py-2 dark:bg-slate-900">
            {weekday}
          </div>
        ))}
      </div>
      <ol className="grid grid-cols-7 gap-px overflow-hidden rounded-b-lg bg-slate-200 dark:bg-slate-800">
        {days.map((day) => (
          <WideDay
            key={day.key}
            day={day}
            posts={byDay.get(day.key) ?? []}
            events={eventsByDay.get(day.key) ?? []}
            tall={view === 'semana'}
          />
        ))}
      </ol>
    </div>
  );
}

function WideDay({
  day,
  posts,
  events,
  tall,
}: {
  day: CalendarDayCell;
  posts: readonly BoardPost[];
  events: readonly CalendarEventItem[];
  tall: boolean;
}) {
  const { setNodeRef, isOver } = useDropDay('wide', day.key);
  return (
    <li
      ref={setNodeRef}
      data-day={day.key}
      className={cn(
        'min-w-0 p-1.5',
        tall ? 'min-h-48' : 'min-h-28',
        day.outsideMonth ? 'bg-slate-50 dark:bg-slate-950' : 'bg-white dark:bg-slate-900',
        isOver && 'bg-brand-50 ring-2 ring-brand-500 ring-inset dark:bg-brand-950',
      )}
    >
      <p
        className={cn(
          'mb-1 text-right text-[11px]',
          // Dia de fora do mês: a diferença fica no fundo (`bg-slate-50`); o número continua com
          // contraste de 4,5:1 (era `slate-400` sobre `slate-50`, 2,5:1, num dia que aceita
          // soltar e mostra posts).
          day.isToday
            ? 'font-bold text-brand-600 dark:text-brand-400'
            : day.outsideMonth
              ? 'text-slate-600 dark:text-slate-400'
              : 'text-slate-700 dark:text-slate-300',
        )}
      >
        <span aria-hidden="true">{day.dayNumber}</span>
        <span className="sr-only">
          {day.accessibleLabel}
          {day.isToday ? ' (hoje)' : ''}
        </span>
      </p>
      {(posts.length > 0 || events.length > 0) && (
        <ul className="space-y-1">
          {events.map((event) => (
            <EventChip key={event.ulid} event={event} />
          ))}
          {posts.map((post) => (
            <PostChip key={post.ulid} post={post} />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Evento no Mês e na Semana: borda tracejada (os posts têm borda contínua),
 * o ícone de calendário, a hora (ou nada, no dia inteiro) e o título cortado;
 * o tipo e, na visão agregada, o cliente também em texto para o leitor de
 * tela. O link é `relative`, como o do post: o texto `sr-only` (absoluto)
 * fica preso a ele e não alarga a página na coluna do domingo.
 */
function EventChip({ event }: { event: CalendarEventItem }) {
  const board = useBoard();
  const time = event.timeLabel === 'Dia inteiro' ? '' : `${event.timeLabel.slice(0, 5)} `;
  return (
    <li
      data-event={event.ulid}
      className={cn(
        'flex min-w-0 rounded border border-dashed text-[11px] leading-4',
        event.typeClasses,
        'border-current/40 ring-0',
      )}
    >
      <Link
        href={event.href}
        prefetch={false}
        title={`${event.timeLabel} — ${event.typeLabel}${board.aggregated ? ` — ${event.clientName}` : ''}`}
        className="relative flex min-w-0 flex-1 items-center gap-1 px-1.5 py-1"
      >
        <CalendarDays aria-hidden="true" size={12} className="shrink-0" />
        <span className="min-w-0 truncate">
          {time}
          {event.chipText}
        </span>
        <span className="sr-only">
          {`, evento: ${event.typeLabel}${event.timeLabel === 'Dia inteiro' ? ', dia inteiro' : ''}`}
          {board.aggregated ? `, ${event.clientName}` : ''}
        </span>
      </Link>
    </li>
  );
}

function PostChip({ post }: { post: BoardPost }) {
  const board = useBoard();
  return (
    <li
      data-post={post.ulid}
      // Linha de 16 px + `py-1` no link: o chip tem 24 px de altura, a do puxador.
      className={cn(
        'flex min-w-0 items-stretch rounded text-[11px] leading-4 ring-1 ring-inset',
        post.statusClasses,
        post.moving && 'opacity-60',
      )}
    >
      {/* Alvo de 24 × 24 px (WCAG 2.5.8): com 16 px de largura e encostado no link do chip,
          nem a exceção do espaçamento valia. */}
      {post.movable && <MoveHandle post={post} prefix="wide" className="min-h-6 w-6" />}
      <Link
        href={post.href}
        prefetch={false}
        title={`${post.dateTimeLabel} — ${post.statusLabel}${board.aggregated ? ` — ${post.clientName}` : ''}`}
        // `relative`: o texto só para o leitor de tela (`sr-only`, absoluto) fica preso ao link
        // cortado; sem isso ele ficava depois do texto cortado e, no domingo (a coluna da
        // borda), alargava a página.
        className={cn(
          'relative block min-w-0 flex-1 truncate py-1 pr-1.5',
          post.movable ? 'pl-0.5' : 'pl-1.5',
        )}
      >
        {post.timeLabel} {post.chipText}
        <span className="sr-only">
          {`, ${post.statusLabel}`}
          {board.aggregated ? `, ${post.clientName}` : ''}
          {post.moving ? ' (movendo…)' : ''}
        </span>
      </Link>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Celular: grade compacta (Mês e Semana)

function CompactGrid({
  view,
  days,
  byDay,
  eventsByDay,
}: {
  view: BoardView;
  days: readonly CalendarDayCell[];
  byDay: Map<string, BoardPost[]>;
  eventsByDay: Map<string, CalendarEventItem[]>;
}) {
  return (
    <div className="card mb-4 p-2" data-testid="calendar-compact">
      <div
        aria-hidden="true"
        className="grid grid-cols-7 text-center text-[10px] font-medium text-slate-500 dark:text-slate-400"
      >
        {WEEKDAY_HEADERS.map((weekday) => (
          <div key={weekday} className="py-1">
            {weekday}
          </div>
        ))}
      </div>
      <ol className="grid grid-cols-7 gap-0.5">
        {days.map((day) => (
          <CompactDay
            key={day.key}
            day={day}
            posts={byDay.get(day.key) ?? []}
            eventCount={eventsByDay.get(day.key)?.length ?? 0}
            tall={view === 'semana'}
          />
        ))}
      </ol>
    </div>
  );
}

function CompactDay({
  day,
  posts,
  eventCount,
  tall,
}: {
  day: CalendarDayCell;
  posts: readonly BoardPost[];
  eventCount: number;
  tall: boolean;
}) {
  const { setNodeRef, isOver } = useDropDay('compact', day.key);
  const count = posts.length;
  const label = `${day.accessibleLabel}${day.isToday ? ' (hoje)' : ''}: ${
    count === 0 ? 'nenhum post' : count === 1 ? '1 post' : `${count} posts`
  }${eventCount === 0 ? '' : eventCount === 1 ? ', 1 evento' : `, ${eventCount} eventos`}`;
  const content = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'text-xs',
          day.isToday
            ? 'font-bold text-brand-600 dark:text-brand-400'
            : day.outsideMonth
              ? 'text-slate-600 dark:text-slate-400'
              : 'text-slate-700 dark:text-slate-200',
        )}
      >
        {day.dayNumber}
      </span>
      <span aria-hidden="true" className="flex flex-wrap justify-center gap-0.5">
        {posts.slice(0, 3).map((post) => (
          // O ponto é sólido, na cor do texto do selo do status, nos dois temas: o
          // `dark:bg-current` tira o `dark:bg-*-500/10` do selo (outra variante, que o
          // `bg-current` sozinho não substitui), que no escuro deixava o ponto com 10% da cor
          // e quase invisível sobre o fundo do dia (WCAG 1.4.11).
          <span
            key={post.ulid}
            data-dot={post.ulid}
            className={cn(
              'size-1.5 rounded-full',
              post.statusClasses,
              'bg-current ring-0 dark:bg-current',
            )}
          />
        ))}
        {count > 3 && <span className="text-[9px] leading-none">+{count - 3}</span>}
        {/* Evento: um anel (sem preenchimento), para não se confundir com o ponto do post. */}
        {eventCount > 0 && (
          <span
            data-event-dot={day.key}
            className="size-1.5 rounded-full ring-1 ring-slate-700 dark:ring-slate-200"
          />
        )}
      </span>
    </>
  );
  const classes = cn(
    'flex min-w-0 flex-col items-center gap-0.5 rounded-md py-1',
    tall ? 'min-h-14' : 'min-h-11',
    day.outsideMonth && 'bg-slate-50 dark:bg-slate-950',
    isOver && 'bg-brand-50 ring-2 ring-brand-500 ring-inset dark:bg-brand-950',
  );
  return (
    <li ref={setNodeRef} data-day={day.key} className="min-w-0">
      {count + eventCount > 0 ? (
        <a
          href={`#dia-${day.key}`}
          className={cn(
            classes,
            'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
          )}
          aria-label={label}
        >
          {content}
        </a>
      ) : (
        <div className={classes} role="img" aria-label={label}>
          {content}
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Lista (visão Lista e a lista do período no celular)

function EmptyNote({
  filtered,
  clearFiltersHref,
  newPostHref,
}: {
  filtered: boolean;
  clearFiltersHref: string;
  newPostHref: string | null;
}) {
  return filtered ? (
    <EmptyState
      className="card mb-3 py-6"
      title="Nenhum post com estes filtros neste período"
      action={{
        label: 'Limpar filtros',
        href: clearFiltersHref,
        focusAfterNavigation: CLEAR_FILTERS_FOCUS_ID,
      }}
    >
      Tire os filtros, ou use as setas para navegar.
    </EmptyState>
  ) : (
    <EmptyState
      className="card mb-3 py-6"
      title="Nenhum post neste período"
      action={newPostHref === null ? undefined : { label: 'Novo post', href: newPostHref }}
    >
      Use as setas para navegar, ou crie um post para o calendário começar a encher.
    </EmptyState>
  );
}

function DayList({
  days,
  byDay,
  eventsByDay,
  filtered,
  clearFiltersHref,
  newPostHref,
  testId,
}: {
  days: readonly CalendarDayCell[];
  byDay: Map<string, BoardPost[]>;
  eventsByDay: Map<string, CalendarEventItem[]>;
  filtered: boolean;
  clearFiltersHref: string;
  newPostHref: string | null;
  testId: string;
}) {
  const hasPosts = days.some((day) => (byDay.get(day.key)?.length ?? 0) > 0);
  // Dias com post ou evento; sem nenhum post no período, o aviso vem antes (os eventos seguem).
  const withEntries = days.filter(
    (day) => (byDay.get(day.key)?.length ?? 0) + (eventsByDay.get(day.key)?.length ?? 0) > 0,
  );
  return (
    <div data-testid={testId} className="space-y-4">
      {!hasPosts && (
        <EmptyNote
          filtered={filtered}
          clearFiltersHref={clearFiltersHref}
          newPostHref={newPostHref}
        />
      )}
      {withEntries.map((day) => (
        <ListDay
          key={day.key}
          day={day}
          posts={byDay.get(day.key) ?? []}
          events={eventsByDay.get(day.key) ?? []}
        />
      ))}
    </div>
  );
}

function ListDay({
  day,
  posts,
  events,
}: {
  day: CalendarDayCell;
  posts: readonly BoardPost[];
  events: readonly CalendarEventItem[];
}) {
  const { setNodeRef, isOver } = useDropDay('list', day.key);
  const headingId = `dia-${day.key}-titulo`;
  return (
    <section
      ref={setNodeRef}
      id={`dia-${day.key}`}
      aria-labelledby={headingId}
      data-day={day.key}
      className={cn('scroll-mt-20 rounded-xl', isOver && 'ring-2 ring-brand-500')}
    >
      <h3
        id={headingId}
        className={cn(
          'mb-2 text-xs font-semibold tracking-wide uppercase',
          day.isToday ? 'text-brand-600 dark:text-brand-400' : 'text-slate-500 dark:text-slate-400',
        )}
      >
        {day.heading}
        {day.isToday && <span className="sr-only"> (hoje)</span>}
      </h3>
      <ul className="card divide-y divide-slate-100 dark:divide-slate-800">
        {events.map((event) => (
          <ListEventRow key={event.ulid} event={event} />
        ))}
        {posts.map((post) => (
          <ListRow key={post.ulid} post={post} />
        ))}
      </ul>
    </section>
  );
}

function ListEventRow({ event }: { event: CalendarEventItem }) {
  const board = useBoard();
  return (
    <li data-event={event.ulid} className="flex min-w-0 items-center gap-3 p-3">
      <span
        aria-hidden="true"
        className={cn(
          'flex size-12 shrink-0 items-center justify-center rounded border border-dashed border-current/40',
          event.typeClasses,
          'ring-0',
        )}
      >
        <CalendarDays size={20} strokeWidth={1.7} />
      </span>
      {/* Título, local e cliente são dado do usuário: quebram em vez de alargar a tela. */}
      <Link href={event.href} prefetch={false} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {board.aggregated && (
          <span className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            {event.clientName}
          </span>
        )}
        <span className="block text-sm font-medium">{event.listText}</span>
        <span className="block text-xs text-slate-500 dark:text-slate-400">
          {event.timeLabel}
          {event.location !== null ? ` · ${event.location}` : ''}
        </span>
      </Link>
      <Badge classes={event.typeClasses} className="shrink-0">
        {event.typeLabel}
      </Badge>
    </li>
  );
}

function ListRow({ post }: { post: BoardPost }) {
  const board = useBoard();
  return (
    <li
      data-post={post.ulid}
      className={cn('flex min-w-0 items-center gap-3 p-3', post.moving && 'opacity-60')}
    >
      <span className="size-12 shrink-0 overflow-hidden rounded bg-slate-100 dark:bg-slate-800">
        <CalendarThumb thumb={post.thumb} compact />
      </span>
      <Link href={post.href} prefetch={false} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {board.aggregated && (
          <span className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            {post.clientName}
          </span>
        )}
        <span className="block text-sm font-medium">{post.listText}</span>
        <span className="block text-xs text-slate-500 dark:text-slate-400">
          {post.timeLabel} · {post.typeLabel} · {post.accountLabel}
          {post.moving ? ' · movendo…' : ''}
        </span>
      </Link>
      <Badge classes={post.statusClasses} className="shrink-0">
        {post.statusLabel}
      </Badge>
      {post.movable && <MoveHandle post={post} prefix="list" className="size-9" />}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Menu "Reagendar": escolher o dia sem arrastar

function RescheduleDialog({
  post,
  onClose,
  onMoved,
  onRefusalWithoutOpener,
  focusTarget,
  openerRef,
}: {
  post: BoardPost | null;
  onClose: () => void;
  onMoved: (result: MoveResult) => void;
  /** A recusa repetida no alerta do calendário quando o puxador que abriu o menu sumiu. */
  onRefusalWithoutOpener: (message: string) => void;
  focusTarget: RefObject<HTMLDivElement | null>;
  openerRef: RefObject<HTMLElement | null>;
}) {
  /** Erro do campo "Novo dia" (dia inválido): marca o campo como inválido. */
  const [error, setError] = useState<string | null>(null);
  /**
   * Erro que não é do campo (sem conexão, post publicado, sem permissão): vai num alerta no
   * diálogo, sem `aria-invalid` no campo — com uma data válida, o leitor de tela anunciava
   * o campo como inválido.
   */
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const movedRef = useRef(false);
  /** A última recusa mostrada no menu (lida ao fechar, quando o puxador já não existe). */
  const refusalRef = useRef<string | null>(null);
  const fieldId = 'reagendar-dia';

  /**
   * Todo fechamento (Cancelar, Esc, fora, X e o sucesso) limpa os erros: o diálogo continua
   * montado entre uma abertura e outra, e o erro antigo aparecia no menu de outro post, com
   * o campo marcado como inválido e anunciado ao leitor de tela.
   */
  function close() {
    setError(null);
    setGeneralError(null);
    onClose();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (post === null) {
      return;
    }
    const value = String(new FormData(event.currentTarget).get('day') ?? '').trim();
    setGeneralError(null);
    refusalRef.current = null;
    if (parseDayKey(value) === null) {
      setError(CALENDAR_MESSAGES.invalidDay);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await requestMove(post.ulid, value);
      if (result.ok) {
        movedRef.current = true;
        onMoved(result);
        close();
        return;
      }
      // Recusa ou falha de rede: o menu continua aberto. A recusa do dia fica no campo; o
      // resto (conexão, 409, 403, 404), no alerta do diálogo.
      const dayError = result.errors.day?.[0];
      if (dayError !== undefined) {
        setError(dayError);
      } else {
        refusalRef.current = result.message;
        setGeneralError(result.message);
      }
    });
  }

  return (
    <DialogRoot
      open={post !== null}
      onOpenChange={(open) => {
        if (!open && !pending) {
          close();
        }
      }}
    >
      {post !== null && (
        <DialogContent
          title="Reagendar post"
          description={`${post.listText} — agendado para ${post.dateTimeLabel}.`}
          onCloseAutoFocus={(event) => {
            // O menu abre sem `DialogTrigger` (pelo puxador, que também arrasta): o foco
            // volta para quem o abriu. Depois de mover, o post (e o puxador) foi para outro
            // dia: o foco vai para o retorno, em vez de cair no <body>. Se o puxador sumiu
            // (o post foi publicado ou excluído por fora, e a tela relida pela recusa o
            // tirou), o foco vai para o alerta do calendário, que repete a recusa.
            event.preventDefault();
            const opener = openerRef.current;
            const refusal = refusalRef.current;
            openerRef.current = null;
            refusalRef.current = null;
            if (movedRef.current) {
              movedRef.current = false;
              focusTarget.current?.focus();
            } else if (opener?.isConnected) {
              opener.focus();
            } else {
              if (refusal !== null) {
                onRefusalWithoutOpener(refusal);
              }
              focusTarget.current?.focus();
            }
          }}
        >
          <form onSubmit={submit} className="mt-4 space-y-4" noValidate>
            {/* Região viva montada com o menu: a recusa que chega depois é anunciada (o
                alerta que entrava no DOM já com o texto podia passar em silêncio). O foco
                fica em quem enviou: o botão, que continua focável enquanto envia, ou o campo. */}
            <div aria-live="polite" aria-atomic="true" data-testid="reschedule-error-region">
              {generalError !== null && (
                <Alert type="error" live={false} data-testid="reschedule-error">
                  {generalError}
                </Alert>
              )}
            </div>
            <div>
              <Label htmlFor={fieldId}>Novo dia</Label>
              <Input
                id={fieldId}
                name="day"
                type="date"
                required
                min="1900-01-01"
                max="9998-12-31"
                defaultValue={post.dayKey}
                aria-invalid={error !== null || undefined}
                aria-describedby={`${fieldId}-dica${error === null ? '' : ` ${errorId(fieldId)}`}`}
              />
              <p id={`${fieldId}-dica`} className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                O horário continua {post.timeLabel} ({post.timeZoneLabel}).
              </p>
              <FieldError id={fieldId} messages={error === null ? undefined : [error]} />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={close} disabled={pending}>
                Cancelar
              </Button>
              <Button type="submit" pending={pending} pendingLabel="Movendo…">
                Mover para este dia
              </Button>
            </div>
          </form>
        </DialogContent>
      )}
    </DialogRoot>
  );
}
