import { describe, expect, it } from 'vitest';
import { InstagramApiError } from '@/server/integrations/instagram/errors';
import { MediaBridgeError } from '@/server/modules/media/public-url';
import {
  isPermanentPublishError,
  mediaPublishUnanswered,
  PublishingFailedError,
  publishFailureMessage,
} from '@/server/modules/publishing/errors';
import { ApprovalStatus, PostStatus, PostType } from '@/shared/enums';
import { type ContainerContent, containerContentKey } from '@/shared/rules/post-lifecycle';
import {
  attemptsExhaustedMessage,
  attemptsLabel,
  backoffMinutesAfter,
  ContainerData,
  containerParams,
  containerRejectedMessage,
  createContainerDecision,
  type EngineEvaluatedPost,
  failureOutcome,
  hasUnconfirmedPublish,
  isCurrentQuotaWindow,
  isQuotaExhausted,
  nextAttemptAt,
  nextFreeWindowStart,
  PUBLISH_UNCONFIRMED_META_KEY,
  PUBLISHING_ENGINE,
  PUBLISHING_MESSAGES,
  processingDeadlinePassed,
  publishingLimitFromApi,
  publishOutcomeUnknown,
  quotaExhaustedMessage,
  quotaRemaining,
  retryWouldDuplicate,
  safePermalink,
} from '@/shared/rules/publishing';

// tests/Unit/Publishing (INSTAGRAM-331 a INSTAGRAM-333) e as regras puras do motor: parâmetros
// do container, cota, decisão de rodar, classificação e mensagens. Relógio sempre injetado.

const NOON = new Date('2026-12-10T12:00:00Z');

describe('backoff (PublishBackoffTest)', () => {
  it('degraus de 1m, 5m, 15m, 1h e 4h (INSTAGRAM-331, INSTAGRAM-107)', () => {
    expect([1, 2, 3, 4, 5].map(backoffMinutesAfter)).toEqual([1, 5, 15, 60, 240]);
  });

  it('fora da tabela repete o último degrau e nunca quebra (INSTAGRAM-332)', () => {
    expect(backoffMinutesAfter(6)).toBe(240);
    expect(backoffMinutesAfter(99)).toBe(240);
    expect(backoffMinutesAfter(0)).toBe(1);
    expect(backoffMinutesAfter(-3)).toBe(1);
  });

  it('próxima tentativa a partir de um instante, sem mudar a origem (INSTAGRAM-333)', () => {
    const from = new Date(NOON);
    expect(nextAttemptAt(1, from).toISOString()).toBe('2026-12-10T12:01:00.000Z');
    expect(nextAttemptAt(5, from).toISOString()).toBe('2026-12-10T16:00:00.000Z');
    expect(from.toISOString()).toBe(NOON.toISOString());
  });

  it('conta a falha: a 6ª transitória é definitiva; permanente nunca tem próxima tentativa (INSTAGRAM-021, INSTAGRAM-102, INSTAGRAM-103)', () => {
    expect(failureOutcome(0, false, NOON)).toEqual({
      attempts: 1,
      exhausted: false,
      definitive: false,
      nextAttemptAt: new Date('2026-12-10T12:01:00Z'),
    });
    expect(failureOutcome(4, false, NOON)).toMatchObject({ attempts: 5, definitive: false });
    expect(failureOutcome(5, false, NOON)).toEqual({
      attempts: 6,
      exhausted: true,
      definitive: true,
      nextAttemptAt: null,
    });
    expect(failureOutcome(0, true, NOON)).toEqual({
      attempts: 1,
      exhausted: false,
      definitive: true,
      nextAttemptAt: null,
    });
    expect(attemptsLabel(3)).toBe('Tentativa 3 de 6');
  });
});

