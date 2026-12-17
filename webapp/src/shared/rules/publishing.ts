import { ApprovalStatus } from '../enums/approval-status';
import { MediaContainerType } from '../enums/media-container-type';
import { PostStatus } from '../enums/post-status';
import { formatDateTimeIn, truncateToMinute } from './datetime';
import { PLATFORM_LIMITS } from './limits';
import {
  hasPublishAttemptsLeft,
  isApprovedVersionCurrent,
  MAX_PUBLISH_ATTEMPTS,
} from './post-lifecycle';

/**
 * Regras puras do motor de publicação (Fase C, passo C2; ARQUITETURA, seção 25), tiradas de
 * `../app/Jobs/Publishing`, `../app/Services/Publishing`, `PublishBackoff.php`,
 * `MediaContainerData.php`, `PublishingLimit.php` e `PublishingFailed.php`. Sem banco, sem
 * rede: o servidor (`src/server/modules/publishing`) e os testes unitários usam as mesmas
 * funções.
 */

/** Números do motor (constantes dos jobs e comandos do Laravel; Adaptações para a VPS, item 7). */
export const PUBLISHING_ENGINE = Object.freeze({
  /** `posts:dispatch-due --limite=20`. */
  dispatchLimit: 20,
  /** `instagram:check-containers --limite=20`. */
  checkContainersLimit: 20,
  /** `CreateContainerJob::CHECK_DELAY_SECONDS`: a 1ª checagem de status sai 60 s depois. */
  checkDelaySeconds: 60,
  /** `CheckContainerStatusJob::RECHECK_SECONDS`: IN_PROGRESS reconsulta a cada 60 s. */
  recheckSeconds: 60,
  /** `CheckContainerStatusJob::TIMEOUT_MINUTES`: prazo de processamento de 5 min. */
  processingTimeoutMinutes: 5,
  /** `CreateContainerJob::CAROUSEL_CHILDREN_PER_RUN`: até 4 filhos por execução. */
  carouselChildrenPerRun: 4,
  /** `PublishingQuotaGuard::CACHE_TTL_SECONDS`: a leitura da cota fica 5 min em cache. */
  quotaCacheTtlSeconds: 300,
  /** `quota_duration` padrão (24 h) quando a API não informa. */
  defaultQuotaDurationSeconds: 86_400,
  /** Folga da rede de segurança: só reenfileira a checagem vencida há 1 min ou mais. */
  safetyNetGraceSeconds: 60,
});

// ---------------------------------------------------------------------------
// Backoff (`PublishBackoff.php`, INSTAGRAM-107, INSTAGRAM-331 a INSTAGRAM-333)

/** Espera, em minutos, depois da tentativa N (índice N − 1): 1 min, 5 min, 15 min, 1 h, 4 h. */
export const PUBLISH_BACKOFF_MINUTES: readonly number[] = Object.freeze([1, 5, 15, 60, 240]);

/** Espera depois da tentativa (1-based); fora da tabela repete o último degrau; ≤ 0 usa o 1º. */
export function backoffMinutesAfter(attempt: number): number {
  const index = Math.max(0, Math.min(Math.trunc(attempt), PUBLISH_BACKOFF_MINUTES.length) - 1);
  return PUBLISH_BACKOFF_MINUTES[index] ?? 1;
}

/** Próxima tentativa a partir de `from` (a origem não muda). */
export function nextAttemptAt(attempt: number, from: Date): Date {
  return new Date(from.getTime() + backoffMinutesAfter(attempt) * 60_000);
}

/**
 * Conta a falha (`PublishFailureHandler`, INSTAGRAM-102): tentativas = contador + 1;
 * esgotou = transitória e tentativas > 5 (a 6ª falha é a última); definitiva = permanente ou
 * esgotou; a próxima tentativa só existe quando não é definitiva.
 */
export function failureOutcome(
  publishAttempts: number,
  permanent: boolean,
  now: Date,
): { attempts: number; exhausted: boolean; definitive: boolean; nextAttemptAt: Date | null } {
  const attempts = publishAttempts + 1;
  const exhausted = !permanent && attempts > MAX_PUBLISH_ATTEMPTS;
  const definitive = permanent || exhausted;
  return {
    attempts,
    exhausted,
    definitive,
    nextAttemptAt: definitive ? null : nextAttemptAt(attempts, now),
  };
}

// ---------------------------------------------------------------------------
// Cota (`PublishingLimit.php`, `PublishingQuotaGuard.php`, INSTAGRAM-019, INSTAGRAM-111 a
// INSTAGRAM-116)

