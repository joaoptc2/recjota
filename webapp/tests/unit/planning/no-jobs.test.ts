import { describe, expect, it } from 'vitest';
import { JobName } from '@/server/jobs/queues';
import { schedulers } from '@/server/jobs/schedulers';

/**
 * POSTS-203: tarefas, campanhas, briefings e eventos não têm job nem
 * agendamento próprio — nem no Laravel nem no webapp (sem lembrete de prazo,
 * aviso de atribuição ou rotina). O quadro e o calendário leem o banco na
 * hora; nada roda no worker para eles.
 */
describe('planejamento sem job nem agendamento (POSTS-203)', () => {
  it('nenhum job, agendamento ou rotina de tarefa, campanha, briefing ou evento', () => {
    const names = [
      ...Object.values(JobName),
      ...schedulers.map((scheduler) => scheduler.id),
      ...schedulers.map((scheduler) => scheduler.job),
    ];
    for (const name of names) {
      expect(name).not.toMatch(/task|tarefa|campaign|campanha|brief|event|evento|calendar/i);
    }
  });
});
