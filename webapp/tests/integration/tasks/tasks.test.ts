import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { criarTarefa, moverTarefa } from '@/app/_actions/tasks';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import type { RequestContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { clients, tasks } from '@/server/db/schema';
import { ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { createTask } from '@/server/modules/tasks/actions/create-task';
import { moveTask } from '@/server/modules/tasks/actions/move-task';
import { getTaskBoard } from '@/server/modules/tasks/queries';
import { ClientStatus, RoleName, TaskPriority, TaskStatus, UserType } from '@/shared/enums';
import { TASK_MESSAGES } from '@/shared/rules/tasks';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachUserToClient,
  createClient,
  createTask as createTaskRow,
  createUser,
  type TaskRow,
} from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh,
}));

/**
 * Quadro de tarefas (`tests/Feature/Posts/Phase2PagesTest.php`, o
 * `TenantIsolationTest` e o que o Laravel não testava): consulta do quadro
 * com isolamento entre clientes, "Só as minhas", ordem e prazo no fuso do
 * cliente; criar (`SaveTask`) e mover (`MoveTask`) com a policy, o 403 por
 * ULID de outro cliente e as recusas sem erro 500. `now` é sempre injetado.
 */

const NOW = new Date('2026-03-10T13:00:00Z');
const at = (iso: string) => new Date(iso);

async function gestorOf(name = 'Acme Café') {
  const client = await createClient({ name, timezone: 'America/Sao_Paulo' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client], name: 'Gabriel' });
  return { client, gestor, ctx: await contextFor(gestor) };
}

async function reload(task: Pick<TaskRow, 'id'>): Promise<TaskRow> {
  const [row] = await getDb().select().from(tasks).where(eq(tasks.id, task.id));
  if (row === undefined) {
    throw new Error('tarefa sumiu');
  }
  return row;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('era para falhar');
}

function board(ctx: RequestContext, params: Record<string, string> = {}) {
  return getTaskBoard(ctx, params, NOW);
}

function titlesByColumn(page: Awaited<ReturnType<typeof getTaskBoard>>) {
  return Object.fromEntries(
    page.columns.map((column) => [column.status, column.tasks.map((task) => task.title)]),
  );
}

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  refresh.mockClear();
});