export interface PublishingLimit {
  /** Publicações nas últimas 24 h. */
  quotaUsage: number;
  /** Teto da janela (hoje 50). */
  quotaTotal: number;
  /** Duração da janela em segundos (86 400). */
  quotaDurationSeconds: number;
}

export function quotaRemaining(limit: Pick<PublishingLimit, 'quotaUsage' | 'quotaTotal'>): number {
  return Math.max(0, limit.quotaTotal - limit.quotaUsage);
}

export function isQuotaExhausted(
  limit: Pick<PublishingLimit, 'quotaUsage' | 'quotaTotal'>,
): boolean {
  return quotaRemaining(limit) === 0;
}

function intOr(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number.parseInt(value, 10);
  }
  return fallback;
}

/**
 * Resposta de `GET /{ig-user-id}/content_publishing_limit?fields=quota_usage,config`
 * (INSTAGRAM-116): `data[0].quota_usage` (ausente = 0), `data[0].config.quota_total`
 * (ausente = 50) e `data[0].config.quota_duration` (ausente = 86 400). Nunca um número maior do
 * que a API informou.
 */
export function publishingLimitFromApi(payload: Record<string, unknown>): PublishingLimit {
  const list = Array.isArray(payload.data) ? payload.data : [];
  const first =
    list[0] !== null && typeof list[0] === 'object' ? (list[0] as Record<string, unknown>) : {};
  const config =
    first.config !== null && typeof first.config === 'object' && !Array.isArray(first.config)
      ? (first.config as Record<string, unknown>)
      : {};
  return {
    quotaUsage: intOr(first.quota_usage, 0),
    quotaTotal: intOr(config.quota_total, PLATFORM_LIMITS.publishPer24h),
    quotaDurationSeconds: intOr(
      config.quota_duration,
      PUBLISHING_ENGINE.defaultQuotaDurationSeconds,
    ),
  };
}

/**
 * Início da próxima janela livre (INSTAGRAM-114): `window_start` da janela corrente (ou agora,
 * no início do minuto) + duração da cota + 1 minuto.
 */
export function nextFreeWindowStart(
  windowStart: Date | null,
  now: Date,
  durationSeconds: number,
): Date {
  const start = windowStart ?? truncateToMinute(now);
  return new Date(start.getTime() + durationSeconds * 1000 + 60_000);
}

/** A janela começou dentro da duração (`window_start` > agora − duração, INSTAGRAM-112). */
export function isCurrentQuotaWindow(
  windowStart: Date,
  now: Date,
  durationSeconds: number,
): boolean {
  return windowStart.getTime() > now.getTime() - durationSeconds * 1000;
}

// ---------------------------------------------------------------------------
// Parâmetros do container (`MediaContainerData.php`, INSTAGRAM-075 a INSTAGRAM-080)

export interface MediaContainerData {
  type: MediaContainerType;
  imageUrl?: string | null;
  videoUrl?: string | null;
  caption?: string | null;
  coverUrl?: string | null;
  thumbOffsetMs?: number | null;
  isCarouselItem?: boolean;
  /** Ids dos filhos (só o pai do carrossel), na ordem das mídias. */
  children?: readonly string[];
  shareToFeed?: boolean | null;
  /** Existem no DTO do Laravel, mas o motor nunca os preenche (INSTAGRAM-080). */
  userTags?: string | null;
  locationId?: string | null;
}

/** Fábricas com os formatos que o motor monta (`MediaContainerData::image()` etc.). */
export const ContainerData = Object.freeze({
  image(imageUrl: string, caption: string | null = null): MediaContainerData {
    return { type: MediaContainerType.Image, imageUrl, caption };
  },
  reel(
    videoUrl: string,
    options: {
      caption?: string | null;
      coverUrl?: string | null;
      thumbOffsetMs?: number | null;
      shareToFeed?: boolean | null;
    } = {},
  ): MediaContainerData {
    return { type: MediaContainerType.Reels, videoUrl, ...options };
  },
  story(media: { imageUrl?: string | null; videoUrl?: string | null }): MediaContainerData {
    return { type: MediaContainerType.Stories, ...media };
  },
  carouselItem(media: { imageUrl?: string | null; videoUrl?: string | null }): MediaContainerData {
    const isVideo = media.videoUrl !== null && media.videoUrl !== undefined;
    return {
      type: isVideo ? MediaContainerType.Video : MediaContainerType.Image,
      ...media,
      isCarouselItem: true,
    };
  },
  carousel(children: readonly string[], caption: string | null = null): MediaContainerData {
    return { type: MediaContainerType.Carousel, children, caption };
  },
});