describe('parâmetros do container (MediaContainerData)', () => {
  it('imagem de feed sem media_type; campo nulo e legenda vazia não vão (INSTAGRAM-075, INSTAGRAM-080)', () => {
    expect(containerParams(ContainerData.image('https://a/m/1.jpg', 'Oi'))).toEqual({
      image_url: 'https://a/m/1.jpg',
      caption: 'Oi',
    });
    expect(containerParams(ContainerData.image('https://a/m/1.jpg', ''))).toEqual({
      image_url: 'https://a/m/1.jpg',
    });
    expect(containerParams(ContainerData.image('https://a/m/1.jpg', null))).toEqual({
      image_url: 'https://a/m/1.jpg',
    });
  });

  it('reel com thumb_offset inteiro; story sem legenda; filho de vídeo VIDEO; pai com children por vírgula (INSTAGRAM-076 a INSTAGRAM-079)', () => {
    expect(
      containerParams(
        ContainerData.reel('https://a/m/v.mp4', { caption: 'R', thumbOffsetMs: 1500.7 }),
      ),
    ).toEqual({
      media_type: 'REELS',
      video_url: 'https://a/m/v.mp4',
      caption: 'R',
      thumb_offset: 1500,
    });
    expect(containerParams(ContainerData.story({ imageUrl: 'https://a/m/s.jpg' }))).toEqual({
      media_type: 'STORIES',
      image_url: 'https://a/m/s.jpg',
    });
    expect(containerParams(ContainerData.carouselItem({ videoUrl: 'https://a/m/v.mp4' }))).toEqual({
      media_type: 'VIDEO',
      video_url: 'https://a/m/v.mp4',
      is_carousel_item: true,
    });
    expect(containerParams(ContainerData.carouselItem({ imageUrl: 'https://a/m/i.jpg' }))).toEqual({
      image_url: 'https://a/m/i.jpg',
      is_carousel_item: true,
    });
    expect(containerParams(ContainerData.carousel(['111', '222'], 'Legenda'))).toEqual({
      media_type: 'CAROUSEL',
      children: '111,222',
      caption: 'Legenda',
    });
  });
});

describe('cota (PublishingLimit e janela)', () => {
  it('restante e esgotada; leitura da API com padrões e sem inventar número (INSTAGRAM-019, INSTAGRAM-116)', () => {
    expect(quotaRemaining({ quotaUsage: 3, quotaTotal: 50 })).toBe(47);
    expect(quotaRemaining({ quotaUsage: 60, quotaTotal: 50 })).toBe(0);
    expect(isQuotaExhausted({ quotaUsage: 50, quotaTotal: 50 })).toBe(true);
    expect(isQuotaExhausted({ quotaUsage: 49, quotaTotal: 50 })).toBe(false);
    expect(publishingLimitFromApi({})).toEqual({
      quotaUsage: 0,
      quotaTotal: 50,
      quotaDurationSeconds: 86_400,
    });
    expect(
      publishingLimitFromApi({
        data: [{ quota_usage: '7', config: { quota_total: 25, quota_duration: 3600 } }],
      }),
    ).toEqual({ quotaUsage: 7, quotaTotal: 25, quotaDurationSeconds: 3600 });
  });

  it('próxima janela livre = início da janela (ou agora no início do minuto) + duração + 1 min; janela corrente (INSTAGRAM-112, INSTAGRAM-114)', () => {
    const now = new Date('2026-12-10T12:00:42Z');
    expect(nextFreeWindowStart(null, now, 86_400).toISOString()).toBe('2026-12-11T12:01:00.000Z');
    expect(nextFreeWindowStart(new Date('2026-12-10T08:30:00Z'), now, 86_400).toISOString()).toBe(
      '2026-12-11T08:31:00.000Z',
    );
    expect(isCurrentQuotaWindow(new Date('2026-12-09T12:00:43Z'), now, 86_400)).toBe(true);
    expect(isCurrentQuotaWindow(new Date('2026-12-09T12:00:42Z'), now, 86_400)).toBe(false);
  });

  it('mensagem de cota esgotada com o horário no fuso do cliente (INSTAGRAM-155)', () => {
    expect(
      quotaExhaustedMessage('@loja', 50, new Date('2026-12-11T12:01:00Z'), 'America/Manaus'),
    ).toBe(
      'A conta @loja atingiu o limite de 50 publicações em 24h do Instagram. O post foi reagendado automaticamente para 11/12/2026 08:01.',
    );
  });
});

