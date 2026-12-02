import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_JOB_OPTIONS,
  isJobName,
  JobName,
  JobPayloadError,
  jobDefinitions,
  jobIdFor,
  parseJobPayload,
  QUEUE_NAMES,
  throttledErrorReporter,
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

describe('throttledErrorReporter (log de erro repetitivo, ex.: worker com o Redis fora)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('registra no máximo 1 vez a cada 30 s e conta os suprimidos no log seguinte', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'));
    const reports: Array<[unknown, number]> = [];
    const report = throttledErrorReporter((error, suppressed) => reports.push([error, suppressed]));

    report('e1');
    for (let i = 0; i < 17; i++) {
      vi.advanceTimersByTime(1_000);
      report(`repetido-${i}`);
    }
    expect(reports).toEqual([['e1', 0]]);

    vi.advanceTimersByTime(13_000);
    report('e2');
    expect(reports).toEqual([
      ['e1', 0],
      ['e2', 17],
    ]);
    vi.advanceTimersByTime(29_999);
    report('e3');
    vi.advanceTimersByTime(1);
    report('e4');
    expect(reports.slice(2)).toEqual([['e4', 1]]);
  });
});
