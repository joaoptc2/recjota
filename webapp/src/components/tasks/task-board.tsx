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
import { GripVertical, X } from 'lucide-react';
import Link from 'next/link';
import {
  createContext,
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
import { moverTarefa } from '@/app/_actions/tasks';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { DialogContent, DialogRoot } from '@/components/ui/dialog';
import { Alert, EmptyState } from '@/components/ui/display';
import { isFocusUnclaimed } from '@/components/ui/form-keyboard';
import { TaskStatus } from '@/shared/enums/task-status';
import { TASK_MESSAGES } from '@/shared/rules/tasks';
import type {
  TaskAssigneeOption,
  TaskCard,
  TaskColumn,
  TaskMoveData,
  TaskPriorityOption,
} from '@/shared/tasks-view';
import { TaskCreateForm } from './task-create-form';

/**
 * Quadro de tarefas (`TaskBoard` do Laravel, POSTS-105 a POSTS-109,
 * POSTS-196 a POSTS-199, TELAS-148, TELAS-149) com o mover por arrastar e
 * soltar (`@dnd-kit/core`) e pelo menu "Mover" (Adaptações para a VPS, item 3).
 *
 * - 4 colunas lado a lado a partir de 768 px, empilhadas abaixo; cada uma
 *   com o rótulo e a contagem; coluna sem tarefas mostra "vazio".
 * - Quem pode mover (`tasks.manage` no cliente da tarefa) vê o puxador ("⠿")
 *   em cada cartão: arrastá-lo (mouse, caneta ou dedo: só o puxador tem
 *   `touch-action: none`, o resto do cartão rola a página no celular) e
 *   soltar noutra coluna muda a situação. Clicar (ou Enter/Espaço) no mesmo
 *   puxador abre o menu "Mover tarefa", com um botão por coluna: a
 *   alternativa de teclado, de leitor de tela e de quem prefere tocar (no
 *   Laravel só havia arrastar HTML5, sem alternativa e sem toque, POSTS-345,
 *   TELAS-228).
 * - A tarefa vai para a coluna nova na hora (`useOptimistic`, "movendo…") e
 *   a resposta do servidor (que relê a tela com `refresh()`) confirma ou
 *   desfaz. O retorno — mover e criar — fica num alerta acima do quadro:
 *   verde no sucesso, vermelho na recusa (no Laravel nada aparecia,
 *   TELAS-428), com "Fechar aviso".
 */

type BoardTask = TaskCard & { moving?: boolean };
type MoveResult =
  | { ok: true; message?: string; data?: TaskMoveData }
  | { ok: false; message: string; status: number; errors: Record<string, string[]> };

/**
 * Chama a Server Action sem deixar a falha de comunicação derrubar a tela (o
 * `fetch` da Server Action rejeita quando a conexão cai; o 502 do proxy no
 * deploy chega como resposta inesperada): vira uma recusa com o aviso (status
 * 0: não se sabe se o servidor recebeu o pedido).
 */
function requestMove(taskUlid: string, status: TaskStatus): Promise<MoveResult> {
  return callActionSafely<MoveResult>(() => moverTarefa(taskUlid, status), TASK_MESSAGES.offline);
}

interface BoardApi {
  move(task: BoardTask, status: TaskStatus): void;
  openMenu(task: BoardTask): void;
  /** Um clique logo depois de soltar (o mesmo gesto) não abre o menu. */
  clickIsDragTail(): boolean;
  dragEnded(): void;
}

const BoardContext = createContext<BoardApi | null>(null);

function useBoard(): BoardApi {
  const api = useContext(BoardContext);
  if (api === null) {
    throw new Error('Componente do quadro fora do <TaskBoard>.');
  }
  return api;
}

interface Feedback {
  type: 'success' | 'error';
  message: string;
  key: number;
}

export interface TaskBoardProps {
  columns: readonly TaskColumn[];
  mine: boolean;
  hrefs: { all: string; mine: string };
  /** "Nova tarefa" (cliente escolhido e `tasks.manage` nele). */
  create: {
    clientUlid: string;
    clientName: string;
    assignees: readonly TaskAssigneeOption[];
    priorities: readonly TaskPriorityOption[];
    timeZoneLabel: string;
  } | null;
  /** Sem "Nova tarefa": por quê (escolher um cliente, ou o papel não cria). */
  createHint: string | null;
  /**
   * O estado da tela (cliente e filtro): trocar recomeça o quadro, o retorno e
   * o formulário. A `key` fica só nessa parte: o filtro "Todas as
   * tarefas"/"Só as minhas" e o "Nova tarefa" continuam montados, e o link
   * escolhido pelo teclado fica com o foco (antes o quadro inteiro era
   * recriado e o foco caía no `<body>`, B-24; como a fila, D2-R1).
   */
  stateKey: string;
}

export function TaskBoard({ columns, mine, hrefs, create, createHint, stateKey }: TaskBoardProps) {
  const [formOpen, setFormOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // Outro cliente ou filtro: o formulário da tela anterior fecha (o quadro recomeça).
  const [formFor, setFormFor] = useState(stateKey);
  if (formFor !== stateKey) {
    setFormFor(stateKey);
    setFormOpen(false);
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Filtro das tarefas" className="flex flex-wrap gap-1">
          <FilterLink href={hrefs.all} current={!mine}>
            Todas as tarefas
          </FilterLink>
          <FilterLink href={hrefs.mine} current={mine}>
            Só as minhas
          </FilterLink>
        </nav>
        {create !== null && (
          <Button
            ref={toggleRef}
            variant={formOpen ? 'secondary' : 'primary'}
            className="py-2"
            aria-expanded={formOpen}
            aria-controls="nova-tarefa"
            onClick={() => setFormOpen((open) => !open)}
          >
            {formOpen ? 'Cancelar' : 'Nova tarefa'}
          </Button>
        )}
      </div>
      <TaskBoardBody
        key={stateKey}
        columns={columns}
        mine={mine}
        create={create}
        createHint={createHint}
        formOpen={formOpen}
        onFormClose={() => setFormOpen(false)}
        toggleRef={toggleRef}
      />
    </>
  );
}

/** O quadro em si, com o retorno e o formulário: recriado a cada cliente ou filtro. */
function TaskBoardBody({
  columns,
  mine,
  create,
  createHint,
  formOpen,
  onFormClose,
  toggleRef,
}: Pick<TaskBoardProps, 'columns' | 'mine' | 'create' | 'createHint'> & {
  formOpen: boolean;
  onFormClose: () => void;
  toggleRef: RefObject<HTMLButtonElement | null>;
}) {
  const initial = useMemo(() => columns.flatMap((column) => column.tasks), [columns]);
  const [items, applyMove] = useOptimistic<BoardTask[], { ulid: string; status: TaskStatus }>(
    initial as BoardTask[],
    (state, move) =>
      state.map((task) =>
        task.ulid === move.ulid ? { ...task, status: move.status, moving: true } : task,
      ),
  );
  const [, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [menuTask, setMenuTask] = useState<BoardTask | null>(null);
  const [priority, setPriority] = useState<string>('normal');
  const menuOpener = useRef<HTMLElement | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const counter = useRef(0);
  /**
   * O clique que fecha um arrastar (soltar sobre o próprio puxador) não abre o menu. Esse
   * clique sai na mesma tarefa do navegador que o `pointerup`, antes de qualquer timer: a
   * marca vale só até o próximo `setTimeout(0)`, e um clique de verdade logo depois de soltar
   * (o teclado, outro toque) abre o menu.
   */
  const dragTail = useRef(false);
  /** Foco depois de um arrastar: só quando se perdeu (o cartão foi montado noutra coluna). */
  const focusPending = useRef<null | 'now' | 'after-refresh'>(null);

  const showResult = useCallback((result: { ok: boolean; message?: string }) => {
    counter.current += 1;
    setFeedback({
      type: result.ok ? 'success' : 'error',
      message: result.message ?? '',
      key: counter.current,
    });
  }, []);

  const move = useCallback(
    (task: BoardTask, status: TaskStatus) => {
      startTransition(async () => {
        applyMove({ ulid: task.ulid, status });
        const result = await requestMove(task.ulid, status);
        focusPending.current = result.ok || result.status === 404 ? 'after-refresh' : 'now';
        showResult(result);
      });
    },
    [applyMove, showResult],
  );

  const api = useMemo<BoardApi>(
    () => ({
      move,
      openMenu: (task) => {
        menuOpener.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setMenuTask(task);
      },
      clickIsDragTail: () => dragTail.current,
      dragEnded: () => {
        dragTail.current = true;
        setTimeout(() => {
          dragTail.current = false;
        }, 0);
      },
    }),
    [move],
  );

  useEffect(() => {
    if (feedback !== null) {
      feedbackRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [feedback]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: roda de novo quando a tela relida (`columns`) chega depois do retorno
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
  }, [feedback, columns]);

  const byStatus = useMemo(() => {
    const map = new Map<TaskStatus, BoardTask[]>(TaskStatus.values.map((status) => [status, []]));
    for (const task of items) {
      map.get(task.status)?.push(task);
    }
    return map;
  }, [items]);

  return (
    <BoardContext.Provider value={api}>
      {create === null && createHint !== null && (
        <p
          className="mt-2 text-sm text-slate-600 dark:text-slate-300"
          data-testid="task-create-hint"
        >
          {createHint}
        </p>
      )}

      {create !== null && formOpen && (
        <TaskCreateForm
          id="nova-tarefa"
          clientUlid={create.clientUlid}
          clientName={create.clientName}
          assignees={create.assignees}
          priorities={create.priorities}
          timeZoneLabel={create.timeZoneLabel}
          priority={priority}
          onPriorityChange={setPriority}
          onCreated={(message) => {
            onFormClose();
            showResult({ ok: true, message });
            // O formulário sumiu com o foco: volta para "Nova tarefa".
            requestAnimationFrame(() => toggleRef.current?.focus());
          }}
        />
      )}

      <div
        ref={feedbackRef}
        tabIndex={-1}
        aria-live="polite"
        className="mt-3 scroll-mt-20 scroll-mb-24 outline-none"
        data-testid="task-feedback"
      >
        {feedback !== null && (
          <Alert
            key={feedback.key}
            type={feedback.type}
            live={false}
            className="items-start pr-2"
            data-testid={feedback.type === 'success' ? 'task-success' : 'task-error'}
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

      {items.length === 0 && (
        <EmptyState
          className="card mt-3 py-6"
          title={mine ? 'Nenhuma tarefa atribuída a você' : 'Nenhuma tarefa por aqui'}
        >
          {mine
            ? 'As tarefas em que você é o responsável aparecem aqui. Veja "Todas as tarefas" para o quadro inteiro.'
            : create !== null
              ? 'Use "Nova tarefa" para criar a primeira: ela nasce em "A fazer".'
              : (createHint ?? 'Quando houver tarefas, elas aparecem nas colunas abaixo.')}
        </EmptyState>
      )}

      <BoardDnd>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-4" data-testid="task-board">
          {columns.map((column) => (
            <Column
              key={column.status}
              status={column.status}
              label={column.label}
              tasks={byStatus.get(column.status) ?? []}
            />
          ))}
        </div>
      </BoardDnd>

      <MoveDialog
        task={menuTask}
        onClose={() => setMenuTask(null)}
        onMoved={showResult}
        onRefusalWithoutOpener={(message) => showResult({ ok: false, message })}
        focusTarget={feedbackRef}
        openerRef={menuOpener}
      />
    </BoardContext.Provider>
  );
}

function FilterLink({
  href,
  current,
  children,
}: {
  href: string;
  current: boolean;
  children: string;
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      aria-current={current ? 'page' : undefined}
      className={cn(
        'rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
        current
          ? 'bg-brand-600 text-white'
          : 'bg-white text-slate-700 ring-1 ring-slate-200 ring-inset hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800',
      )}
    >
      {children}
    </Link>
  );
}

// ---------------------------------------------------------------------------
// Arrastar e soltar

/** A coluna sob o ponteiro (ou, sem ponteiro, a que mais cobre o cartão arrastado). */
const collision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  return within.length > 0 ? within : rectIntersection(args);
};

function statusLabel(value: unknown): string {
  return TaskStatus.is(value) ? TaskStatus.label(value) : '';
}

function BoardDnd({ children }: { children: ReactNode }) {
  const board = useBoard();
  const id = useId();
  const sensors = useSensors(
    // 6 px de movimento antes de começar: um toque ou clique sem mover abre o menu.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const [active, setActive] = useState<BoardTask | null>(null);

  const announcements = useMemo<Announcements>(
    () => ({
      onDragStart: ({ active: item }) => {
        const task = item.data.current?.task as BoardTask | undefined;
        return task ? `Tarefa “${task.title}” pega. Solte noutra coluna para mover.` : '';
      },
      onDragOver: ({ over }) =>
        over ? `Sobre a coluna ${statusLabel(over.data.current?.status)}.` : 'Fora das colunas.',
      onDragEnd: ({ over }) =>
        over
          ? `Solta na coluna ${statusLabel(over.data.current?.status)}.`
          : 'Solta fora das colunas: a tarefa não mudou.',
      onDragCancel: () => 'Arraste cancelado: a tarefa não mudou.',
    }),
    [],
  );

  function onDragStart(event: DragStartEvent) {
    setActive((event.active.data.current?.task as BoardTask | undefined) ?? null);
  }

  function onDragEnd(event: DragEndEvent) {
    setActive(null);
    board.dragEnded();
    const task = event.active.data.current?.task as BoardTask | undefined;
    const status = event.over?.data.current?.status;
    if (task !== undefined && TaskStatus.is(status) && status !== task.status) {
      board.move(task, status);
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
            'Para mover, pressione Enter ou Espaço e escolha a coluna. Com o mouse ou o dedo, arraste até outra coluna.',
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
          <div className="card max-w-64 truncate p-3 text-sm font-medium shadow-lg">
            {active.title}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function Column({
  status,
  label,
  tasks,
}: {
  status: TaskStatus;
  label: string;
  tasks: readonly BoardTask[];
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${status}`, data: { status } });
  const headingId = `coluna-${status}`;
  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      data-column={status}
      className={cn(
        'min-w-0 rounded-xl bg-slate-100 p-2 dark:bg-slate-800/60',
        isOver && 'ring-2 ring-brand-500 ring-inset',
      )}
    >
      {/* Maiúsculas só pelo CSS: o texto do HTML é o normal (POSTS-327). O espaço explícito
          separa o rótulo da contagem no nome da região ("A fazer 1", não "A fazer1"). */}
      <h2
        id={headingId}
        className="px-1 py-1.5 text-xs font-semibold tracking-wide text-slate-600 uppercase dark:text-slate-300"
      >
        {label}{' '}
        <span className="font-normal" data-testid={`count-${status}`}>
          {tasks.length}
        </span>
      </h2>
      {tasks.length === 0 ? (
        <p className="px-1 py-6 text-center text-xs text-slate-600 dark:text-slate-400">vazio</p>
      ) : (
        <ul className="space-y-2">
          {tasks.map((task) => (
            <TaskItem key={task.ulid} task={task} />
          ))}
        </ul>
      )}
    </section>
  );
}

function TaskItem({ task }: { task: BoardTask }) {
  return (
    <li
      data-task={task.ulid}
      className={cn('card flex min-w-0 items-start gap-1 p-2', task.moving && 'opacity-60')}
    >
      {task.movable && <MoveHandle task={task} />}
      {/* Título e nomes são dado do usuário (até 255 sem espaço): quebram em vez de alargar. */}
      <div className={cn('min-w-0 flex-1 py-1 [overflow-wrap:anywhere]', !task.movable && 'pl-1')}>
        <p className="text-sm font-medium">{task.title}</p>
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{task.metaLine}</p>
        {task.dueLabel !== null && (
          <p
            className={cn(
              'mt-1 text-xs',
              task.overdue
                ? 'font-semibold text-rose-700 dark:text-rose-400'
                : 'text-slate-600 dark:text-slate-400',
            )}
          >
            {task.dueLabel}
          </p>
        )}
        {task.moving && <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">movendo…</p>}
      </div>
    </li>
  );
}

/** O puxador: arrastar muda a coluna; clique, Enter ou Espaço abre o menu "Mover tarefa". */
function MoveHandle({ task }: { task: BoardTask }) {
  const board = useBoard();
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, isDragging } = useDraggable({
    id: `task:${task.ulid}`,
    data: { task },
    disabled: task.moving === true,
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
      data-move-task={task.ulid}
      aria-label={`Mover a tarefa “${task.title}” (agora em ${TaskStatus.label(task.status)})`}
      title="Arraste para outra coluna, ou clique para escolher a coluna"
      disabled={task.moving === true}
      onClick={() => {
        if (!board.clickIsDragTail()) {
          board.openMenu(task);
        }
      }}
      className={cn(
        'flex size-9 shrink-0 cursor-grab touch-none items-center justify-center rounded text-slate-500 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600 active:cursor-grabbing disabled:cursor-wait dark:text-slate-400 dark:hover:bg-slate-800',
        isDragging && 'opacity-40',
      )}
    >
      <GripVertical aria-hidden="true" size={16} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Menu "Mover tarefa": escolher a coluna sem arrastar

function MoveDialog({
  task,
  onClose,
  onMoved,
  onRefusalWithoutOpener,
  focusTarget,
  openerRef,
}: {
  task: BoardTask | null;
  onClose: () => void;
  onMoved: (result: MoveResult) => void;
  /** A recusa repetida no alerta do quadro quando o puxador que abriu o menu sumiu. */
  onRefusalWithoutOpener: (message: string) => void;
  focusTarget: RefObject<HTMLDivElement | null>;
  openerRef: RefObject<HTMLElement | null>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  /** A coluna escolhida (o botão que mostra "Movendo…"). */
  const [chosen, setChosen] = useState<TaskStatus | null>(null);
  const movedRef = useRef(false);
  /** A última recusa mostrada no menu (lida ao fechar, quando o puxador já não existe). */
  const refusalRef = useRef<string | null>(null);

  /** Todo fechamento limpa o erro: o diálogo fica montado entre uma abertura e outra. */
  function close() {
    setError(null);
    onClose();
  }

  function choose(status: TaskStatus) {
    if (task === null) {
      return;
    }
    setError(null);
    setChosen(status);
    refusalRef.current = null;
    startTransition(async () => {
      const result = await requestMove(task.ulid, status);
      if (result.ok) {
        movedRef.current = true;
        onMoved(result);
        close();
        return;
      }
      refusalRef.current = result.message;
      setError(result.message);
    });
  }

  return (
    <DialogRoot
      open={task !== null}
      onOpenChange={(open) => {
        if (!open && !pending) {
          close();
        }
      }}
    >
      {task !== null && (
        <DialogContent
          title="Mover tarefa"
          description={`“${task.title}” está em ${TaskStatus.label(task.status)}. Escolha a coluna de destino.`}
          onCloseAutoFocus={(event) => {
            // O menu abre sem `DialogTrigger` (pelo puxador, que também arrasta): ao fechar sem
            // mover, o foco volta para ele; depois de mover, o cartão foi para outra coluna e o
            // foco vai para o retorno, em vez de cair no <body>. Se o puxador sumiu (a tarefa
            // foi excluída por fora e a tela relida pela recusa a tirou), o foco vai para o
            // alerta do quadro, que repete a recusa.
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
          <div className="mt-4 space-y-4">
            {/* Região viva montada com o menu: a recusa que chega depois é anunciada. */}
            <div aria-live="polite" aria-atomic="true">
              {error !== null && (
                <Alert type="error" live={false} data-testid="move-task-error">
                  {error}
                </Alert>
              )}
            </div>
            <ul className="grid gap-2" aria-label="Colunas do quadro">
              {TaskStatus.values.map((status) => {
                const current = status === task.status;
                return (
                  <li key={status}>
                    {/* Durante o envio, os botões ficam indisponíveis sem largar o foco: o
                        clicado mostra "Movendo…" e continua focado (com `disabled`, o foco
                        caía no <body> e a recusa chegava sem ninguém no menu). */}
                    <Button
                      variant={current ? 'secondary' : 'primary'}
                      block
                      disabled={current || pending}
                      focusableWhenDisabled={!current}
                      pending={pending && chosen === status}
                      pendingLabel="Movendo…"
                      onClick={() => choose(status)}
                    >
                      {current
                        ? `${TaskStatus.label(status)} (coluna atual)`
                        : `Mover para ${TaskStatus.label(status)}`}
                    </Button>
                  </li>
                );
              })}
            </ul>
            <div className="flex justify-end">
              <Button variant="secondary" onClick={close} disabled={pending}>
                Cancelar
              </Button>
            </div>
          </div>
        </DialogContent>
      )}
    </DialogRoot>
  );
}