describe('decisão de rodar o create-container (shouldRun)', () => {
  const base: EngineEvaluatedPost = {
    status: PostStatus.Scheduled,
    approvalStatus: ApprovalStatus.Approved,
    currentVersion: 1,
    approvedVersion: 1,
    scheduledAt: new Date(NOON.getTime() - 1000),
    nextAttemptAt: null,
    publishAttempts: 0,
    lastErrorIsPermanent: false,
    externalContainerId: null,
    externalPostId: null,
  };

  it('publicado não roda; publicando com container não roda e sem container roda (INSTAGRAM-058, INSTAGRAM-118)', () => {
    expect(createContainerDecision({ ...base, status: PostStatus.Published }, NOON)).toEqual({
      run: false,
      reason: 'published',
    });
    expect(
      createContainerDecision(
        { ...base, status: PostStatus.Publishing, externalContainerId: '1' },
        NOON,
      ),
    ).toEqual({ run: false, reason: 'in_flight' });
    expect(createContainerDecision({ ...base, status: PostStatus.Publishing }, NOON)).toEqual({
      run: true,
    });
  });

  it('versão aprovada ≠ atual não roda; sem aprovação exigida roda; data futura não roda (INSTAGRAM-055, INSTAGRAM-054)', () => {
    expect(createContainerDecision({ ...base, currentVersion: 2 }, NOON)).toEqual({
      run: false,
      reason: 'approval',
    });
    expect(
      createContainerDecision(
        {
          ...base,
          approvalStatus: ApprovalStatus.NotRequired,
          approvedVersion: null,
          currentVersion: 3,
        },
        NOON,
      ),
    ).toEqual({ run: true });
    expect(
      createContainerDecision({ ...base, scheduledAt: new Date(NOON.getTime() + 1000) }, NOON),
    ).toEqual({ run: false, reason: 'not_due' });
    expect(createContainerDecision({ ...base, scheduledAt: NOON }, NOON)).toEqual({ run: true });
  });

  it('falhou só roda transitório, com tentativa sobrando e a nova tentativa vencida (INSTAGRAM-054)', () => {
    const failed = {
      ...base,
      status: PostStatus.Failed,
      publishAttempts: 2,
      nextAttemptAt: NOON,
    };
    expect(createContainerDecision(failed, NOON)).toEqual({ run: true });
    expect(createContainerDecision({ ...failed, lastErrorIsPermanent: true }, NOON).run).toBe(
      false,
    );
    expect(createContainerDecision({ ...failed, publishAttempts: 6 }, NOON).run).toBe(false);
    expect(createContainerDecision({ ...failed, publishAttempts: 5 }, NOON).run).toBe(true);
    expect(
      createContainerDecision({ ...failed, nextAttemptAt: new Date(NOON.getTime() + 1) }, NOON).run,
    ).toBe(false);
    expect(createContainerDecision({ ...failed, nextAttemptAt: null }, NOON).run).toBe(false);
    expect(createContainerDecision({ ...base, status: PostStatus.Draft }, NOON)).toEqual({
      run: false,
      reason: 'status',
    });
  });

  it('falhou com a nova tentativa vencida mas reagendado para o futuro não roda; sem data roda (INSTAGRAM-058, INSTAGRAM-307)', () => {
    const failed = {
      ...base,
      status: PostStatus.Failed,
      publishAttempts: 1,
      nextAttemptAt: new Date(NOON.getTime() - 60_000),
    };
    expect(
      createContainerDecision({ ...failed, scheduledAt: new Date(NOON.getTime() + 60_000) }, NOON),
    ).toEqual({ run: false, reason: 'not_retryable' });
    expect(createContainerDecision({ ...failed, scheduledAt: null }, NOON)).toEqual({ run: true });
    expect(createContainerDecision({ ...failed, scheduledAt: NOON }, NOON)).toEqual({ run: true });
    expect(createContainerDecision({ ...base, status: PostStatus.AwaitingClient }, NOON)).toEqual({
      run: false,
      reason: 'status',
    });
  });

  it('prazo de processamento: 5 min desde a criação do container; sem data nunca estoura (INSTAGRAM-085, INSTAGRAM-230)', () => {
    expect(PUBLISHING_ENGINE.processingTimeoutMinutes).toBe(5);
    expect(processingDeadlinePassed(new Date(NOON.getTime() - 5 * 60_000), NOON)).toBe(true);
    expect(processingDeadlinePassed(new Date(NOON.getTime() - 5 * 60_000 + 1), NOON)).toBe(false);
    expect(processingDeadlinePassed(null, NOON)).toBe(false);
  });
});

