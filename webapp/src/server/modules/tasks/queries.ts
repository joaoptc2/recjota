import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { taskPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clients, clientUser, tasks, users } from '@/server/db/schema';
import { memoizePerRequestByQuery } from '@/server/lib/request-memo';
import {
  byName,
  type ClientOption,
  displayTimezone,
  findClientByUlid,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { TaskPriority, TaskStatus, UserType } from '@/shared/enums';
import { timezoneLabel } from '@/shared/rules/datetime';
import { isTaskOverdue, TASK_COLUMNS, taskDueLabel, taskMetaLine } from '@/shared/rules/tasks';
import { parseMineParam } from '@/shared/schemas/tasks';
import {
  type TaskAssigneeOption,
  type TaskCard,
  type TaskColumn,
  type TaskPriorityOption,
  tasksHref,
} from '@/shared/tasks-view';

/**
 * Leitura do quadro de tarefas (`TaskBoard` + `TaskController` do Laravel,
 * POSTS-106, POSTS-107, POSTS-196 a POSTS-199, TELAS-148, TELAS-149).
 *
 * - `viewAny` de Task (`tasks.view`) para abrir; o `?cliente=` pelo seletor
 *   das telas com "Todos os clientes" (`optional`: sem cliente ou malformado
 *   → todos; cliente que o usuário não alcança → 403; inexistente → 404).
 *   Com um cliente só, o quadro abre nele (como o calendário; no Laravel,
 *   sem seletor, ficava na visão agregada e sem "Nova tarefa", POSTS-240).
 * - Toda consulta passa pelo `tenantScope` (POSTS-161, POSTS-289): a visão
 *   agregada junta só os clientes que o usuário alcança, sem os arquivados.
 * - "Só as minhas" (`?mine=1`): `assignee_id` = quem está vendo (não inclui
 *   as que a pessoa criou para outra, POSTS-328).
 * - Ordem: prazo crescente, sem prazo por último, id como desempate
 *   (POSTS-253, POSTS-348); prazo no fuso do cliente de cada tarefa.
 */

export interface TaskBoardPage {
  client: { ulid: string; name: string } | null;
  clientOptions: ClientOption[];
  /** O usuário alcança todos os clientes (owner/admin): muda o estado vazio sem clientes. */
  seesEveryClient: boolean;
  mine: boolean;
  columns: TaskColumn[];
  total: number;
  /** "Nova tarefa": cliente escolhido e `tasks.manage` nele. */
  canCreate: boolean;
  /** Sem "Nova tarefa": o que fazer (escolher o cliente) ou por quê (o papel não cria). */
  createHint: string | null;
  assignees: TaskAssigneeOption[];
  priorities: TaskPriorityOption[];
  /** Fuso do cliente escolhido (o prazo do formulário é digitado nele). */
  timeZoneLabel: string | null;
  hrefs: { all: string; mine: string };
  /** O que o seletor de cliente mantém ao trocar ("Só as minhas"). */
  clientSelectorKeep: Record<string, string>;
}

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/**
 * Responsáveis possíveis numa tarefa do cliente (POSTS-107, POSTS-328):
 * usuários da agência ligados ao cliente por `client_user`, por nome (ICU,
 * sem diferenciar maiúsculas nem acentos, como a collation do MySQL) com o id
 * como desempate. Owner e admin sem vínculo explícito não aparecem, como no
 * Laravel. Diferença: contas desativadas e excluídas ficam de fora (no
 * Laravel apareciam e podiam receber tarefa).
 */
export async function taskAssignees(
  clientId: number,
  db: DbOrTx = getDb(),
): Promise<Array<TaskAssigneeOption & { id: number }>> {
  return db
    .select({ id: users.id, ulid: users.ulid, name: users.name })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(
      and(
        eq(clientUser.clientId, clientId),
        eq(users.type, UserType.Agency),
        eq(users.isActive, true),
        isNull(users.deletedAt),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}

/**
 * `/painel/tarefas`: o quadro inteiro, já no fuso de cada cliente. `now`
 * entra de fora para os testes não dependerem da data do dia.
 */
export async function getTaskBoard(
  ctx: RequestContext,
  params: Readonly<Record<string, string | string[] | undefined>>,
  now: Date = new Date(),
): Promise<TaskBoardPage> {
  assertCan(ctx, taskPolicy, 'viewAny');
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
  const mine = parseMineParam(params.mine);
  const db = getDb();
  const chosen =
    selection.selected ?? (selection.options.length === 1 ? (selection.options[0] ?? null) : null);
  const client = chosen === null ? null : await findClientByUlid(chosen.ulid, db);

  const hasClients = selection.options.length > 0;
  const rows = hasClients
    ? await db
        .select({
          id: tasks.id,
          ulid: tasks.ulid,
          clientId: tasks.clientId,
          title: tasks.title,
          status: tasks.status,
          dueAt: tasks.dueAt,
          clientName: clients.name,
          clientTimezone: clients.timezone,
          assigneeName: users.name,
        })
        .from(tasks)
        .innerJoin(clients, eq(clients.id, tasks.clientId))
        .leftJoin(users, and(eq(users.id, tasks.assigneeId), isNull(users.deletedAt)))
        .where(
          and(
            tenantScope(ctx, tasks.clientId),
            isNull(tasks.deletedAt),
            isNull(clients.deletedAt),
            client === null ? undefined : eq(tasks.clientId, client.id),
            mine ? (ctx.user === null ? sql`false` : eq(tasks.assigneeId, ctx.user.id)) : undefined,
          ),
        )
        .orderBy(sql`${tasks.dueAt} asc nulls last`, asc(tasks.id))
    : [];

  const cards = rows.map((row): TaskCard => {
    const overdue = isTaskOverdue(row, now);
    return {
      ulid: row.ulid,
      title: row.title,
      status: row.status,
      metaLine: taskMetaLine(row.clientName, row.assigneeName),
      dueLabel:
        row.dueAt === null
          ? null
          : taskDueLabel(row.dueAt, displayTimezone(row.clientTimezone), overdue),
      overdue,
      movable: can(ctx, taskPolicy, 'update', { clientId: row.clientId }),
    };
  });
  const columns = TASK_COLUMNS.map((status) => ({
    status,
    label: TaskStatus.label(status),
    tasks: cards.filter((card) => card.status === status),
  }));

  const canCreate =
    client !== null &&
    can(ctx, taskPolicy, 'create') &&
    can(ctx, taskPolicy, 'update', { clientId: client.id });
  const assignees = canCreate && client !== null ? await taskAssignees(client.id, db) : [];

  return {
    client: client === null ? null : { ulid: client.ulid, name: client.name },
    clientOptions: selection.options,
    seesEveryClient: ctx.system === true || ctx.accessibleClientIds === 'all',
    mine,
    columns,
    total: cards.length,
    canCreate,
    createHint: canCreate
      ? null
      : !can(ctx, taskPolicy, 'create')
        ? 'Seu papel acompanha as tarefas, mas não cria nem move.'
        : client === null
          ? 'Para criar uma tarefa, escolha o cliente no seletor acima.'
          : null,
    assignees: assignees.map(({ ulid, name }) => ({ ulid, name })),
    priorities: TaskPriority.values.map((value) => ({ value, label: TaskPriority.label(value) })),
    timeZoneLabel: client === null ? null : timezoneLabel(displayTimezone(client.timezone)),
    hrefs: {
      all: tasksHref({ cliente: client?.ulid ?? null }),
      mine: tasksHref({ cliente: client?.ulid ?? null, mine: true }),
    },
    clientSelectorKeep: mine ? { mine: '1' } : {},
  };
}

/** O quadro de tarefas uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadTaskBoard = memoizePerRequestByQuery((ctx, query) => getTaskBoard(ctx, query));