describe('quadro (POSTS-106, POSTS-199, POSTS-253, TELAS-149)', () => {
  it('4 colunas, prazo crescente com os sem prazo no fim (id desempata), cartão com cliente, responsável e prazo no fuso', async () => {
    const { client, gestor, ctx } = await gestorOf();
    const due = (iso: string) => ({ clientId: client.id, dueAt: at(iso) });
    await createTaskRow({ ...due('2026-03-12T15:00:00Z'), title: 'Segunda' });
    await createTaskRow({ clientId: client.id, dueAt: null, title: 'Sem prazo A' });
    await createTaskRow({
      ...due('2026-03-11T15:00:00Z'),
      title: 'Primeira',
      assigneeId: gestor.id,
    });
    await createTaskRow({ ...due('2026-03-12T15:00:00Z'), title: 'Terceira' });
    await createTaskRow({ clientId: client.id, dueAt: null, title: 'Sem prazo B' });
    await createTaskRow({
      ...due('2026-03-09T12:00:00Z'),
      title: 'Atrasada',
      status: TaskStatus.Doing,
    });
    await createTaskRow({
      ...due('2026-03-01T12:00:00Z'),
      title: 'Feita',
      status: TaskStatus.Done,
      completedAt: at('2026-03-02T12:00:00Z'),
    });

    const page = await board(ctx);
    // Com um cliente só, o quadro abre nele (divergência de POSTS-240).
    expect(page.client).toEqual({ ulid: client.ulid, name: 'Acme Café' });
    expect(page.columns.map((column) => column.label)).toEqual([
      'A fazer',
      'Em andamento',
      'Em revisão',
      'Concluída',
    ]);
    expect(titlesByColumn(page)).toEqual({
      todo: ['Primeira', 'Segunda', 'Terceira', 'Sem prazo A', 'Sem prazo B'],
      doing: ['Atrasada'],
      review: [],
      done: ['Feita'],
    });
    const cards = page.columns.flatMap((column) => column.tasks);
    expect(cards.find((card) => card.title === 'Primeira')).toMatchObject({
      metaLine: 'Acme Café · Gabriel',
      dueLabel: '11/03/2026',
      overdue: false,
      movable: true,
    });
    expect(cards.find((card) => card.title === 'Sem prazo A')).toMatchObject({
      metaLine: 'Acme Café',
      dueLabel: null,
    });
    expect(cards.find((card) => card.title === 'Atrasada')).toMatchObject({
      dueLabel: 'atrasada · 09/03/2026',
      overdue: true,
    });
    // Concluída não fica atrasada (POSTS-103).
    // ...e continua arrastável, para sair de "Concluída" (POSTS-252).
    expect(cards.find((card) => card.title === 'Feita')).toMatchObject({
      overdue: false,
      movable: true,
    });
    expect(page.total).toBe(7);
  });

  it('"Só as minhas" mostra só as atribuídas a quem vê (POSTS-288, POSTS-328, TELAS-262)', async () => {
    const { client, gestor, ctx } = await gestorOf();
    const colega = await createUser({ role: RoleName.Criador, clients: [client] });
    await createTaskRow({ clientId: client.id, assigneeId: gestor.id, title: 'Minha' });
    await createTaskRow({ clientId: client.id, assigneeId: colega.id, title: 'Dele 1' });
    // Criada pelo gestor para o colega: não é "minha" (POSTS-328).
    await createTaskRow({
      clientId: client.id,
      assigneeId: colega.id,
      createdBy: gestor.id,
      title: 'Dele 2',
    });

    expect((await board(ctx)).total).toBe(3);
    const mine = await board(ctx, { mine: '1' });
    expect(mine.mine).toBe(true);
    expect(mine.columns.flatMap((column) => column.tasks.map((task) => task.title))).toEqual([
      'Minha',
    ]);
    expect(mine.hrefs).toEqual({
      all: `/painel/tarefas?cliente=${client.ulid}`,
      mine: `/painel/tarefas?cliente=${client.ulid}&mine=1`,
    });
    expect(mine.clientSelectorKeep).toEqual({ mine: '1' });
  });

  it('não vaza entre clientes: visão agregada só com os clientes alcançados (POSTS-161, POSTS-289, POSTS-301)', async () => {
    const { client, ctx } = await gestorOf();
    const outro = await createClient({ name: 'Bonsai Studio' });
    const terceiro = await createClient({ name: 'Café do Bairro' });
    const gestor2 = await createUser({ role: RoleName.Gestor, clients: [client, terceiro] });
    await createTaskRow({ clientId: client.id, title: 'Do Acme' });
    await createTaskRow({ clientId: terceiro.id, title: 'Do Café' });
    for (let i = 0; i < 4; i++) {
      await createTaskRow({ clientId: outro.id, title: `Alheia ${i}` });
    }

    // Um cliente só: abre nele e nunca mostra a alheia.
    expect((await board(ctx)).total).toBe(1);
    // Dois clientes: a visão agregada junta os dois e nenhum alheio.
    const aggregated = await board(await contextFor(gestor2));
    expect(aggregated.client).toBeNull();
    expect(
      aggregated.columns.flatMap((column) => column.tasks.map((task) => task.title)).sort(),
    ).toEqual(['Do Acme', 'Do Café']);
    expect(aggregated.canCreate).toBe(false);
    expect(aggregated.createHint).toBe(
      'Para criar uma tarefa, escolha o cliente no seletor acima.',
    );
    // Usuário sem vínculo não vê nada (TELAS-412).
    const lonely = await createUser({ role: RoleName.Criador });
    const empty = await board(await contextFor(lonely));
    expect(empty.clientOptions).toEqual([]);
    expect(empty.total).toBe(0);
    // ?cliente= de cliente alheio → 403 (no Laravel, visão agregada, POSTS-164).
    expect(await rejection(board(ctx, { cliente: outro.ulid }))).toBeInstanceOf(ForbiddenError);
  });

  it('sem tarefas excluídas nem de cliente arquivado, mesmo para quem vê todos', async () => {
    const { client } = await gestorOf();
    const owner = await createUser({ role: RoleName.Owner });
    const archived = await createClient({
      name: 'Arquivado',
      deletedAt: at('2026-01-01T00:00:00Z'),
    });
    await createTaskRow({ clientId: client.id, title: 'Viva' });
    await createTaskRow({ clientId: client.id, title: 'Excluída', deletedAt: NOW });
    await createTaskRow({ clientId: archived.id, title: 'De arquivado' });
    const page = await board(await contextFor(owner));
    expect(page.columns.flatMap((column) => column.tasks.map((task) => task.title))).toEqual([
      'Viva',
    ]);
  });

  it('responsáveis: equipe da agência ligada ao cliente, por nome, sem desativados (POSTS-107, POSTS-328)', async () => {
    const { client, ctx } = await gestorOf();
    await createUser({ role: RoleName.Criador, clients: [client], name: 'Zeca' });
    await createUser({ role: RoleName.Criador, clients: [client], name: 'ana' });
    await createUser({ role: RoleName.Criador, clients: [client], name: 'Álvaro' });
    await createUser({
      role: RoleName.Criador,
      clients: [client],
      name: 'Inativo',
      isActive: false,
    });
    await createUser({ role: RoleName.ClientAdmin, clients: [client], name: 'Aprovador' });
    // Owner sem vínculo explícito não aparece (como no Laravel).
    await createUser({ role: RoleName.Owner, name: 'Dona' });

    const page = await board(ctx);
    expect(page.canCreate).toBe(true);
    expect(page.assignees.map((person) => person.name)).toEqual([
      'Álvaro',
      'ana',
      'Gabriel',
      'Zeca',
    ]);
    expect(page.priorities.map((option) => option.label)).toEqual([
      'Baixa',
      'Normal',
      'Alta',
      'Urgente',
    ]);
    expect(page.timeZoneLabel).toBe('horário de Brasília');
  });

  it('abrir o quadro exige tasks.view (aprovador do cliente → 403)', async () => {
    const { client } = await gestorOf();
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    expect(await rejection(board(await contextFor(approver)))).toBeInstanceOf(ForbiddenError);
  });
});