export type ContainerParams = Record<string, string | number | boolean>;

/**
 * Payload no formato da Graph API (`toParams()`, INSTAGRAM-080): campo nulo não é enviado (a
 * API recusa parâmetro vazio com o código 100), legenda vazia também não; `media_type` só fora
 * da imagem de feed; `is_carousel_item` verdadeiro; `children` com vírgulas ("111,222").
 */
export function containerParams(data: MediaContainerData): ContainerParams {
  const params: ContainerParams = {};
  if (MediaContainerType.isSentToApi(data.type)) {
    params.media_type = data.type;
  }
  if (data.imageUrl !== null && data.imageUrl !== undefined) {
    params.image_url = data.imageUrl;
  }
  if (data.videoUrl !== null && data.videoUrl !== undefined) {
    params.video_url = data.videoUrl;
  }
  if (data.caption !== null && data.caption !== undefined && data.caption !== '') {
    params.caption = data.caption;
  }
  if (data.coverUrl !== null && data.coverUrl !== undefined) {
    params.cover_url = data.coverUrl;
  }
  if (data.thumbOffsetMs !== null && data.thumbOffsetMs !== undefined) {
    params.thumb_offset = Math.trunc(data.thumbOffsetMs);
  }
  if (data.isCarouselItem === true) {
    params.is_carousel_item = true;
  }
  if (data.children !== undefined && data.children.length > 0) {
    params.children = data.children.join(',');
  }
  if (data.shareToFeed !== null && data.shareToFeed !== undefined) {
    params.share_to_feed = data.shareToFeed;
  }
  if (data.userTags !== null && data.userTags !== undefined) {
    params.user_tags = data.userTags;
  }
  if (data.locationId !== null && data.locationId !== undefined) {
    params.location_id = data.locationId;
  }
  return params;
}

// ---------------------------------------------------------------------------
// Mensagens do motor (gravadas em `posts.last_error` e enviadas no aviso de falha;
// INSTAGRAM-147 a INSTAGRAM-155)

export const PUBLISHING_MESSAGES = Object.freeze({
  noAccount: 'O post não tem conta do Instagram vinculada. Escolha a conta e reagende.',
  accountOfOtherClient:
    'A conta do Instagram vinculada pertence a outro cliente. Escolha uma conta deste cliente e reagende.',
  noMedia: 'O post não tem mídia anexada. Adicione a mídia e reagende.',
  alreadyPublished:
    'O Instagram informa que esta mídia já foi publicada por outro caminho. Confira o perfil antes de reagendar.',
  unexpected:
    'Erro inesperado ao publicar. O sistema vai tentar de novo; se persistir, fale com o suporte.',
});

/** "A conta {@handle} está desconectada. Reconecte a conta em Integrações e reagende o post." */
export function disconnectedAccountMessage(handle: string): string {
  return `A conta ${handle} está desconectada. Reconecte a conta em Integrações e reagende o post.`;
}

/**
 * A conta do post foi tirada do sistema pelo "Desconectar" (soft delete, INSTAGRAM-383): o post
 * falha de vez e só volta à fila por "Publicar de novo" depois de alguém conectar a conta de novo
 * (revisão E3; antes caía em "O post não tem conta do Instagram vinculada", que mandava escolher
 * outra conta). Na reconexão, `persistInstagramConnection` conta os posts com esta mensagem.
 */
export function accountRemovedMessage(handle: string): string {
  return `A conta ${handle} foi desconectada do sistema e o post não foi publicado. Conecte a conta de novo na página do cliente e use "Publicar de novo".`;
}

/** Carrossel fora de 2 a 10 itens (INSTAGRAM-147). */
export function carouselOutOfRangeMessage(count: number): string {
  return `Um carrossel precisa ter de ${PLATFORM_LIMITS.carouselMinItems} a ${PLATFORM_LIMITS.carouselMaxItems} itens; este tem ${count}. Ajuste as mídias e reagende.`;
}

/** Container ERROR/EXPIRED (`PublishingFailed::containerRejected`, INSTAGRAM-149). */
export function containerRejectedMessage(reason: string | null): string {
  const trimmed = reason?.trim() ?? '';
  const detail = reason !== null && reason !== '' ? ` ("${trimmed}")` : '';
  return `O Instagram recusou a mídia deste post${detail}. Confira formato, proporção e duração, substitua o arquivo e reagende.`;
}

