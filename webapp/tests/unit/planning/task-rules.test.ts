import { describe, expect, it } from 'vitest';
import { TaskPriority, TaskStatus } from '@/shared/enums';
import {
  compareTasksForBoard,
  completedAtFor,
  isTaskOverdue,
  TASK_COLUMNS,
  TASK_MESSAGES,
  TASK_TITLE_MAX,
  taskCreatedMessage,
  taskDueLabel,
  taskMetaLine,
  taskMovedMessage,
  taskUnchangedMessage,
} from '@/shared/rules/tasks';
import { moveTaskSchema, parseMineParam, taskFormSchema } from '@/shared/schemas/tasks';
import { tasksHref } from '@/shared/tasks-view';

/**
 * Regras puras do quadro de tarefas (`Task`, `SaveTask`, `MoveTask`,
 * `TaskBoard` do Laravel). Nada depende da data do dia: `now` é sempre
 * passado.
 */

const NOW = new Date('2026-03-10T13:00:00Z');

describe('colunas, atraso e conclusão (POSTS-102, POSTS-103, POSTS-105, POSTS-251)', () => {
  it('as 4 colunas na ordem do enum, com os rótulos do Laravel', () => {
    expect(TASK_COLUMNS.map((status) => TaskStatus.label(status))).toEqual([
      'A fazer',
      'Em andamento',
      'Em revisão',
      'Concluída',
    ]);
    expect(TaskPriority.values.map((value) => TaskPriority.label(value))).toEqual([
      'Baixa',
      'Normal',
      'Alta',
      'Urgente',
    ]);
  });

  it('atrasada = com prazo, prazo no passado (instante exato) e não concluída', () => {
    const at = (iso: string) => new Date(iso);
    expect(isTaskOverdue({ dueAt: null, status: TaskStatus.Todo }, NOW)).toBe(false);
    // Hoje às 09:00 (São Paulo = 12:00 UTC) já está atrasada às 10:00 (13:00 UTC).
    expect(
      isTaskOverdue({ dueAt: at('2026-03-10T12:00:00Z'), status: TaskStatus.Doing }, NOW),
    ).toBe(true);
    expect(isTaskOverdue({ dueAt: at('2026-03-10T14:00:00Z'), status: TaskStatus.Todo }, NOW)).toBe(
      false,
    );
    expect(isTaskOverdue({ dueAt: at('2026-03-01T12:00:00Z'), status: TaskStatus.Done }, NOW)).toBe(
      false,
    );
    expect(isTaskOverdue({ dueAt: NOW, status: TaskStatus.Review }, NOW)).toBe(false);
  });

  it('completed_at: entrar em Concluída mantém o que havia ou grava agora; outra coluna limpa', () => {
    const earlier = new Date('2026-03-01T10:00:00Z');
    expect(completedAtFor(TaskStatus.Done, null, NOW)).toEqual(NOW);
    expect(completedAtFor(TaskStatus.Done, earlier, NOW)).toEqual(earlier);
    for (const status of [TaskStatus.Todo, TaskStatus.Doing, TaskStatus.Review]) {
      expect(completedAtFor(status, earlier, NOW)).toBeNull();
    }
  });
});

describe('ordem e cartão (POSTS-106, POSTS-199, POSTS-253, POSTS-348)', () => {
  it('prazo crescente, sem prazo por último, e o id como desempate', () => {
    const tasks = [
      { id: 5, dueAt: null },
      { id: 2, dueAt: new Date('2026-03-12T10:00:00Z') },
      { id: 9, dueAt: new Date('2026-03-11T10:00:00Z') },
      { id: 1, dueAt: null },
      { id: 3, dueAt: new Date('2026-03-12T10:00:00Z') },
    ];
    expect([...tasks].sort(compareTasksForBoard).map((task) => task.id)).toEqual([9, 2, 3, 1, 5]);
  });

  it('linha do cartão: o cliente e, só com responsável, " · {responsável}"', () => {
    expect(taskMetaLine('Acme Café', 'Gabriel Gestor')).toBe('Acme Café · Gabriel Gestor');
    expect(taskMetaLine('Acme Café', null)).toBe('Acme Café');
    expect(taskMetaLine('Acme Café', '')).toBe('Acme Café');
  });

  it('prazo só com a data, no fuso do cliente; atrasada com o prefixo', () => {
    // 01:30 UTC de 11/03 ainda é 10/03 em São Paulo.
    const due = new Date('2026-03-11T01:30:00Z');
    expect(taskDueLabel(due, 'America/Sao_Paulo', false)).toBe('10/03/2026');
    expect(taskDueLabel(due, 'Asia/Tokyo', false)).toBe('11/03/2026');
    expect(taskDueLabel(due, 'America/Sao_Paulo', true)).toBe('atrasada · 10/03/2026');
  });

  it('retornos de mover e criar (no Laravel não havia, TELAS-428)', () => {
    expect(taskMovedMessage('Fechar pauta', TaskStatus.Doing)).toBe(
      '“Fechar pauta” foi para Em andamento.',
    );
    expect(taskUnchangedMessage('Fechar pauta', TaskStatus.Done)).toBe(
      '“Fechar pauta” já estava em Concluída.',
    );
    expect(taskCreatedMessage('Fechar pauta')).toBe('Tarefa “Fechar pauta” criada em A fazer.');
    expect(taskMovedMessage('x'.repeat(60), TaskStatus.Todo)).toBe(
      `“${'x'.repeat(40)}...” foi para A fazer.`,
    );
  });
});

