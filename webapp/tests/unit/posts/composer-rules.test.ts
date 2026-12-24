import { describe, expect, it } from 'vitest';
import { AccountType, ConnectionStatus, PostType } from '@/shared/enums';
import {
  bestHoursSentence,
  bestHoursUnavailableSentence,
  bestPostingHours,
  type MeasuredPost,
} from '@/shared/rules/best-hours';
import {
  formatLocalWithUtcIn,
  isStorableInstant,
  localInputToUtc,
  resolveLocalInput,
  sameMinute,
  toLocalInputIn,
  truncateToMinute,
} from '@/shared/rules/datetime';
import type { PlatformMediaInput } from '@/shared/rules/platform-media';
import {
  accountHandle,
  accountOptionLabel,
  applyHashtagSet,
  COMPOSER_MESSAGES,
  type ComposerCheckInput,
  captionCounters,
  captionLength,
  composerBlockingIssues,
  composerDataBehindSavedHere,
  composerWarnings,
  feedCaption,
  hashtagCount,
  isCaptionTruncated,
  isComposerEmpty,
  mediaKindErrors,
  mediaLimitMessage,
  mentionCount,
  moveMediaItem,
  newComposerOverSavedPost,
  normalizeHashtags,
  previewInitial,
  previewUsername,
  scheduleHint,
  toggleMediaSelection,
  VERSIONS_PER_POST,
  versionsShownNote,
} from '@/shared/rules/posts';
import { displayWidth, limitText } from '@/shared/rules/text';

/**
 * Regras puras do composer (`PostComposer.php`): o `ComposerAcceptanceTest`
 * do Laravel, os textos de "Validações e mensagens" e o que o Laravel não
 * testava (POSTS-351: conjuntos de hashtags, ordem das mídias, avisos,
 * melhores horários além de "18h").
 */

const SP = 'America/Sao_Paulo';
/** "Agora" fixo: nenhum teste depende da data do dia. */
const NOW = new Date('2026-03-10T12:00:00Z');

function image(filename = 'foto.jpg', width = 1080, height = 1350): PlatformMediaInput {
  return {
    filename,
    mimeType: 'image/jpeg',
    sizeBytes: 1_000_000,
    width,
    height,
    durationMs: null,
  };
}

function video(filename = 'video.mp4', seconds = 30): PlatformMediaInput {
  return {
    filename,
    mimeType: 'video/mp4',
    sizeBytes: 20_000_000,
    width: 1080,
    height: 1920,
    durationMs: seconds * 1000,
  };
}

const business = {
  accountType: AccountType.Business,
  connectionStatus: ConnectionStatus.Connected,
  username: 'acme',
  displayName: 'Acme',
};

function check(overrides: Partial<ComposerCheckInput> = {}): string[] {
  return composerBlockingIssues({
    type: PostType.FeedImage,
    media: [image()],
    account: business,
    clientHasAccounts: true,
    caption: 'Legenda',
    scheduledAt: '',
    timeZone: SP,
    now: NOW,
    ...overrides,
  });
}