/** Prazo de processamento estourado (transitório, INSTAGRAM-151). */
export function containerTimedOutMessage(
  minutes: number = PUBLISHING_ENGINE.processingTimeoutMinutes,
): string {
  return `O Instagram não terminou de processar a mídia em ${minutes} minutos. O sistema vai tentar de novo automaticamente.`;
}

/** Estado inesperado (transitório, INSTAGRAM-151). */
export function unexpectedStateMessage(detail: string): string {
  return `A publicação foi interrompida: ${detail}`;
}

/** Erro 190 traduzido para o post (INSTAGRAM-152); sem conta, o handle vira "a conta". */
export function tokenRevokedMessage(handle: string): string {
  return `O acesso da conta ${handle} foi revogado ou expirou. Reconecte a conta em Integrações e reagende o post.`;
}

/** Erro 10 traduzido para o post (INSTAGRAM-152). */
export function permissionDeniedMessage(handle: string): string {
  return `A conta ${handle} não concedeu as permissões necessárias. Reconecte a conta em Integrações aceitando todas as permissões.`;
}

/** Tentativas esgotadas (INSTAGRAM-153). */
export function attemptsExhaustedMessage(attempts: number, last: string): string {
  return `Falhou ${attempts} vezes seguidas; o sistema parou de tentar. Último erro: ${last} Corrija e reagende o post.`;
}

/** Cota esgotada, com o novo horário no fuso do cliente (INSTAGRAM-155). */
export function quotaExhaustedMessage(
  handle: string,
  quotaTotal: number,
  newAt: Date,
  timeZone: string,
): string {
  return `A conta ${handle} atingiu o limite de ${quotaTotal} publicações em 24h do Instagram. O post foi reagendado automaticamente para ${formatDateTimeIn(newAt, timeZone)}.`;
}

// ---------------------------------------------------------------------------
// Reavaliação na hora da execução (`CreateContainerJob::shouldRun`, INSTAGRAM-058)

export interface EngineEvaluatedPost {
  status: PostStatus;
  approvalStatus: ApprovalStatus;
  currentVersion: number;
  approvedVersion: number | null;
  scheduledAt: Date | null;
  nextAttemptAt: Date | null;
  publishAttempts: number;
  lastErrorIsPermanent: boolean;
  externalContainerId: string | null;
  externalPostId: string | null;
}

export type CreateContainerDecision =
  | { run: true }
  | {
      run: false;
      reason: 'published' | 'in_flight' | 'approval' | 'not_due' | 'not_retryable' | 'status';
    };

/**
 * O job de container roda? (`shouldRun`): publicado → não; publicando com container ou mídia
 * publicada → não (idempotência); publicando sem container → sim (o lock decide); aprovação
 * exigida e versão atual ≠ aprovada → não; aprovado/agendado → com a data vencida; falhou →
 * só transitória, com tentativa sobrando, a nova tentativa vencida e a data vencida (ou sem
 * data); qualquer outro estado → não.
 */
export function createContainerDecision(
  post: EngineEvaluatedPost,
  now: Date,
): CreateContainerDecision {
  if (post.status === PostStatus.Published) {
    return { run: false, reason: 'published' };
  }
  if (post.status === PostStatus.Publishing) {
    return post.externalContainerId !== null || post.externalPostId !== null
      ? { run: false, reason: 'in_flight' }
      : { run: true };
  }
  if (post.approvalStatus !== ApprovalStatus.NotRequired && !isApprovedVersionCurrent(post)) {
    return { run: false, reason: 'approval' };
  }
  const due = (date: Date | null) => date !== null && date.getTime() <= now.getTime();
  if (PostStatus.isPublishable(post.status)) {
    return due(post.scheduledAt) ? { run: true } : { run: false, reason: 'not_due' };
  }
  if (post.status === PostStatus.Failed) {
    const retryable =
      !post.lastErrorIsPermanent &&
      hasPublishAttemptsLeft(post) &&
      due(post.nextAttemptAt) &&
      (post.scheduledAt === null || due(post.scheduledAt));
    return retryable ? { run: true } : { run: false, reason: 'not_retryable' };
  }
  return { run: false, reason: 'status' };
}

/** O prazo de processamento estourou (`container_created_at`, ou agora se nulo, ≤ agora − 5 min). */
export function processingDeadlinePassed(containerCreatedAt: Date | null, now: Date): boolean {
  const createdAt = containerCreatedAt ?? now;
  return createdAt.getTime() <= now.getTime() - PUBLISHING_ENGINE.processingTimeoutMinutes * 60_000;
}