describe('classificação e mensagens do motor', () => {
  it('API pela tabela de códigos, falha do motor pela que carrega, ponte sempre permanente, o resto transitório (INSTAGRAM-101)', () => {
    expect(
      isPermanentPublishError(new InstagramApiError('x', { apiCode: 190, httpStatus: 400 })),
    ).toBe(true);
    expect(
      isPermanentPublishError(new InstagramApiError('x', { apiCode: 190, httpStatus: 503 })),
    ).toBe(false);
    expect(
      isPermanentPublishError(new InstagramApiError('x', { apiCode: 4, httpStatus: 400 })),
    ).toBe(false);
    expect(isPermanentPublishError(PublishingFailedError.containerTimedOut())).toBe(false);
    expect(isPermanentPublishError(PublishingFailedError.containerRejected(null))).toBe(true);
    expect(isPermanentPublishError(MediaBridgeError.sourceMissing({ filename: 'a.jpg' }))).toBe(
      true,
    );
    expect(isPermanentPublishError(new TypeError('boom'))).toBe(false);
  });

  it('media_publish sem resposta × recusado: rede, prazo, 5xx, 2xx malformado, 4xx sem corpo da Graph API e códigos 1/2 não dizem se publicou; outro 4xx da Graph API é recusa (M10)', () => {
    const api = (fields: ConstructorParameters<typeof InstagramApiError>[1]) =>
      new InstagramApiError('x', fields);
    // Sem resposta: a Meta pode ter publicado.
    expect(mediaPublishUnanswered(InstagramApiError.network('TempoLimiteEsgotado', 'prazo'))).toBe(
      true,
    );
    expect(mediaPublishUnanswered(InstagramApiError.malformed('resposta sem id'))).toBe(true);
    expect(mediaPublishUnanswered(api({ apiCode: 2, httpStatus: 500 }))).toBe(true);
    expect(mediaPublishUnanswered(api({ apiCode: 4, httpStatus: 503 }))).toBe(true);
    expect(mediaPublishUnanswered(api({ apiCode: null, httpStatus: 400 }))).toBe(true);
    expect(mediaPublishUnanswered(api({ apiCode: 1, httpStatus: 400 }))).toBe(true);
    expect(mediaPublishUnanswered(api({ apiCode: 2, httpStatus: 400 }))).toBe(true);
    expect(mediaPublishUnanswered(new TypeError('boom'))).toBe(true);
    // Recusa: a Meta respondeu que não publicou.
    for (const code of [4, 17, 32, 613, 9007, 190, 10, 100, 24, 36]) {
      expect(mediaPublishUnanswered(api({ apiCode: code, httpStatus: 400 }))).toBe(false);
    }
    expect(mediaPublishUnanswered(api({ apiCode: 4, httpStatus: 429 }))).toBe(false);
  });

  it('mensagens para o post: 190 e 10 com o @, sem conta "a conta", exceção qualquer sem o texto cru (INSTAGRAM-152, INSTAGRAM-154)', () => {
    expect(
      publishFailureMessage(new InstagramApiError('x', { apiCode: 190, httpStatus: 400 }), '@loja'),
    ).toBe(
      'O acesso da conta @loja foi revogado ou expirou. Reconecte a conta em Integrações e reagende o post.',
    );
    expect(
      publishFailureMessage(new InstagramApiError('x', { apiCode: 10, httpStatus: 403 }), null),
    ).toBe(
      'A conta a conta não concedeu as permissões necessárias. Reconecte a conta em Integrações aceitando todas as permissões.',
    );
    expect(publishFailureMessage(new Error('token IGAAsegredo vazou'), '@loja')).toBe(
      'Erro inesperado ao publicar. O sistema vai tentar de novo; se persistir, fale com o suporte.',
    );
    expect(containerRejectedMessage(null)).toBe(
      'O Instagram recusou a mídia deste post. Confira formato, proporção e duração, substitua o arquivo e reagende.',
    );
    expect(containerRejectedMessage('  motivo  ')).toBe(
      'O Instagram recusou a mídia deste post ("motivo"). Confira formato, proporção e duração, substitua o arquivo e reagende.',
    );
    expect(attemptsExhaustedMessage(6, 'Erro X.')).toBe(
      'Falhou 6 vezes seguidas; o sistema parou de tentar. Último erro: Erro X. Corrija e reagende o post.',
    );
  });

  it('link "Ver no Instagram" só com https do instagram.com (INSTAGRAM-213)', () => {
    expect(safePermalink('https://www.instagram.com/p/abc/')).toBe(
      'https://www.instagram.com/p/abc/',
    );
    expect(safePermalink('javascript:alert(1)')).toBeNull();
    expect(safePermalink('https://instagram.com.evil.test/p/')).toBeNull();
    expect(safePermalink(null)).toBeNull();
  });
});