describe('contadores da legenda (POSTS-035, POSTS-267, POSTS-268)', () => {
  it('"Olá @joao e @maria #um #dois #tres" → 34 caracteres, 3 hashtags, 2 menções', () => {
    const caption = 'Olá @joao e @maria #um #dois #tres';
    expect(captionLength(caption)).toBe(34);
    expect(hashtagCount(caption)).toBe(3);
    expect(mentionCount(caption)).toBe(2);
  });

  it('conta pontos de código (mb_strlen), não unidades UTF-16: emoji conta 1', () => {
    expect('😀'.length).toBe(2);
    expect(captionLength('😀😀 ok')).toBe(5);
  });

  it('hashtag aceita letras de qualquer alfabeto; não conta # colado em palavra', () => {
    expect(hashtagCount('#ação #café_2026 #日本 a#b ##x')).toBe(4);
    expect(hashtagCount('texto#colado')).toBe(0);
  });

  it('menção é só ASCII e não conta e-mail', () => {
    expect(mentionCount('@joão fala com @maria.silva e contato@acme.com')).toBe(2);
  });

  it('corte do feed em 125: 100 caracteres não cortam; 300 cortam; o preview mostra os 125 primeiros pontos de código', () => {
    expect(isCaptionTruncated('a'.repeat(100))).toBe(false);
    expect(isCaptionTruncated('a'.repeat(125))).toBe(false);
    expect(isCaptionTruncated('a'.repeat(300))).toBe(true);
    const emoji = '😀'.repeat(130);
    expect(Array.from(feedCaption(emoji))).toHaveLength(125);
    expect(feedCaption('curta')).toBe('curta');
  });

  it('marca o que passou do limite (2200, 30, 50)', () => {
    const counters = captionCounters(`${'#tag '.repeat(31)}${'@x '.repeat(51)}${'a'.repeat(2200)}`);
    expect(counters).toMatchObject({ lengthOver: true, hashtagsOver: true, mentionsOver: true });
    expect(captionCounters('ok')).toMatchObject({
      lengthOver: false,
      hashtagsOver: false,
      mentionsOver: false,
    });
  });
});

