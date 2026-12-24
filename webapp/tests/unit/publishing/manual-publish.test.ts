import { describe, expect, it } from 'vitest';
import { PostStatus } from '@/shared/enums';
import { isLaterToday, isOverdue } from '@/shared/rules/dashboard';
import {
  chosenPublishedAt,
  isPublishedAtInFuture,
  MANUAL_PUBLISH_MESSAGES,
  notMarkableMessage,
  PERMALINK_MAX,
  parseInstagramPermalink,
} from '@/shared/rules/manual-publish';
import { markPublishedSchema } from '@/shared/schemas/publishing';

/** Regras puras do "Marcar como publicado" e do painel do organizador (Fase 1; ARQUITETURA §34). */

describe('link do post no Instagram (parseInstagramPermalink)', () => {
  it('aceita https em instagram.com e www.instagram.com, com caminho, e normaliza o host', () => {
    expect(parseInstagramPermalink('https://www.instagram.com/p/ABC123/')).toBe(
      'https://www.instagram.com/p/ABC123/',
    );
    expect(parseInstagramPermalink(' https://Instagram.com/reel/XyZ/?igsh=1 ')).toBe(
      'https://instagram.com/reel/XyZ/?igsh=1',
    );
  });

  it.each([
    ['http', 'http://www.instagram.com/p/ABC/'],
    ['outro domínio', 'https://facebook.com/p/ABC/'],
    ['subdomínio enganoso', 'https://instagram.com.evil.example/p/ABC/'],
    ['m.instagram.com', 'https://m.instagram.com/p/ABC/'],
    ['sem caminho', 'https://www.instagram.com/'],
    ['porta', 'https://www.instagram.com:8443/p/ABC/'],
    ['usuário na URL', 'https://a:b@www.instagram.com/p/ABC/'],
    ['javascript', 'javascript:alert(1)'],
    ['texto solto', 'instagram.com/p/ABC'],
    ['vazio', '   '],
  ])('recusa: %s', (_label, value) => {
    expect(parseInstagramPermalink(value)).toBeNull();
  });

  it('recusa link maior que o teto', () => {
    const long = `https://www.instagram.com/p/${'a'.repeat(PERMALINK_MAX)}/`;
    expect(parseInstagramPermalink(long)).toBeNull();
  });
});

describe('data da publicação', () => {
  const now = new Date('2026-12-10T12:00:30.000Z');
  it('o minuto de agora e o passado valem; mais de 1 min adiante é futuro', () => {
    expect(isPublishedAtInFuture(new Date('2026-12-10T12:00:00Z'), now)).toBe(false);
    expect(isPublishedAtInFuture(new Date('2026-12-10T12:01:00Z'), now)).toBe(false);
    expect(isPublishedAtInFuture(new Date('2026-12-10T12:01:31Z'), now)).toBe(true);
    expect(isPublishedAtInFuture(new Date('2025-01-01T00:00:00Z'), now)).toBe(false);
  });
});

describe('schema do formulário', () => {
  it('vazio vira "agora" (null) e "sem link" (null); o lock_version é obrigatório', () => {
    const ok = markPublishedSchema.parse({
      postUlid: ' 01JABCDEFGHJKMNPQRSTVWXYZ0 ',
      expectedLockVersion: '3',
      publishedAt: '',
      permalink: '',
    });
    expect(ok).toEqual({
      postUlid: '01JABCDEFGHJKMNPQRSTVWXYZ0',
      expectedLockVersion: 3,
      publishedAt: null,
      publishedAtShown: null,
      permalink: null,
    });
    for (const version of ['', '-1', '1.5', 'abc', undefined]) {
      const result = markPublishedSchema.safeParse({ postUlid: 'x', expectedLockVersion: version });
      expect(result.success, String(version)).toBe(false);
    }
    const badDate = markPublishedSchema.safeParse({
      postUlid: 'x',
      expectedLockVersion: '0',
      publishedAt: '10/12/2026',
    });
    expect(badDate.error?.issues[0]?.message).toBe(MANUAL_PUBLISH_MESSAGES.publishedAt);
  });
});

