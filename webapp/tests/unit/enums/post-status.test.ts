import { describe, expect, it } from 'vitest';
import { PostStatus } from '@/shared/enums';
import { DomainError, InvalidStateTransition } from '@/shared/errors';
import { laravelEnums } from './laravel-enums';

const phpTransitions = (laravelEnums.PostStatus?.methods.allowedTransitions ?? {}) as Record<
  string,
  string[]
>;

/**
 * As transições manuais da Fase 1 (o organizador; ARQUITETURA §34): approved → published e
 * scheduled → published, o "Marcar como publicado". Única divergência da máquina do Laravel,
 * e só por acréscimo no fim da lista.
 */
const MANUAL_PUBLISH: Record<string, string[]> = {
  approved: ['published'],
  scheduled: ['published'],
};
const webappTransitions: Record<string, string[]> = Object.fromEntries(
  Object.entries(phpTransitions).map(([from, to]) => [
    from,
    [...to, ...(MANUAL_PUBLISH[from] ?? [])],
  ]),
);

const pairs = PostStatus.values.flatMap((from) =>
  PostStatus.values.map((to) => [from, to] as const),
);
const allowedPairs = pairs.filter(([from, to]) => webappTransitions[from]?.includes(to));
const illegalPairs = pairs.filter(([from, to]) => !webappTransitions[from]?.includes(to));

describe('máquina de estados do post (PostStatus)', () => {
  it('as transições permitidas são as do PHP, estado a estado e na mesma ordem, mais as manuais da Fase 1 no fim', () => {
    expect(Object.keys(phpTransitions)).toEqual([...PostStatus.values]);
    for (const status of PostStatus.values) {
      expect(PostStatus.allowedTransitions(status), status).toEqual(webappTransitions[status]);
      // A ordem do PHP é o começo da lista do webapp: nada mudou de lugar nem sumiu.
      expect(
        PostStatus.allowedTransitions(status).slice(0, phpTransitions[status]?.length),
        status,
      ).toEqual(phpTransitions[status]);
    }
  });

  it('cobre todos os 121 pares de estados: os 39 do PHP mais os 2 manuais', () => {
    expect(allowedPairs.length + illegalPairs.length).toBe(121);
    expect(allowedPairs).toHaveLength(41);
  });

  it('"Marcar como publicado": aprovado e agendado vão para publicado; nenhum outro estado vai sem passar pelo motor', () => {
    expect(PostStatus.canTransitionTo(PostStatus.Approved, PostStatus.Published)).toBe(true);
    expect(PostStatus.canTransitionTo(PostStatus.Scheduled, PostStatus.Published)).toBe(true);
    expect(PostStatus.values.filter((s) => PostStatus.canBeMarkedPublished(s))).toEqual([
      PostStatus.Approved,
      PostStatus.Scheduled,
    ]);
    // Quem chega a publicado: o motor (publicando) e as duas transições manuais.
    expect(
      PostStatus.values.filter((s) => PostStatus.canTransitionTo(s, PostStatus.Published)),
    ).toEqual([PostStatus.Approved, PostStatus.Scheduled, PostStatus.Publishing]);
    for (const from of [
      PostStatus.Draft,
      PostStatus.InReview,
      PostStatus.AwaitingClient,
      PostStatus.ChangesRequested,
      PostStatus.Rejected,
      PostStatus.Failed,
      PostStatus.Canceled,
    ]) {
      expect(() => PostStatus.assertCanTransitionTo(from, PostStatus.Published), from).toThrow(
        InvalidStateTransition,
      );
    }
  });

  it.each(allowedPairs)('%s → %s é permitida', (from, to) => {
    expect(PostStatus.canTransitionTo(from, to)).toBe(true);
    expect(() => PostStatus.assertCanTransitionTo(from, to)).not.toThrow();
  });

  it.each(illegalPairs)('%s → %s é ilegal e lança InvalidStateTransition', (from, to) => {
    expect(PostStatus.canTransitionTo(from, to)).toBe(false);
    let thrown: unknown;
    try {
      PostStatus.assertCanTransitionTo(from, to);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(InvalidStateTransition);
    expect(thrown).toBeInstanceOf(DomainError);
    const error = thrown as InvalidStateTransition;
    expect(error.from).toBe(from);
    expect(error.to).toBe(to);
    expect(error.status).toBe(409);
    expect(error.code).toBe('invalid_state_transition');
    expect(error.message).toContain(PostStatus.label(from));
    expect(error.message).toContain(PostStatus.label(to));
    expect(error.message).toMatch(/tente de novo/);
  });

  it('o caminho feliz completo é permitido', () => {
    const path: PostStatus[] = [
      PostStatus.Draft,
      PostStatus.InReview,
      PostStatus.AwaitingClient,
      PostStatus.Approved,
      PostStatus.Scheduled,
      PostStatus.Publishing,
      PostStatus.Published,
    ];
    for (let i = 0; i < path.length - 1; i++) {
      const from = path[i] as PostStatus;
      const to = path[i + 1] as PostStatus;
      expect(PostStatus.canTransitionTo(from, to), `${from} → ${to}`).toBe(true);
    }
  });

  it('rascunho não pula direto para publicando', () => {
    expect(() => PostStatus.assertCanTransitionTo(PostStatus.Draft, PostStatus.Publishing)).toThrow(
      InvalidStateTransition,
    );
  });

  it('publicado é terminal', () => {
    expect(PostStatus.isTerminal(PostStatus.Published)).toBe(true);
    expect(PostStatus.allowedTransitions(PostStatus.Published)).toEqual([]);
    expect(() => PostStatus.assertCanTransitionTo(PostStatus.Published, PostStatus.Draft)).toThrow(
      InvalidStateTransition,
    );
    expect(PostStatus.values.filter((s) => PostStatus.isTerminal(s))).toEqual([
      PostStatus.Published,
    ]);
  });

  it('falha volta para publicando no retry', () => {
    expect(PostStatus.canTransitionTo(PostStatus.Publishing, PostStatus.Failed)).toBe(true);
    expect(PostStatus.canTransitionTo(PostStatus.Failed, PostStatus.Publishing)).toBe(true);
  });

  it('editar post aprovado ou agendado devolve para o cliente', () => {
    expect(PostStatus.canTransitionTo(PostStatus.Approved, PostStatus.AwaitingClient)).toBe(true);
    expect(PostStatus.canTransitionTo(PostStatus.Scheduled, PostStatus.AwaitingClient)).toBe(true);
  });

  it('post publicado ou publicando não se move no calendário', () => {
    expect(PostStatus.isMovableInCalendar(PostStatus.Published)).toBe(false);
    expect(PostStatus.isMovableInCalendar(PostStatus.Publishing)).toBe(false);
    expect(PostStatus.isMovableInCalendar(PostStatus.Scheduled)).toBe(true);
  });

  it('nenhum estado transiciona para si mesmo', () => {
    for (const status of PostStatus.values) {
      expect(PostStatus.canTransitionTo(status, status), status).toBe(false);
    }
  });

  it('só aprovado e agendado são publicáveis', () => {
    expect(PostStatus.values.filter((s) => PostStatus.isPublishable(s))).toEqual([
      PostStatus.Approved,
      PostStatus.Scheduled,
    ]);
  });

  it('a tabela de transições não pode ser alterada em tempo de execução', () => {
    const list = PostStatus.allowedTransitions(PostStatus.Rejected) as PostStatus[];
    expect(() => list.push(PostStatus.Published)).toThrow(TypeError);
    expect(PostStatus.canTransitionTo(PostStatus.Rejected, PostStatus.Published)).toBe(false);
  });
});