describe('criar tarefa (POSTS-104, POSTS-109, POSTS-146, POSTS-247)', () => {
  it('nasce "A fazer", com quem criou, prioridade escolhida e prazo no fuso do cliente', async () => {
    const { client, gestor, ctx } = await gestorOf();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const task = await createTask(
      ctx,
      {
        clientUlid: client.ulid,
        title: '  Fechar pauta da quinzena ',
        assignee: criador.ulid,
        dueAt: '2026-03-12T18:30',
        priority: 'high',
      },
      NOW,
    );
    expect(task).toMatchObject({
      clientId: client.id,
      title: 'Fechar pauta da quinzena',
      status: TaskStatus.Todo,
      priority: TaskPriority.High,
      assigneeId: criador.id,
      createdBy: gestor.id,
      completedAt: null,
      description: null,
    });
    // 18:30 em São Paulo = 21:30 UTC (TELAS-059).
    expect(task.dueAt?.toISOString()).toBe('2026-03-12T21:30:00.000Z');
    expect(task.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('o criador também cria (tasks.manage); sem responsável nem prazo; prioridade padrão Normal', async () => {
    const { client } = await gestorOf();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const task = await createTask(
      await contextFor(criador),
      { clientUlid: client.ulid, title: 'x' },
      NOW,
    );
    expect(task).toMatchObject({ assigneeId: null, dueAt: null, priority: TaskPriority.Normal });
  });

  it('responsável de fora (outro cliente, do cliente, desativado, ULID malformado) → erro no campo', async () => {
    const { client, ctx } = await gestorOf();
    const outro = await createClient();
    const deOutro = await createUser({ role: RoleName.Criador, clients: [outro] });
    const doCliente = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const inativo = await createUser({
      role: RoleName.Criador,
      clients: [client],
      isActive: false,
    });
    for (const assignee of [deOutro.ulid, doCliente.ulid, inativo.ulid, 'abc\u0000']) {
      const error = await rejection(
        createTask(ctx, { clientUlid: client.ulid, title: 'x', assignee }, NOW),
      );
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors.assignee).toEqual([TASK_MESSAGES.assignee]);
    }
    expect(await getDb().select().from(tasks)).toHaveLength(0);
  });

  it('cliente alheio → 403; malformado, inexistente ou arquivado → erro no campo (nunca 500)', async () => {
    const { ctx } = await gestorOf();
    const outro = await createClient();
    expect(
      await rejection(createTask(ctx, { clientUlid: outro.ulid, title: 'x' }, NOW)),
    ).toBeInstanceOf(ForbiddenError);
    const archived = await createClient({ deletedAt: at('2026-01-01T00:00:00Z') });
    for (const clientUlid of ['abc', '01JZZZZZZZZZZZZZZZZZZZZZZZ', 'a\u0000b', archived.ulid]) {
      const error = await rejection(createTask(ctx, { clientUlid, title: 'x' }, NOW));
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors.clientUlid).toEqual([TASK_MESSAGES.client]);
    }
  });

  it('aprovador do cliente (sem tasks.manage) → 403 antes de olhar a entrada', async () => {
    const { client } = await gestorOf();
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    expect(
      await rejection(createTask(await contextFor(approver), { clientUlid: client.ulid }, NOW)),
    ).toBeInstanceOf(ForbiddenError);
  });

  it('prazo inválido no fuso do cliente (31/02, fora da faixa) → erro no campo', async () => {
    const { client, ctx } = await gestorOf();
    for (const dueAt of ['2026-02-31T10:00', '9999-12-31T23:00']) {
      const error = await rejection(
        createTask(ctx, { clientUlid: client.ulid, title: 'x', dueAt }, NOW),
      );
      expect((error as ValidationError).fieldErrors.dueAt).toEqual([TASK_MESSAGES.dueAt]);
    }
  });

  it('clientes pausados e encerrados aceitam tarefa, como no Laravel (POSTS-322)', async () => {
    const { gestor } = await gestorOf();
    const paused = await createClient({ status: ClientStatus.Paused });
    const ended = await createClient({ status: ClientStatus.Churned });
    await attachUserToClient(gestor, paused);
    await attachUserToClient(gestor, ended);
    const fresh = await contextFor(gestor);
    const onPaused = await createTask(fresh, { clientUlid: paused.ulid, title: 'Pausado' }, NOW);
    expect(onPaused.clientId).toBe(paused.id);
    const onEnded = await createTask(fresh, { clientUlid: ended.ulid, title: 'Encerrado' }, NOW);
    expect(onEnded).toMatchObject({ clientId: ended.id, status: 'todo' });
  });
});

describe('mover tarefa (POSTS-105, POSTS-108, POSTS-162, POSTS-252, POSTS-318)', () => {
  it('de "A fazer" para "Em andamento" (POSTS-286, TELAS-260); para "Concluída" grava completed_at (POSTS-287, TELAS-261)', async () => {
    const { client, ctx } = await gestorOf();
    const task = await createTaskRow({ clientId: client.id, status: TaskStatus.Todo });

    const doing = await moveTask(ctx, { taskUlid: task.ulid, status: 'doing' }, NOW);
    expect(doing).toMatchObject({ unchanged: false, task: { status: 'doing', completedAt: null } });

    const done = await moveTask(ctx, { taskUlid: task.ulid, status: 'done' }, NOW);
    expect(done.task.completedAt?.toISOString()).toBe(NOW.toISOString());

    // De novo para "Concluída": nada muda (no Laravel salvava sem mudar, POSTS-252).
    const later = new Date('2026-03-11T13:00:00Z');
    const again = await moveTask(ctx, { taskUlid: task.ulid, status: 'done' }, later);
    expect(again.unchanged).toBe(true);
    expect((await reload(task)).completedAt?.toISOString()).toBe(NOW.toISOString());

    // Sair de "Concluída" limpa; voltar grava a hora nova.
    await moveTask(ctx, { taskUlid: task.ulid, status: 'review' }, later);
    expect((await reload(task)).completedAt).toBeNull();
    await moveTask(ctx, { taskUlid: task.ulid, status: 'done' }, later);
    expect((await reload(task)).completedAt?.toISOString()).toBe(later.toISOString());
    // Qualquer coluna para qualquer coluna (sem restrição de transição).
    await moveTask(ctx, { taskUlid: task.ulid, status: 'todo' }, later);
    expect((await reload(task)).status).toBe('todo');
  });

  it('tarefa de cliente alheio → 403 pela policy, não 404 (divergência de POSTS-162)', async () => {
    const { ctx } = await gestorOf();
    const outro = await createClient();
    const task = await createTaskRow({ clientId: outro.id });
    expect(
      await rejection(moveTask(ctx, { taskUlid: task.ulid, status: 'doing' }, NOW)),
    ).toBeInstanceOf(ForbiddenError);
    expect((await reload(task)).status).toBe('todo');
  });

  it('aprovador do cliente (só posts.view) → 403 mesmo no próprio cliente', async () => {
    const { client } = await gestorOf();
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const task = await createTaskRow({ clientId: client.id });
    expect(
      await rejection(
        moveTask(await contextFor(approver), { taskUlid: task.ulid, status: 'doing' }, NOW),
      ),
    ).toBeInstanceOf(ForbiddenError);
  });

  it('inexistente, malformada, excluída ou de cliente arquivado → 404; coluna inválida → mensagem', async () => {
    const { client, ctx } = await gestorOf();
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const deleted = await createTaskRow({ clientId: client.id, deletedAt: NOW });
    for (const taskUlid of ['abc', '01JZZZZZZZZZZZZZZZZZZZZZZZ', deleted.ulid, 'x\u0000']) {
      expect(await rejection(moveTask(ctx, { taskUlid, status: 'doing' }, NOW))).toBeInstanceOf(
        NotFoundError,
      );
    }
    const archivedClient = await createClient();
    const archivedTask = await createTaskRow({ clientId: archivedClient.id });
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, archivedClient.id));
    const archivedError = await rejection(
      moveTask(owner, { taskUlid: archivedTask.ulid, status: 'doing' }, NOW),
    );
    expect(archivedError).toBeInstanceOf(NotFoundError);
    expect((archivedError as NotFoundError).message).toBe(TASK_MESSAGES.clientArchived);

    const task = await createTaskRow({ clientId: client.id });
    for (const status of ['feito', null, { toString: () => 'doing' }]) {
      const error = await rejection(moveTask(ctx, { taskUlid: task.ulid, status }, NOW));
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).message).toBe(TASK_MESSAGES.status);
    }
  });
});