describe('formulário "Nova tarefa" (POSTS-109, POSTS-146, POSTS-247, POSTS-320)', () => {
  const base = { clientUlid: '01JCLIENTE0000000000000000', title: 'Fechar pauta' };

  it('título obrigatório, aparado, até 255; só espaços ou controles = vazio', () => {
    expect(taskFormSchema.parse({ ...base, title: '  Fechar pauta  ' }).title).toBe('Fechar pauta');
    for (const title of ['', '   ', '\u0000\u0007', undefined]) {
      const result = taskFormSchema.safeParse({ ...base, title });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(TASK_MESSAGES.titleRequired);
    }
    expect(taskFormSchema.safeParse({ ...base, title: 'a'.repeat(TASK_TITLE_MAX) }).success).toBe(
      true,
    );
    const long = taskFormSchema.safeParse({ ...base, title: 'a'.repeat(TASK_TITLE_MAX + 1) });
    expect(long.error?.issues[0]?.message).toBe(TASK_MESSAGES.titleTooLong);
  });

  it('o título perde NUL, controles e marcas de direção; quebra de linha vira espaço', () => {
    expect(taskFormSchema.parse({ ...base, title: 'Pa\u0000uta‮\nnova' }).title).toBe('Pauta nova');
  });

  it('prioridade: ausente vale Normal; fora da lista é mensagem (no Laravel, erro de enum)', () => {
    expect(taskFormSchema.parse(base).priority).toBe(TaskPriority.Normal);
    expect(taskFormSchema.parse({ ...base, priority: 'urgent' }).priority).toBe('urgent');
    const invalid = taskFormSchema.safeParse({ ...base, priority: 'altíssima' });
    expect(invalid.error?.issues[0]?.message).toBe(TASK_MESSAGES.priority);
  });

  it('prazo só no formato do datetime-local; vazio = sem prazo', () => {
    expect(taskFormSchema.parse({ ...base, dueAt: '2026-03-12T18:30' }).dueAt).toBe(
      '2026-03-12T18:30',
    );
    expect(taskFormSchema.parse({ ...base, dueAt: '  ' }).dueAt).toBeNull();
    for (const dueAt of ['amanhã', '2026-03-12', '2026-03-12T18:30Z', '12/03/2026 18:30']) {
      expect(taskFormSchema.safeParse({ ...base, dueAt }).error?.issues[0]?.message).toBe(
        TASK_MESSAGES.dueAt,
      );
    }
  });

  it('responsável opcional ("" = ninguém); cliente obrigatório', () => {
    expect(taskFormSchema.parse({ ...base, assignee: '' }).assignee).toBeNull();
    expect(taskFormSchema.parse({ ...base, assignee: ' 01JX ' }).assignee).toBe('01JX');
    const noClient = taskFormSchema.safeParse({ title: 'x', clientUlid: ' ' });
    expect(noClient.error?.issues[0]?.message).toBe(TASK_MESSAGES.client);
  });
});

describe('mover e "Só as minhas" (POSTS-108, POSTS-318, TELAS-056)', () => {
  it('coluna fora do enum é mensagem, não erro (no Laravel, ValueError)', () => {
    expect(moveTaskSchema.parse({ taskUlid: 'x', status: 'doing' }).status).toBe('doing');
    for (const status of ['feito', '', null, 3]) {
      expect(moveTaskSchema.safeParse({ taskUlid: 'x', status }).error?.issues[0]?.message).toBe(
        TASK_MESSAGES.status,
      );
    }
  });

  it('`mine` só com "1" (ou "true"); o endereço sem os padrões', () => {
    expect(parseMineParam('1')).toBe(true);
    expect(parseMineParam(['1', '0'])).toBe(true);
    expect(parseMineParam('true')).toBe(true);
    for (const value of [undefined, '0', 'sim', '']) {
      expect(parseMineParam(value)).toBe(false);
    }
    expect(tasksHref()).toBe('/painel/tarefas');
    expect(tasksHref({ cliente: '01JABC', mine: true })).toBe(
      '/painel/tarefas?cliente=01JABC&mine=1',
    );
    expect(tasksHref({ cliente: null, mine: false })).toBe('/painel/tarefas');
  });
});