describe('lista "Resolva antes de enviar para aprovação" (POSTS-065, POSTS-122 a POSTS-131)', () => {
  it('post completo não tem bloqueio', () => {
    expect(check()).toEqual([]);
  });

  it('só texto: "Adicione ao menos uma mídia..." (POSTS-266)', () => {
    expect(check({ media: [] })).toEqual([COMPOSER_MESSAGES.noMedia]);
    expect(COMPOSER_MESSAGES.noMedia).toBe(
      'Adicione ao menos uma mídia: o Instagram não publica post só com texto.',
    );
  });

  it('acima do máximo diz sempre "itens", inclusive com 1 (POSTS-123, POSTS-223, MIDIA-374)', () => {
    expect(check({ media: [image('a.jpg'), image('b.jpg')] })).toEqual([
      'Imagem no feed aceita no máximo 1 itens.',
    ]);
    const eleven = Array.from({ length: 11 }, (_, i) => image(`m${i}.jpg`));
    expect(check({ type: PostType.Carousel, media: eleven })).toEqual([
      'Carrossel aceita no máximo 10 itens.',
    ]);
  });

  it('carrossel com um item só (POSTS-124, POSTS-271)', () => {
    expect(check({ type: PostType.Carousel, media: [image()] })).toEqual([
      'Carrossel precisa de pelo menos 2 itens; com um só, escolha Imagem ou Vídeo.',
    ]);
  });

  it('sem conta: o texto muda se o cliente não tem nenhuma conta (POSTS-125, POSTS-272)', () => {
    expect(check({ account: null, clientHasAccounts: false })).toEqual([
      'Este cliente ainda não tem conta do Instagram conectada. Conecte uma na página do cliente antes de agendar.',
    ]);
    expect(check({ account: null, clientHasAccounts: true })).toEqual([
      'Escolha a conta do Instagram que vai publicar este post.',
    ]);
  });

  it('legenda, hashtags e menções acima do limite (POSTS-126 a POSTS-128, POSTS-269)', () => {
    expect(check({ caption: 'a'.repeat(2300) })).toEqual([
      'A legenda tem 2300 caracteres; o limite é 2200.',
    ]);
    expect(check({ caption: Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' ') })).toEqual([
      'São 31 hashtags; o Instagram ignora tudo acima de 30.',
    ]);
    expect(check({ caption: Array.from({ length: 51 }, (_, i) => `@p${i}`).join(' ') })).toEqual([
      'São 51 menções; o limite é 50.',
    ]);
  });

  it('Story em conta Creator (POSTS-129, POSTS-273)', () => {
    expect(
      check({
        type: PostType.Story,
        media: [image('story.jpg', 1080, 1920)],
        account: { ...business, accountType: AccountType.Creator },
      }),
    ).toEqual(['Stories por API exigem conta Business. Esta conta é Creator.']);
    expect(
      check({ type: PostType.Story, media: [image('story.jpg', 1080, 1920)], account: business }),
    ).toEqual([]);
  });

  it('data no passado, inválida e vazia (POSTS-130, POSTS-305)', () => {
    expect(check({ scheduledAt: '2026-03-10T08:59' })).toEqual([
      'A data de agendamento já passou.',
    ]);
    expect(check({ scheduledAt: '2026-03-10T09:01' })).toEqual([]);
    expect(check({ scheduledAt: '2026-02-30T10:00' })).toEqual([
      'A data de agendamento não é válida.',
    ]);
    expect(check({ scheduledAt: '' })).toEqual([]);
  });

  it('erros de mídia da plataforma entram na lista, na ordem, depois dos demais (POSTS-131, MIDIA-055)', () => {
    const issues = check({
      account: null,
      media: [{ ...image('enorme.png'), mimeType: 'image/webp' }],
    });
    expect(issues).toEqual([
      'Escolha a conta do Instagram que vai publicar este post.',
      'enorme.png: o Instagram aceita apenas JPEG e PNG em imagens.',
    ]);
  });

  it('mídia que não combina com o tipo bloqueia (MIDIA-348, novo no webapp)', () => {
    expect(mediaKindErrors(PostType.Reel, [image('capa.jpg')])).toEqual([
      'capa.jpg: Reel precisa de um vídeo, e este arquivo é uma imagem. Troque o tipo para Imagem no feed, ou escolha um vídeo.',
    ]);
    expect(mediaKindErrors(PostType.FeedImage, [video('clipe.mp4')])).toEqual([
      'clipe.mp4: Imagem no feed precisa de uma imagem, e este arquivo é um vídeo. Troque o tipo para Vídeo no feed ou Reel, ou escolha uma imagem.',
    ]);
    expect(mediaKindErrors(PostType.Carousel, [image(), video()])).toEqual([]);
    expect(mediaKindErrors(PostType.Story, [video()])).toEqual([]);
    expect(check({ type: PostType.Reel, media: [video('clipe.mp4', 30)] })).toEqual([]);
  });

  it('trocar o tipo reavalia as regras com as mesmas mídias (MIDIA-374)', () => {
    const vertical = image('vertical.jpg', 1080, 1920);
    expect(check({ type: PostType.Story, media: [vertical] })).toEqual([]);
    expect(check({ type: PostType.FeedImage, media: [vertical] })).toEqual([
      'vertical.jpg: proporção 9:16 fora do aceito pelo feed (entre 4:5 e 1.91:1). Recorte antes de agendar.',
    ]);
  });

  it('avisos: 9:16 em Story e conta sem conexão (MIDIA-045, POSTS-246)', () => {
    expect(
      composerWarnings({
        type: PostType.Story,
        media: [image('quadrada.jpg', 1080, 1080)],
        account: { ...business, connectionStatus: ConnectionStatus.Expired },
      }),
    ).toEqual([
      'A conta @acme está com "Token expirado": reconecte a conta antes da data de publicação, senão o post não sai.',
      'quadrada.jpg: Stories ficam melhores em 9:16; esta mídia está em 1:1.',
    ]);
    expect(
      composerWarnings({ type: PostType.FeedImage, media: [image()], account: business }),
    ).toEqual([]);
  });
});