describe('motivo de não poder marcar (notMarkableMessage)', () => {
  it('cada situação diz o que fazer; só aprovado e agendado são marcáveis', () => {
    expect(notMarkableMessage(PostStatus.Published)).toContain('já está marcado como publicado');
    expect(notMarkableMessage(PostStatus.Failed)).toContain('Reagende o post pelo calendário');
    expect(notMarkableMessage(PostStatus.Canceled)).toContain('Volte o post para rascunho');
    expect(notMarkableMessage(PostStatus.Publishing)).toContain('atualize a página');
    for (const status of [PostStatus.Draft, PostStatus.InReview, PostStatus.AwaitingClient]) {
      expect(notMarkableMessage(status)).toContain(`"${PostStatus.label(status)}"`);
      expect(notMarkableMessage(status)).toContain('Envie o post para aprovação');
    }
  });
});

describe('painel do organizador: hoje e atrasados', () => {
  // 15:00 UTC = 12:00 em São Paulo (10/03) e 00:00 de 11/03 em Tóquio.
  const now = new Date('2026-03-10T15:00:00.000Z');
  const sp = 'America/Sao_Paulo';
  const tokyo = 'Asia/Tokyo';

  it('"para hoje" é o resto do dia no fuso do cliente; a hora que passou fica de fora', () => {
    expect(isLaterToday(new Date('2026-03-10T17:00:00Z'), now, sp)).toBe(true);
    expect(isLaterToday(new Date('2026-03-11T02:59:00Z'), now, sp)).toBe(true); // 23:59 em SP
    expect(isLaterToday(new Date('2026-03-11T03:00:00Z'), now, sp)).toBe(false); // 00:00 do dia 11
    expect(isLaterToday(new Date('2026-03-10T14:59:00Z'), now, sp)).toBe(false); // já passou
    expect(isLaterToday(now, now, sp)).toBe(true);
    // Em Tóquio o "hoje" já é o dia 11.
    expect(isLaterToday(new Date('2026-03-11T14:59:00Z'), now, tokyo)).toBe(true);
    expect(isLaterToday(new Date('2026-03-11T15:00:00Z'), now, tokyo)).toBe(false);
  });

  it('"atrasado" é a hora antes de agora; sem data, nunca', () => {
    expect(isOverdue(new Date('2026-03-10T14:59:59Z'), now)).toBe(true);
    expect(isOverdue(now, now)).toBe(false);
    expect(isOverdue(null, now)).toBe(false);
  });
});

describe('"Publicado em" sem mexer vale o agora do envio (chosenPublishedAt)', () => {
  it('igual ao "agora" com que a tela abriu, ou vazio: agora (null); trocado ou sem o oculto: a data escolhida', () => {
    expect(chosenPublishedAt('2026-12-10T07:00', '2026-12-10T07:00')).toBeNull();
    expect(chosenPublishedAt(null, '2026-12-10T07:00')).toBeNull();
    expect(chosenPublishedAt(null, null)).toBeNull();
    expect(chosenPublishedAt('2026-12-10T06:30', '2026-12-10T07:00')).toBe('2026-12-10T06:30');
    expect(chosenPublishedAt('2026-12-10T07:00', null)).toBe('2026-12-10T07:00');
  });

  it('o schema guarda o oculto só no formato do campo (outro valor vira null, sem erro)', () => {
    const base = { postUlid: '01J00000000000000000000000', expectedLockVersion: '3' };
    expect(
      markPublishedSchema.parse({ ...base, publishedAtShown: ' 2026-12-10T07:00 ' })
        .publishedAtShown,
    ).toBe('2026-12-10T07:00');
    expect(
      markPublishedSchema.parse({ ...base, publishedAtShown: 'ontem' }).publishedAtShown,
    ).toBeNull();
    expect(markPublishedSchema.parse(base).publishedAtShown).toBeNull();
  });
});