describe('Server Actions do quadro (criarTarefa, moverTarefa)', () => {
  async function signIn(userId: number) {
    resetFakeRequest();
    const { token } = await createSession(userId, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
  }

  function form(values: Record<string, string>): FormData {
    const data = new FormData();
    for (const [name, value] of Object.entries(values)) {
      data.set(name, value);
    }
    return data;
  }

  it('criar: retorno em pt-BR e a tela atualizada; erro de campo com o que foi digitado', async () => {
    const { client, gestor } = await gestorOf();
    await signIn(gestor.id);
    const ok = await criarTarefa(null, form({ clientUlid: client.ulid, title: 'Roteiro do Reel' }));
    expect(ok).toEqual({ ok: true, message: 'Tarefa “Roteiro do Reel” criada em A fazer.' });
    expect(refresh).toHaveBeenCalledTimes(1);

    const failed = await criarTarefa(
      null,
      form({ clientUlid: client.ulid, title: '   ', dueAt: 'amanhã', priority: 'low' }),
    );
    expect(failed).toMatchObject({
      ok: false,
      status: 422,
      errors: { title: [TASK_MESSAGES.titleRequired] },
      values: { title: '   ', priority: 'low' },
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('mover: retorno, tela atualizada; 403 sem atualizar; entrada estranha sem erro 500', async () => {
    const { client, gestor } = await gestorOf();
    await signIn(gestor.id);
    const task = await createTaskRow({ clientId: client.id, title: 'Gravar vídeo' });
    expect(await moverTarefa(task.ulid, 'review')).toEqual({
      ok: true,
      message: '“Gravar vídeo” foi para Em revisão.',
      data: { ulid: task.ulid, status: 'review' },
    });
    expect(refresh).toHaveBeenCalledTimes(1);

    const alheia = await createTaskRow({ clientId: (await createClient()).id });
    expect(await moverTarefa(alheia.ulid, 'done')).toMatchObject({ ok: false, status: 403 });
    expect(refresh).toHaveBeenCalledTimes(1);

    expect(await moverTarefa(task.ulid, 'xyz')).toMatchObject({
      ok: false,
      status: 422,
      message: TASK_MESSAGES.status,
    });
    // Tarefa que sumiu: a tela é relida para mostrar o que está gravado (404).
    expect(await moverTarefa('01JZZZZZZZZZZZZZZZZZZZZZZZ', 'done')).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('usuário do cliente pela Server Action → 403 (não cria nem move)', async () => {
    const { client } = await gestorOf();
    const viewer = await createUser({
      role: RoleName.ClientViewer,
      type: UserType.Client,
      clients: [client],
    });
    await signIn(viewer.id);
    expect(await criarTarefa(null, form({ clientUlid: client.ulid, title: 'x' }))).toMatchObject({
      ok: false,
      status: 403,
    });
  });
});