describe('escolha e ordem das mídias (POSTS-068, POSTS-069, POSTS-132, POSTS-270)', () => {
  it('a 11ª mídia do carrossel é recusada com a mensagem do campo e a lista fica em 10', () => {
    let selected: string[] = [];
    let error: string | null = null;
    for (let i = 0; i < 11; i++) {
      ({ selected, error } = toggleMediaSelection(selected, `M${i}`, PostType.Carousel));
    }
    expect(selected).toHaveLength(10);
    expect(error).toBe('Carrossel aceita no máximo 10 itens. Remova um antes de adicionar outro.');
  });

  it('clicar de novo remove e as posições andam; no tipo de 1 item, a 2ª é recusada', () => {
    expect(toggleMediaSelection(['A', 'B', 'C'], 'B', PostType.Carousel)).toEqual({
      selected: ['A', 'C'],
      error: null,
    });
    expect(toggleMediaSelection(['A'], 'B', PostType.Reel)).toEqual({
      selected: ['A'],
      error: mediaLimitMessage(PostType.Reel),
    });
    expect(mediaLimitMessage(PostType.Reel)).toBe(
      'Reel aceita no máximo 1 itens. Remova um antes de adicionar outro.',
    );
  });

  it('mover uma posição para a esquerda/direita; índice inexistente não muda nada', () => {
    expect(moveMediaItem(['A', 'B', 'C'], 1, 0)).toEqual(['B', 'A', 'C']);
    expect(moveMediaItem(['A', 'B', 'C'], 1, 2)).toEqual(['A', 'C', 'B']);
    expect(moveMediaItem(['A', 'B', 'C'], 0, 2)).toEqual(['B', 'C', 'A']);
    expect(moveMediaItem(['A', 'B'], 0, 5)).toEqual(['A', 'B']);
    expect(moveMediaItem(['A', 'B'], -1, 0)).toEqual(['A', 'B']);
  });
});

describe('conjuntos de hashtags (POSTS-070, POSTS-085, POSTS-311)', () => {
  it('normalize: "Marketing, #conteudo  #Marketing" → #marketing, #conteudo', () => {
    expect(normalizeHashtags('Marketing, #conteudo  #Marketing')).toEqual([
      '#marketing',
      '#conteudo',
    ]);
    expect(normalizeHashtags('#café, ##verão!, a-b, ok_1')).toEqual(['#café', '#ok_1']);
  });

  it('aplica com uma linha em branco; sem duplicar o que a legenda já tem', () => {
    expect(applyHashtagSet('  Bom dia', ['#marketing', '#conteudo'])).toBe(
      '  Bom dia\n\n#marketing #conteudo',
    );
    expect(applyHashtagSet('', ['#a', '#b'])).toBe('#a #b');
    const once = applyHashtagSet('Oi', ['#a', '#b']);
    expect(applyHashtagSet(once, ['#A', '#b'])).toBe(once);
    expect(applyHashtagSet('Oi #a  ', ['#a', '#c'])).toBe('Oi #a\n\n#c');
  });
});

describe('contas e preview (POSTS-171, POSTS-180, POSTS-312)', () => {
  it('handle: @usuário, senão o nome de exibição, senão "conta"', () => {
    expect(accountHandle({ username: 'acme', displayName: 'Acme' })).toBe('@acme');
    expect(accountHandle({ username: null, displayName: 'Acme Café' })).toBe('Acme Café');
    expect(accountHandle({ username: '', displayName: null })).toBe('conta');
    expect(
      accountOptionLabel({ username: 'acme', displayName: null, accountType: AccountType.Creator }),
    ).toBe('@acme · Creator');
  });

  it('preview usa o usuário sem "@" e "suaconta" sem conta ou sem usuário', () => {
    expect(previewUsername({ username: 'acme', displayName: 'Acme' })).toBe('acme');
    expect(previewUsername({ username: null, displayName: 'Acme' })).toBe('suaconta');
    expect(previewUsername(null)).toBe('suaconta');
    expect(previewInitial('Ébano')).toBe('É');
  });
});

