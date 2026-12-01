import { describe, expect, it } from 'vitest';
import {
  DEFAULT_JOB_OPTIONS,
  isJobName,
  JobName,
  JobPayloadError,
  jobDefinitions,
  jobIdFor,
  parseJobPayload,
  QUEUE_NAMES,
} from '@/server/jobs/queues';

describe('definições de job', () => {
  it('todo job pertence a uma das quatro filas', () => {
    expect(QUEUE_NAMES).toEqual(['publishing', 'metrics', 'mail', 'default']);
    for (const name of Object.values(JobName)) {
      expect(QUEUE_NAMES).toContain(jobDefinitions[name].queue);
    }
  });

  it('valida o payload com zod', () => {
    expect(parseJobPayload(JobName.CreateContainer, { postId: 1, version: 2 })).toEqual({
      postId: 1,
      version: 2,
    });
    expect(() => parseJobPayload(JobName.CreateContainer, { postId: 'x' })).toThrow(
      JobPayloadError,
    );
    expect(() => parseJobPayload(JobName.DispatchDuePosts, { extra: true })).toThrow(
      JobPayloadError,
    );
    expect(
      parseJobPayload(JobName.SendMail, { template: 'convite', to: ['a@b.com'] }).data,
    ).toEqual({});
  });

  it('recusa job desconhecido', () => {
    expect(isJobName('create-container')).toBe(true);
    expect(isJobName('nao-existe')).toBe(false);
    expect(() => parseJobPayload('nao-existe' as JobName, {})).toThrow(/Job desconhecido/);
  });

  it('id determinístico para idempotência (post + versão)', () => {
    expect(jobIdFor(JobName.CreateContainer, 10, 3)).toBe('create-container-10-3');
    expect(jobIdFor(JobName.SendMail, 'a:b')).toBe('send-mail-a_b');
  });

  it('uma tentativa por job: retry de negócio fica no banco', () => {
    expect(DEFAULT_JOB_OPTIONS.attempts).toBe(1);
  });
});