// ---------------------------------------------------------------------------
// Linhas dos "comandos" (adaptação 4: vão para o log e o resultado do job)

/** "#{id} pulado: versão atual ({atual}) difere da aprovada ({aprovada ou 'nenhuma'})." */
export function dispatchSkippedLine(id: number, current: number, approved: number | null): string {
  return `#${id} pulado: versão atual (${current}) difere da aprovada (${approved ?? 'nenhuma'}).`;
}

/** "#{id} despachado ({@handle ou 'sem conta'}, v{versão})." */
export function dispatchedLine(id: number, handle: string | null, version: number): string {
  return `#${id} despachado (${handle ?? 'sem conta'}, v${version}).`;
}

/** "{n} despachado(s), {m} pulado(s)." */
export function dispatchSummary(dispatched: number, skipped: number): string {
  return `${dispatched} despachado(s), ${skipped} pulado(s).`;
}

/** "#{id}: checagem do container {container} reenfileirada." */
export function containerCheckLine(id: number, containerId: string): string {
  return `#${id}: checagem do container ${containerId} reenfileirada.`;
}

/** "{n} checagem(ns) reenfileirada(s)." */
export function containerCheckSummary(total: number): string {
  return `${total} checagem(ns) reenfileirada(s).`;
}

// ---------------------------------------------------------------------------
// Situação da publicação nas telas da agência (além do Laravel, INSTAGRAM-389)

export interface PublicationFacts {
  status: PostStatus;
  publishedAt: Date | null;
  externalPermalink: string | null;
  lastError: string | null;
  lastErrorIsPermanent: boolean;
  publishAttempts: number;
  nextAttemptAt: Date | null;
}

/** Link "Ver no Instagram" só com endereço http(s) (nunca um link inventado, INSTAGRAM-213). */
export function safePermalink(value: string | null): string | null {
  return value !== null && /^https:\/\/(www\.)?instagram\.com\//i.test(value) ? value : null;
}

/** "Tentativa {n} de 6" — a 6ª é a última (INSTAGRAM-021). */
export function attemptsLabel(attempts: number): string {
  return `Tentativa ${attempts} de ${MAX_PUBLISH_ATTEMPTS + 1}`;
}

/**
 * O motor parou porque o Instagram já publicou a mídia (PUBLISHED, INSTAGRAM-090: na prática, o
 * processo que morreu depois do `media_publish` e antes de gravar o id, INSTAGRAM-346). Aí o
 * "Publicar de novo" duplicaria o post no perfil: a página o esconde e o caso de uso o recusa.
 */
export function retryWouldDuplicate(post: { lastError: string | null }): boolean {
  return post.lastError === PUBLISHING_MESSAGES.alreadyPublished;
}

/**
 * Chave de `publish_meta` que marca o container cujo `media_publish` pode ter sido chamado sem
 * que nenhuma resposta dissesse o resultado. O `publish-container` a grava no mesmo UPDATE que
 * renova o lock, **antes** da chamada (o processo que morre no meio dela deixa a marca); saem
 * com ela a resposta (o id da mídia gravado; a recusa da Meta, HTTP 4xx, no tratador) e a
 * reconsulta FINISHED (nada saiu). Fica na chamada sem resposta (o prazo de 8 s estourou, 5xx,
 * 2xx malformado) e sai com o container. Enquanto existe, a Meta pode ter publicado, e só a
 * reconsulta do container (PUBLISHED ou não) responde (ARQUITETURA, seção 25).
 */
export const PUBLISH_UNCONFIRMED_META_KEY = 'publish_unconfirmed';

/**
 * Chave de `publish_meta` com o instante (ISO, UTC) em que um `media_publish` neste container
 * ficou sem resposta (Fase E, ARQUITETURA §25, "Publicação em dobro por clique"). Diferente da
 * marca acima, ela **não sai** com a reconsulta FINISHED: a Meta pode ainda estar processando a
 * chamada sem resposta quando a reconsulta já lê FINISHED, e a segunda chamada no mesmo container
 * é recusada (a Meta não publica o mesmo container duas vezes). Enquanto ela existe, a recusa de
 * uma chamada seguinte não prova que nada saiu, e a reconsulta seguinte que não responde não diz
 * nada sobre o container: o tratador mantém o container com a marca de
 * `media_publish` sem resposta em vez de descartá-lo, e o "Publicar de novo" cego continua
 * proibido. Sai com o container (PUBLISHED, ERROR, EXPIRED, edição do conteúdo, container
 * vencido) e com o id da mídia gravado.
 */