describe('agendamento no fuso do cliente (POSTS-064, POSTS-274, POSTS-333, POSTS-339)', () => {
  it('"2026-03-15T18:00" em Brasília → 21:00 UTC e o texto local e UTC', () => {
    const utc = localInputToUtc('2026-03-15T18:00', SP);
    expect(utc?.toISOString()).toBe('2026-03-15T21:00:00.000Z');
    expect(scheduleHint('2026-03-15T18:00', SP)).toBe(
      '15/03/2026 18:00 (horário de Brasília) — 15/03/2026 21:00 UTC',
    );
    expect(toLocalInputIn(utc, SP)).toBe('2026-03-15T18:00');
  });

  it('outro fuso: o nome sem "_"; vazio ou inválido não tem texto', () => {
    expect(scheduleHint('2026-07-01T09:30', 'America/New_York')).toBe(
      '01/07/2026 09:30 (America/New York) — 01/07/2026 13:30 UTC',
    );
    expect(scheduleHint('', SP)).toBeNull();
    expect(scheduleHint('amanhã', SP)).toBeNull();
    expect(formatLocalWithUtcIn(null, SP)).toBe('—');
  });

  it('só o formato do datetime-local passa: nada de texto livre nem fuso explícito', () => {
    for (const value of ['next monday', '2026-03', '2026-03-15T18:00Z', '2026-03-15 18:00', '']) {
      expect(localInputToUtc(value, SP), value).toBeNull();
    }
    expect(localInputToUtc('2026-02-29T10:00', SP)).toBeNull();
    expect(localInputToUtc('2026-03-15T24:00', SP)).toBeNull();
  });

  it('horário de verão: o inexistente avança pelo salto; o repetido fica com a 1ª ocorrência', () => {
    // Nova York, 08/03/2026: o relógio pula de 02:00 para 03:00.
    expect(localInputToUtc('2026-03-08T02:30', 'America/New_York')?.toISOString()).toBe(
      '2026-03-08T07:30:00.000Z',
    );
    expect(scheduleHint('2026-03-08T02:30', 'America/New_York')).toBe(
      '08/03/2026 03:30 (America/New York) — 08/03/2026 07:30 UTC',
    );
    // 01/11/2026: 01:30 acontece duas vezes; vale a primeira (horário de verão, UTC−4).
    expect(localInputToUtc('2026-11-01T01:30', 'America/New_York')?.toISOString()).toBe(
      '2026-11-01T05:30:00.000Z',
    );
  });

  it('horário repetido: o post gravado na 2ª ocorrência mantém a data quando o texto não muda (POSTS-333)', () => {
    const NY = 'America/New_York';
    // 01/11/2026 06:30 UTC = 01:30 EST, a segunda vez que o relógio marca 01:30.
    const second = new Date('2026-11-01T06:30:00Z');
    const shown = toLocalInputIn(second, NY);
    expect(shown).toBe('2026-11-01T01:30');
    // Sem a data gravada, o texto vira a 1ª ocorrência (1 h antes): era o defeito.
    expect(localInputToUtc(shown, NY)?.toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(resolveLocalInput(shown, NY, second)).toBe(second);
    expect(resolveLocalInput(`${shown}:00`, NY, second)).toBe(second);
    expect(scheduleHint(shown, NY, second)).toBe(
      '01/11/2026 01:30 (America/New York) — 01/11/2026 06:30 UTC',
    );
    // Outro texto é conversão normal; data gravada com segundos continua a mesma.
    expect(resolveLocalInput('2026-11-01T01:31', NY, second)?.toISOString()).toBe(
      '2026-11-01T05:31:00.000Z',
    );
    const withSeconds = new Date('2026-03-15T21:00:37Z');
    expect(resolveLocalInput('2026-03-15T18:00', SP, withSeconds)).toBe(withSeconds);
    expect(resolveLocalInput('2026-03-15T18:00', SP, null)?.toISOString()).toBe(
      '2026-03-15T21:00:00.000Z',
    );
    // A lista de bloqueios usa a mesma regra ("já passou" pela data gravada).
    // A lista de bloqueios usa a mesma regra: às 06:00 UTC a data gravada (06:30) não passou.
    const blockers = check({
      scheduledAt: shown,
      currentScheduledAt: second,
      timeZone: NY,
      now: new Date('2026-11-01T06:00:00Z'),
    });
    expect(blockers).not.toContain(COMPOSER_MESSAGES.datePast);
    expect(
      check({ scheduledAt: shown, timeZone: NY, now: new Date('2026-11-01T06:00:00Z') }),
    ).toContain(COMPOSER_MESSAGES.datePast);
  });

  it('fora da faixa que o banco grava (ano de 5 dígitos em UTC, ano < 1000): não é válida, nunca erro de banco', () => {
    expect(localInputToUtc('9999-12-31T20:59', SP)?.toISOString()).toBe('9999-12-31T23:59:00.000Z');
    expect(localInputToUtc('9999-12-31T21:00', SP)).toBeNull();
    expect(localInputToUtc('0999-12-31T10:00', 'UTC')).toBeNull();
    expect(localInputToUtc('0050-01-01T10:00', 'UTC')).toBeNull();
    expect(localInputToUtc('1000-01-01T00:00', 'UTC')?.toISOString()).toBe(
      '1000-01-01T00:00:00.000Z',
    );
    expect(scheduleHint('9999-12-31T21:00', SP)).toBeNull();
    expect(isStorableInstant(new Date('invalid'))).toBe(false);
    expect(isStorableInstant(new Date(Date.UTC(10000, 0, 1)))).toBe(false);
    expect(isStorableInstant(new Date('2026-03-15T21:00:00Z'))).toBe(true);
    expect(check({ scheduledAt: '9999-12-31T21:00' })).toContain(COMPOSER_MESSAGES.dateInvalid);
  });

  it('a data é guardada e comparada no minuto (segundos não contam)', () => {
    const withSeconds = new Date('2026-03-15T21:00:37.123Z');
    expect(truncateToMinute(withSeconds).toISOString()).toBe('2026-03-15T21:00:00.000Z');
    expect(sameMinute(withSeconds, new Date('2026-03-15T21:00:00Z'))).toBe(true);
    expect(sameMinute(withSeconds, new Date('2026-03-15T21:01:00Z'))).toBe(false);
    expect(sameMinute(null, null)).toBe(true);
    expect(sameMinute(null, withSeconds)).toBe(false);
  });
});

describe('melhores horários (POSTS-082, POSTS-083, POSTS-177, POSTS-299)', () => {
  function measured(count: number, iso: string, rate: number): MeasuredPost[] {
    return Array.from({ length: count }, () => ({
      publishedAt: new Date(iso),
      engagementRate: rate,
    }));
  }

  it('com 29 posts medidos não sugere nada', () => {
    expect(bestPostingHours(measured(29, '2026-01-10T21:00:00Z', 8), SP)).toEqual([]);
  });

  it('com 31 (29 às 21:00 UTC com 8,0% e 2 às 12:00 UTC com 1,0%): 18h e depois 09h, no fuso do cliente', () => {
    const posts = [
      ...measured(29, '2026-01-10T21:00:00Z', 8),
      ...measured(2, '2026-01-11T12:00:00Z', 1),
    ];
    const hours = bestPostingHours(posts, SP);
    expect(hours).toEqual([
      { hour: 18, engagement: 8, posts: 29 },
      { hour: 9, engagement: 1, posts: 2 },
    ]);
    expect(bestHoursSentence(hours)).toBe(
      'Melhores horários desta conta pelo histórico: 18h (8,0% de engajamento), 09h (1,0% de engajamento).',
    );
  });

  it('média com 2 casas, descarta hora com 1 post, devolve as 3 melhores', () => {
    const posts = [
      ...measured(10, '2026-01-10T13:00:00Z', 2.345),
      ...measured(10, '2026-01-10T14:00:00Z', 3.111),
      ...measured(9, '2026-01-10T15:00:00Z', 1.5),
      ...measured(1, '2026-01-10T16:00:00Z', 99),
      { publishedAt: new Date('2026-01-10T17:00:00Z'), engagementRate: 5 },
      { publishedAt: new Date('2026-01-10T17:30:00Z'), engagementRate: 6 },
    ];
    const hours = bestPostingHours(posts, SP);
    expect(hours.map((item) => item.hour)).toEqual([14, 11, 10]);
    expect(hours[0]).toEqual({ hour: 14, engagement: 5.5, posts: 2 });
    expect(hours[1]).toEqual({ hour: 11, engagement: 3.11, posts: 10 });
    expect(hours[2]).toEqual({ hour: 10, engagement: 2.35, posts: 10 });
  });

  it('empate no engajamento: a hora menor vem antes, qualquer que seja a ordem de chegada; o número de posts não desempata (METRICAS-283)', () => {
    const posts = [
      ...measured(20, '2026-01-10T23:00:00Z', 4), // 20h no fuso do cliente, 20 posts
      ...measured(8, '2026-01-10T12:00:00Z', 4), // 09h, 8 posts
      ...measured(2, '2026-01-10T15:00:00Z', 1), // 12h
    ];
    const expected = [
      { hour: 9, engagement: 4, posts: 8 },
      { hour: 20, engagement: 4, posts: 20 },
      { hour: 12, engagement: 1, posts: 2 },
    ];
    expect(bestPostingHours(posts, SP)).toEqual(expected);
    expect(bestPostingHours([...posts].reverse(), SP)).toEqual(expected);
  });

  it('sem base, a frase diz "indisponível" e quanto falta (não inventa horário)', () => {
    expect(bestHoursSentence([])).toBeNull();
    expect(bestHoursUnavailableSentence(0)).toBe(
      'Melhores horários: indisponível. A conta ainda não tem post publicado com métricas; a sugestão aparece a partir de 30.',
    );
    expect(bestHoursUnavailableSentence(12)).toBe(
      'Melhores horários: indisponível. A conta tem 12 posts publicados com métricas; a sugestão aparece a partir de 30 (faltam 18).',
    );
    expect(bestHoursUnavailableSentence(40)).toContain('nenhum horário reúne ao menos 2 posts');
  });
});

describe('composer vazio e cortes de texto', () => {
  it('composer vazio: sem legenda, comentário, mídia nem data (tipo e conta não contam)', () => {
    expect(isComposerEmpty({ caption: '  ', firstComment: '', media: [], scheduledAt: '' })).toBe(
      true,
    );
    expect(isComposerEmpty({ caption: 'Oi', firstComment: '', media: [], scheduledAt: '' })).toBe(
      false,
    );
    expect(isComposerEmpty({ caption: '', firstComment: '', media: ['X'], scheduledAt: '' })).toBe(
      false,
    );
  });

  it('Str::limit: cabe sai inteiro; passa corta pela largura, apara e põe "..."', () => {
    expect(limitText('Legenda curta', 70)).toBe('Legenda curta');
    expect(limitText('abcde fghij', 6)).toBe('abcde...');
    expect(displayWidth('日本語')).toBe(6);
    expect(limitText('日本語のテキスト', 5)).toBe('日本...');
  });
});

describe('histórico de versões da página do post (B-05)', () => {
  it('teto de 20 e a frase só quando há mais versões do que as mostradas', () => {
    expect(VERSIONS_PER_POST).toBe(20);
    expect(versionsShownNote(20, 61)).toBe('Mostrando as 20 versões mais recentes de 61.');
    expect(versionsShownNote(20, 21)).toBe('Mostrando as 20 versões mais recentes de 21.');
    expect(versionsShownNote(20, 20)).toBeNull();
    expect(versionsShownNote(3, 3)).toBeNull();
    expect(versionsShownNote(0, 0)).toBeNull();
  });
});

describe('composer restaurado pelo histórico (VS-03)', () => {
  it('relê quando esta aba já gravou um token mais novo que o dos dados da tela', () => {
    expect(composerDataBehindSavedHere(5, 3)).toBe(true);
  });

  it('não relê com dados iguais ou mais novos, sem gravação nesta aba, ou no post novo', () => {
    expect(composerDataBehindSavedHere(3, 3)).toBe(false);
    // Outra pessoa gravou depois: os dados já vêm mais novos que o que esta aba gravou.
    expect(composerDataBehindSavedHere(3, 4)).toBe(false);
    expect(composerDataBehindSavedHere(undefined, 3)).toBe(false);
    expect(composerDataBehindSavedHere(3, null)).toBe(false);
  });

  it('o "Novo post" montado no endereço de edição (salvamento automático + Voltar) relê', () => {
    expect(newComposerOverSavedPost('/painel/posts/01JABCDEFGHJKMNPQRSTVWXYZ0/editar')).toBe(true);
    expect(newComposerOverSavedPost('/painel/posts/01JABCDEFGHJKMNPQRSTVWXYZ0/editar/')).toBe(true);
  });

  it('no endereço do post novo, de outra tela ou no servidor, não relê', () => {
    expect(newComposerOverSavedPost('/painel/posts/novo')).toBe(false);
    expect(newComposerOverSavedPost('/painel/posts/01JABCDEFGHJKMNPQRSTVWXYZ0')).toBe(false);
    expect(newComposerOverSavedPost('/painel/clientes/01JABCDEFGHJKMNPQRSTVWXYZ0/editar')).toBe(
      false,
    );
    expect(newComposerOverSavedPost(null)).toBe(false);
  });
});

describe('bloqueios com a publicação automática desligada (Fase 1, o organizador; ARQUITETURA §34)', () => {
  it('sem conta não bloqueia, nem com o cliente sem conta nenhuma; Story em conta Creator também não', () => {
    const organizer = { instagramEnabled: false } as const;
    expect(check({ ...organizer, account: null, clientHasAccounts: true })).not.toContain(
      COMPOSER_MESSAGES.chooseAccount,
    );
    expect(check({ ...organizer, account: null, clientHasAccounts: false })).not.toContain(
      COMPOSER_MESSAGES.noAccountAtAll,
    );
    expect(
      check({
        ...organizer,
        type: 'story',
        account: {
          accountType: 'creator',
          connectionStatus: 'connected',
          username: 'acme',
          displayName: null,
        },
      }),
    ).not.toContain(COMPOSER_MESSAGES.storyNeedsBusiness);
    // Ligada (o padrão), o comportamento do Laravel continua.
    expect(check({ account: null, clientHasAccounts: false })).toContain(
      COMPOSER_MESSAGES.noAccountAtAll,
    );
  });

  it('a data é a "data planejada" nas mensagens; mídia continua obrigatória', () => {
    const past = check({ instagramEnabled: false, scheduledAt: '2000-01-01T10:00' });
    expect(past).toContain(COMPOSER_MESSAGES.plannedDatePast);
    expect(past).not.toContain(COMPOSER_MESSAGES.datePast);
    expect(check({ instagramEnabled: false, media: [] })).toContain(COMPOSER_MESSAGES.noMedia);
  });

  it('conta desconectada não gera aviso: a conexão só importa para a publicação automática', () => {
    const account = {
      accountType: 'business',
      connectionStatus: 'expired',
      username: 'acme',
      displayName: null,
    } as const;
    expect(composerWarnings({ type: 'feed_image', media: [], account })).toHaveLength(1);
    expect(
      composerWarnings({ type: 'feed_image', media: [], account, instagramEnabled: false }),
    ).toEqual([]);
  });
});