describe('container mantido e "Publicar de novo"', () => {
  const content: ContainerContent = {
    type: PostType.FeedImage,
    caption: 'Legenda',
    socialAccountId: 7,
    media: [
      { mediaAssetId: 2, position: 1, thumbnailOffsetMs: null, coverPath: null },
      { mediaAssetId: 1, position: 0, thumbnailOffsetMs: null, coverPath: null },
    ],
  };

  it('a chave do container muda com tipo, legenda, conta, mídia, ordem, quadro e capa; não depende da ordem da lista (INSTAGRAM-226)', () => {
    const key = containerContentKey(content);
    expect(containerContentKey({ ...content, media: [...content.media].reverse() })).toBe(key);
    for (const changed of [
      { ...content, type: PostType.Carousel },
      { ...content, caption: 'Legenda nova' },
      { ...content, caption: null },
      { ...content, socialAccountId: 8 },
      { ...content, media: content.media.slice(0, 1) },
      {
        ...content,
        media: [
          { mediaAssetId: 1, position: 1, thumbnailOffsetMs: null, coverPath: null },
          { mediaAssetId: 2, position: 0, thumbnailOffsetMs: null, coverPath: null },
        ],
      },
      {
        ...content,
        media: [
          { mediaAssetId: 2, position: 1, thumbnailOffsetMs: null, coverPath: null },
          { mediaAssetId: 1, position: 0, thumbnailOffsetMs: 1500, coverPath: null },
        ],
      },
      {
        ...content,
        media: [
          { mediaAssetId: 2, position: 1, thumbnailOffsetMs: null, coverPath: null },
          { mediaAssetId: 1, position: 0, thumbnailOffsetMs: null, coverPath: 'covers/x.jpg' },
        ],
      },
    ]) {
      expect(containerContentKey(changed)).not.toBe(key);
    }
  });

  it('"Publicar de novo" só duplicaria quando o Instagram já publicou a mídia (INSTAGRAM-346)', () => {
    expect(retryWouldDuplicate({ lastError: PUBLISHING_MESSAGES.alreadyPublished })).toBe(true);
    expect(retryWouldDuplicate({ lastError: PUBLISHING_MESSAGES.noMedia })).toBe(false);
    expect(retryWouldDuplicate({ lastError: null })).toBe(false);
  });

  it('falha definitiva com o container marcado = media_publish sem resposta: o resultado é incerto (M10)', () => {
    const unknown = {
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      externalContainerId: '17889455560051444',
      externalPostId: null,
      publishMeta: { [PUBLISH_UNCONFIRMED_META_KEY]: true },
    };
    expect(publishOutcomeUnknown(unknown)).toBe(true);
    // Transitória com retry automático, sem container, já com a mídia ou fora de "Falhou": não.
    expect(publishOutcomeUnknown({ ...unknown, lastErrorIsPermanent: false })).toBe(false);
    expect(publishOutcomeUnknown({ ...unknown, externalContainerId: null })).toBe(false);
    expect(publishOutcomeUnknown({ ...unknown, externalPostId: '1789' })).toBe(false);
    expect(publishOutcomeUnknown({ ...unknown, status: PostStatus.Scheduled })).toBe(false);
    // Container sem a marca (a Meta respondeu e recusou): não há o que conferir no perfil.
    expect(publishOutcomeUnknown({ ...unknown, publishMeta: null })).toBe(false);
    expect(publishOutcomeUnknown({ ...unknown, publishMeta: { children: ['1', '2'] } })).toBe(
      false,
    );
  });

  it('marca de media_publish sem resposta: só com o container e o valor verdadeiro em publish_meta (M10)', () => {
    const marked = {
      externalContainerId: '17889455560051444',
      publishMeta: { children: ['1', '2'], [PUBLISH_UNCONFIRMED_META_KEY]: true },
    };
    expect(PUBLISH_UNCONFIRMED_META_KEY).toBe('publish_unconfirmed');
    expect(hasUnconfirmedPublish(marked)).toBe(true);
    // Container recém-criado (sem media_publish), sem container, ou marca que não é `true`.
    expect(hasUnconfirmedPublish({ ...marked, publishMeta: null })).toBe(false);
    expect(hasUnconfirmedPublish({ ...marked, publishMeta: { children: ['1'] } })).toBe(false);
    expect(hasUnconfirmedPublish({ ...marked, externalContainerId: null })).toBe(false);
    expect(
      hasUnconfirmedPublish({ ...marked, publishMeta: { [PUBLISH_UNCONFIRMED_META_KEY]: 'true' } }),
    ).toBe(false);
  });
});