export const PUBLISH_UNANSWERED_AT_META_KEY = 'unanswered_at';

/** Algum `media_publish` neste container ficou sem resposta (ARQUITETURA, seção 25)? */
export function hasUnansweredPublish(post: {
  externalContainerId: string | null;
  publishMeta: Record<string, unknown> | null;
}): boolean {
  return (
    post.externalContainerId !== null &&
    typeof post.publishMeta?.[PUBLISH_UNANSWERED_AT_META_KEY] === 'string'
  );
}

/** O container do post tem a marca de `media_publish` sem resposta (ARQUITETURA, seção 25)? */
export function hasUnconfirmedPublish(post: {
  externalContainerId: string | null;
  publishMeta: Record<string, unknown> | null;
}): boolean {
  return (
    post.externalContainerId !== null && post.publishMeta?.[PUBLISH_UNCONFIRMED_META_KEY] === true
  );
}

/**
 * Falha definitiva com o container marcado: um `media_publish` ficou sem resposta e nenhuma
 * reconsulta respondeu depois — a 6ª falha foi no próprio `media_publish` sem resposta
 * (esgotou), ou a reconsulta do container marcado falhou de vez (esgotou, conta desconectada,
 * token revogado), em qualquer tentativa. O Instagram pode ter publicado: o tratador mantém o
 * container com a marca (falha definitiva nunca o mantém em outra situação) e o "Publicar de
 * novo" cego fica proibido — a página mostra o que conferir (`RETRY_MESSAGES.unconfirmedPublish`)
 * e o caso de uso responde 409. Sem a marca (a Meta respondeu e recusou) não há o que conferir.
 * O caminho explícito é reagendar pelo calendário depois de conferir o perfil: o container
 * fica e, dentro das 24 h, o motor o reconsulta e para em PUBLISHED (ARQUITETURA, seção 25).
 */
export function publishOutcomeUnknown(post: {
  status: PostStatus;
  lastErrorIsPermanent: boolean;
  externalContainerId: string | null;
  externalPostId: string | null;
  publishMeta: Record<string, unknown> | null;
}): boolean {
  return (
    post.status === PostStatus.Failed &&
    post.lastErrorIsPermanent &&
    hasUnconfirmedPublish(post) &&
    post.externalPostId === null
  );
}

/** Retornos do "Publicar de novo" da página do post (ARQUITETURA, seção 25). */
export const RETRY_MESSAGES = Object.freeze({
  queued:
    'Post de volta à fila de publicação: ele sai na próxima rodada do motor, em até um minuto. Acompanhe a situação nesta página.',
  backToDraft:
    'A aprovação era de outra versão do post, então ele voltou para rascunho. Envie para aprovação de novo para ele voltar à fila.',
  notFailed:
    'Este post não está mais com falha (outra pessoa ou o motor já mudou a situação). Atualize a página para ver a situação atual.',
  connectionLost:
    'Sem conexão com o servidor: não deu para confirmar se o post voltou para a fila. Confira a internet e recarregue a página para ver a situação antes de tentar de novo.',
  alreadyPublished:
    'O Instagram informou que este post já saiu no perfil, então publicar de novo o duplicaria. Confira o perfil da conta: se o post não estiver lá, reagende pelo calendário.',
  unconfirmedPublish:
    'Uma tentativa de publicar ficou sem resposta do Instagram, então o post pode já estar no perfil e publicar de novo o duplicaria. Confira o perfil da conta: se o post não estiver lá, reagende pelo calendário.',
  /** `alreadyPublished` para quem não pode reagendar (o criador): o próximo passo é pedir. */
  alreadyPublishedAskScheduler:
    'O Instagram informou que este post já saiu no perfil, então publicar de novo o duplicaria. Confira o perfil da conta: se o post não estiver lá, peça a quem pode agendar posts deste cliente para reagendar.',
  /** `unconfirmedPublish` para quem não pode reagendar (o criador): o próximo passo é pedir. */
  unconfirmedPublishAskScheduler:
    'Uma tentativa de publicar ficou sem resposta do Instagram, então o post pode já estar no perfil e publicar de novo o duplicaria. Confira o perfil da conta: se o post não estiver lá, peça a quem pode agendar posts deste cliente para reagendar.',
});
