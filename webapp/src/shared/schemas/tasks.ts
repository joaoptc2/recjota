import { z } from 'zod';
import { TaskPriority } from '../enums/task-priority';
import { TaskStatus } from '../enums/task-status';
import { TASK_MESSAGES, TASK_TITLE_MAX } from '../rules/tasks';
import { cleanSingleLineText } from '../rules/text';

/**
 * Formulário "Nova tarefa" e o "mover para a coluna" do quadro
 * (`TaskBoard::create`/`move`, POSTS-108, POSTS-109, POSTS-146). O cliente e
 * o responsável chegam por ULID e são conferidos no caso de uso (o cliente
 * pela policy; o responsável precisa ser da equipe da agência com acesso ao
 * cliente, POSTS-247). O prazo chega como o campo `datetime-local` o manda e
 * é convertido no fuso do cliente pelo caso de uso. Mensagens em pt-BR (no
 * Laravel, as do framework em inglês, TELAS-393).
 */

const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

/** ULID opcional ('' = nenhum); o formato é conferido no caso de uso. */
const optionalRef = z
  .string()
  .optional()
  .nullable()
  .transform((value) => {
    const trimmed = (value ?? '').trim();
    return trimmed === '' ? null : trimmed;
  });

export const TASK_FORM_FIELDS = Object.freeze({
  clientUlid: 'clientUlid',
  title: 'title',
  assignee: 'assignee',
  dueAt: 'dueAt',
  priority: 'priority',
});

export const taskFormSchema = z.object({
  clientUlid: z
    .string(TASK_MESSAGES.client)
    .trim()
    .min(1, { error: TASK_MESSAGES.client, abort: true }),
  // Uma linha: tabulação e quebra de linha viram espaço; sem NUL nem marcas de direção.
  // Só espaços → vazio → "Informe o título" (o `required` do Laravel aparava, POSTS-320).
  title: z
    .string(TASK_MESSAGES.titleRequired)
    .overwrite(cleanSingleLineText)
    .trim()
    .min(1, { error: TASK_MESSAGES.titleRequired, abort: true })
    .max(TASK_TITLE_MAX, TASK_MESSAGES.titleTooLong),
  assignee: optionalRef,
  dueAt: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim())
    .refine((value) => value === '' || LOCAL_DATETIME.test(value), TASK_MESSAGES.dueAt)
    .transform((value) => (value === '' ? null : value)),
  // Ausente vale "Normal" (o padrão do formulário, POSTS-198); valor fora do enum → mensagem
  // (no Laravel, `TaskPriority::from` lançava erro, POSTS-247).
  priority: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim() || TaskPriority.Normal)
    .pipe(z.enum(TaskPriority.values, { error: TASK_MESSAGES.priority })),
});

export type TaskFormInput = z.input<typeof taskFormSchema>;
export type TaskFormData = z.output<typeof taskFormSchema>;

/**
 * Mover a tarefa: ULID e a coluna de destino. A Server Action recebe o que o
 * navegador mandar (até um valor que não é texto); coluna fora do enum é
 * mensagem, não erro (no Laravel, `TaskStatus::from` lançava, POSTS-318).
 */
export const moveTaskSchema = z.object({
  // ULID malformado é "não encontrado" (404) no carregamento da tarefa.
  taskUlid: z.string(TASK_MESSAGES.taskNotFound),
  status: z.enum(TaskStatus.values, { error: TASK_MESSAGES.status }),
});

export type MoveTaskInput = z.input<typeof moveTaskSchema>;

/** `?mine=1` ("Só as minhas", TELAS-056): qualquer outro valor é "todas". */
export function parseMineParam(value: unknown): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw === '1' || raw === 'true';
}
