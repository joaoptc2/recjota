import { TaskStatus } from '../enums/task-status';
import { formatIn } from './datetime';
import { limitText } from './text';

/**
 * Quadro de tarefas — código puro (servidor e navegador), com o fuso sempre
 * explícito (`../app/Livewire/Tasks/TaskBoard.php`, `../app/Models/Task.php`,
 * `../app/Actions/Tasks/{SaveTask,MoveTask}.php`).
 *
 * Diferenças do Laravel (docs/ARQUITETURA.md, seção 20): mover e criar dão
 * retorno na tela (no Laravel nada aparecia, TELAS-428), e a ordem tem o id
 * como desempate (POSTS-348).
 */

/** Colunas do quadro, na ordem do enum (POSTS-102): A fazer, Em andamento, Em revisão, Concluída. */
export const TASK_COLUMNS: readonly TaskStatus[] = TaskStatus.values;

/** Limite do título (string 255 da migration, POSTS-109). */
export const TASK_TITLE_MAX = 255;

export const TASK_MESSAGES = Object.freeze({
  titleRequired: 'Informe o título da tarefa.',
  titleTooLong: `O título pode ter no máximo ${TASK_TITLE_MAX} caracteres. Abrevie e tente de novo.`,
  dueAt: 'O prazo não é válido. Escolha a data e a hora de novo.',
  priority: 'Escolha uma prioridade da lista.',
  status: 'Escolha uma coluna do quadro.',
  client: 'Escolha o cliente da tarefa no seletor do quadro e tente de novo.',
  assignee:
    'Escolha um responsável da lista: só a equipe da agência com acesso ao cliente pode receber a tarefa.',
  taskNotFound:
    'Esta tarefa não existe mais (pode ter sido excluída). Atualize a página para ver o quadro como está agora.',
  clientArchived:
    'O cliente desta tarefa foi arquivado, e as tarefas dele não mudam mais. Atualize a página para ver o quadro como está agora.',
  /** A Server Action não respondeu: não dá para saber se o pedido chegou ao servidor. */
  offline:
    'Sem conexão com o servidor: não deu para confirmar se a tarefa mudou de coluna. Confira a conexão e atualize a página antes de tentar de novo.',
});

/**
 * Atrasada (`Task::isOverdue`, POSTS-103): com prazo, prazo no passado e não
 * concluída. Compara com o instante exato: a tarefa de hoje às 09:00 aparece
 * atrasada às 10:00 (POSTS-251).
 */
export function isTaskOverdue(
  task: { dueAt: Date | null; status: TaskStatus },
  now: Date,
): boolean {
  return (
    task.dueAt !== null && task.dueAt.getTime() < now.getTime() && task.status !== TaskStatus.Done
  );
}

/**
 * `completed_at` depois de criar ou mover (`SaveTask`, `MoveTask`, POSTS-104,
 * POSTS-105): entrar em "Concluída" mantém a data que já havia ou grava
 * agora; qualquer outra coluna limpa.
 */
export function completedAtFor(status: TaskStatus, previous: Date | null, now: Date): Date | null {
  return status === TaskStatus.Done ? (previous ?? now) : null;
}

/**
 * Ordem do quadro (POSTS-106, POSTS-253): prazo crescente, sem prazo por
 * último (`due_at is null, due_at`), e o id como desempate (POSTS-348: no
 * Laravel tarefas com o mesmo prazo não tinham ordem fixa).
 */
export function compareTasksForBoard(
  a: { dueAt: Date | null; id: number },
  b: { dueAt: Date | null; id: number },
): number {
  if (a.dueAt === null || b.dueAt === null) {
    if (a.dueAt === null && b.dueAt === null) {
      return a.id - b.id;
    }
    return a.dueAt === null ? 1 : -1;
  }
  return a.dueAt.getTime() - b.dueAt.getTime() || a.id - b.id;
}

/**
 * Linha do cartão (POSTS-199): o nome do cliente e, **só quando há
 * responsável**, " · {responsável}" (sem responsável não há texto
 * substituto).
 */
export function taskMetaLine(clientName: string, assigneeName: string | null): string {
  return assigneeName === null || assigneeName === ''
    ? clientName
    : `${clientName} · ${assigneeName}`;
}

/**
 * Prazo no cartão (POSTS-199, POSTS-251): só a data, `dd/mm/aaaa` no fuso do
 * cliente da tarefa; atrasada com o prefixo "atrasada · ".
 */
export function taskDueLabel(dueAt: Date, timeZone: string, overdue: boolean): string {
  const date = formatIn(dueAt, 'dd/MM/yyyy', timeZone);
  return overdue ? `atrasada · ${date}` : date;
}

/** Retorno de mover: "“{título, 40}” foi para Em andamento." (no Laravel, nada, TELAS-428). */
export function taskMovedMessage(title: string, status: TaskStatus): string {
  return `“${limitText(title, 40)}” foi para ${TaskStatus.label(status)}.`;
}

/** Retorno de mover para a coluna em que a tarefa já estava (nada muda). */
export function taskUnchangedMessage(title: string, status: TaskStatus): string {
  return `“${limitText(title, 40)}” já estava em ${TaskStatus.label(status)}.`;
}

/** Retorno de criar: a tarefa nasce em "A fazer" (POSTS-109). */
export function taskCreatedMessage(title: string): string {
  return `Tarefa “${limitText(title, 40)}” criada em ${TaskStatus.label(TaskStatus.Todo)}.`;
}
