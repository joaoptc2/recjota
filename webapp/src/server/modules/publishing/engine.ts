import 'server-only';
import { and, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { auditModelChange } from '@/server/audit';
import { getDb, withTransaction } from '@/server/db/client';
import { posts } from '@/server/db/schema';
import { getSocialPublisher } from '@/server/integrations/instagram';
import { InstagramApiError } from '@/server/integrations/instagram/errors';
import type { PublisherAccount, SocialPublisher } from '@/server/integrations/instagram/publisher';
import { type EnqueueItem, enqueueMany, JobName } from '@/server/jobs/queues';
import { INSTAGRAM_DISABLED_LOG, instagramEnabled } from '@/server/lib/features';
import { createLogger, type Logger } from '@/server/lib/logger';
import { displayTimezone } from '@/server/modules/clients/queries';
import { MediaBridgeError } from '@/server/modules/media/public-url';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import {
  notifyPostPublished,
  notifyPostRescheduledByQuota,
} from '@/server/modules/notifications/publishing';
import { acquirePublishLock, releasePublishLock } from '@/server/modules/posts/scopes';
import { transitionPost } from '@/server/modules/posts/transition';
import { ContainerStatusCode, PostStatus, PostType, PublishStage } from '@/shared/enums';
import { hasUsableContainer } from '@/shared/rules/post-lifecycle';
import { accountHandle } from '@/shared/rules/posts';
import {
  ContainerData,
  carouselOutOfRangeMessage,
  containerParams,
  createContainerDecision,
  hasUnconfirmedPublish,
  isQuotaExhausted,
  type MediaContainerData,
  PUBLISH_UNANSWERED_AT_META_KEY,
  PUBLISH_UNCONFIRMED_META_KEY,
  PUBLISHING_ENGINE,
  PUBLISHING_MESSAGES,
  type PublishingLimit,
  processingDeadlinePassed,
  quotaExhaustedMessage,
} from '@/shared/rules/publishing';
import { cleanMultilineText, cleanSingleLineText } from '@/shared/rules/text';
import { type PublicMediaBridge, publicMediaBridge, releasePostMedia } from './bridge';
import { isPermanentPublishError, PublishingFailedError } from './errors';
import { handlePublishFailure } from './failure';
import { type PublishPayload, recordPublishFailure, recordPublishSuccess } from './publish-logger';
import { checkQuota, consumeQuota, forgetQuotaCache, quotaNextFreeWindow } from './quota';
import {
  accountProblem,
  type EngineAccountRow,
  type EngineMediaItem,
  type EnginePostRow,
  loadAssetEvenDeleted,
  loadEngineAccount,
  loadEngineClient,
  loadEngineMedia,
  loadEnginePost,
  lockEnginePost,
  publisherAccountOf,
} from './records';
import { type HeldLock, postStepLockKey, withTryAdvisoryLock } from './step-lock';

/**
 * Motor de publicação (Fase C, passo C2; ARQUITETURA, seção 25): os três jobs da fila
 * `publishing` — `create-container` (`CreateContainerJob`), `check-container-status`
 * (`CheckContainerStatusJob`) e `publish-container` (`PublishContainerJob`) —, exatamente o
 * desenho do Laravel (INSTAGRAM-057 a INSTAGRAM-100):
 *
 *   despachante → create-container → (60 s) check-container-status → (60 s a cada
 *   IN_PROGRESS, até 5 min) → publish-container; carrossel grande: create-container →
 *   create-container (sem atraso) até criar o pai.
 *
 * Payload de todo job: `{postId, version}` (nunca o token). Versão diferente da atual → o job
 * não faz nada. Uma tentativa na fila: o retry é regra de negócio no post (backoff 1m/5m/15m/
 * 1h/4h, `next_attempt_at`, `publish_attempts`). Contexto de sistema explícito nas leituras.
 *
 * Além do Laravel (lição 9: o mesmo post em dois workers): cada job roda com a trava de passo
 * do post (`withTryAdvisoryLock`, `step-lock.ts`) — quem não a consegue sai sem fazer nada —,
 * toda gravação depois de uma chamada à API é condicional (o post continua "Publicando", na
 * mesma versão, não excluído) e os jobs seguintes só entram na fila depois de a trava sair.
 */

export interface EngineDeps {
  /** Relógio do job (os testes injetam). */
  now: Date;
  logger: Logger;
  publisher: SocialPublisher;
  bridge: PublicMediaBridge;
  /** Enfileira os jobs seguintes (padrão: `enqueueMany`). */
  enqueue: (items: readonly EnqueueItem[]) => Promise<void>;
}

export interface PostJobInput {
  postId: number;
  version: number;
}

export interface PostJobResult {
  /** O que aconteceu, para o log do worker e os testes. */
  outcome: string;
  /** Jobs seguintes que entraram na fila. */
  followUps: EnqueueItem[];
}

/** Dependências de produção (o worker passa o próprio logger). */
export function defaultEngineDeps(logger?: Logger): EngineDeps {
  const log = logger ?? createLogger({ component: 'publishing' });
  const now = new Date();
  return {
    now,
    logger: log,
    publisher: getSocialPublisher({ logger: log, now: () => now }),
    bridge: publicMediaBridge,
    enqueue: async (items) => {
      await enqueueMany(items);
    },
  };
}

function postJob(
  name:
    | typeof JobName.CreateContainer
    | typeof JobName.CheckContainerStatus
    | typeof JobName.PublishContainer,
  postId: number,
  version: number,
  delayMs = 0,
): EnqueueItem {
  return {
    name,
    payload: { postId, version },
    ...(delayMs > 0 ? { options: { delay: delayMs } } : {}),
  };
}

/**
 * Roda o passo com a trava do post; os jobs seguintes vão para a fila só depois de a trava
 * ser solta (o próximo job não bate nela).
 */
async function runPostStep(
  input: PostJobInput,
  deps: EngineDeps,
  step: (followUps: EnqueueItem[], lock: HeldLock) => Promise<string>,
): Promise<PostJobResult> {
  // Modo organizador (Fase 1, ARQUITETURA §34): um job que entrou na fila antes do deploy (ou a
  // sobra de um despacho) não fala com o Instagram nem mexe no post — sem trava, sem "Falhou",
  // sem jobs seguintes. O post fica como está, para a equipe marcar como publicado.
  if (!instagramEnabled()) {
    deps.logger.warn({ post_id: input.postId, versao: input.version }, INSTAGRAM_DISABLED_LOG);
    return { outcome: 'instagram_disabled', followUps: [] };
  }
  const followUps: EnqueueItem[] = [];
  const locked = await withTryAdvisoryLock(postStepLockKey(input.postId), (lock) =>
    step(followUps, lock),
  );
  if (!locked.acquired && locked.lost) {
    // A conexão da trava caiu no meio do passo: outro job pode estar com o post. Nada segue
    // daqui; a rede de segurança dos containers retoma o post (seção 25).
    deps.logger.warn(
      { post_id: input.postId, versao: input.version },
      'Publicação: a conexão da trava do post caiu; o passo parou antes de publicar',
    );
    return { outcome: 'lock_lost', followUps: [] };
  }
  if (!locked.acquired) {
    deps.logger.info(
      { post_id: input.postId, versao: input.version },
      'Publicação: outro job já está trabalhando neste post; nada a fazer',
    );
    return { outcome: 'busy', followUps: [] };
  }
  if (followUps.length > 0) {
    await deps.enqueue(followUps);
  }
  return { outcome: locked.value, followUps };
}

/** O post mudou entre a leitura e a gravação (edição, exclusão, outro job). */
class PostChangedError extends Error {
  constructor() {
    super('O post mudou durante a publicação.');
    this.name = 'PostChangedError';
  }
}

/** Grava colunas só se o post continua "Publicando", na versão do job e não excluído. */
async function updatePublishing(
  post: Pick<EnginePostRow, 'id' | 'currentVersion'>,
  changes: PgUpdateSetSource<typeof posts>,
  extra: ReturnType<typeof eq>[] = [],
): Promise<EnginePostRow | null> {
  const [saved] = await getDb()
    .update(posts)
    .set(changes)
    .where(
      and(
        eq(posts.id, post.id),
        eq(posts.status, PostStatus.Publishing),
        eq(posts.currentVersion, post.currentVersion),
        isNull(posts.deletedAt),
        ...extra,
      ),
    )
    .returning();
  return saved ?? null;
}

/**
 * `publish_meta` com a marca de `media_publish` sem resposta (`PUBLISH_UNCONFIRMED_META_KEY`),
 * calculado pelo próprio UPDATE: nada de ler e regravar o JSON (os filhos do carrossel ficam).
 */
function withUnconfirmedMark(): SQL {
  return sql`coalesce(${posts.publishMeta}, '{}'::jsonb) || jsonb_build_object(${PUBLISH_UNCONFIRMED_META_KEY}::text, true)`;
}

/**
 * A reconsulta respondeu FINISHED: a marca de `media_publish` sem resposta sai (o
 * `publish-container` a grava de novo antes de chamar), mas, se ela existia, fica o registro de
 * que uma chamada neste container ficou sem resposta (`unanswered_at`, o instante da primeira):
 * a Meta pode ainda estar processando aquela chamada, e a recusa da próxima não prova que nada
 * saiu (Fase E, §25). O resto do JSON fica; vazio vira nulo.
 */
function unconfirmedToUnanswered(now: Date): SQL {
  return sql`case when (${posts.publishMeta} ->> ${PUBLISH_UNCONFIRMED_META_KEY}::text) = 'true'
    then (${posts.publishMeta} - ${PUBLISH_UNCONFIRMED_META_KEY}::text) || jsonb_build_object(
      ${PUBLISH_UNANSWERED_AT_META_KEY}::text,
      coalesce(${posts.publishMeta} ->> ${PUBLISH_UNANSWERED_AT_META_KEY}::text, ${now.toISOString()}::text))
    else nullif(${posts.publishMeta} - ${PUBLISH_UNCONFIRMED_META_KEY}::text, '{}'::jsonb)
  end`;
}

/**
 * `publish_meta` sem as marcas de `media_publish` sem resposta (a marca e o `unanswered_at`): a
 * resposta veio com o id da mídia, o post saiu. O resto fica; vazio vira nulo.
 */
function withoutPublishMarks(): SQL {
  return sql`nullif(${posts.publishMeta} - ${PUBLISH_UNCONFIRMED_META_KEY}::text - ${PUBLISH_UNANSWERED_AT_META_KEY}::text, '{}'::jsonb)`;
}

/** Solta o lock só se ainda é o que este job pôs (`locked_at` igual). */
async function releaseOwnLock(postId: number, lockedAt: Date): Promise<void> {
  await getDb()
    .update(posts)
    .set({ lockedAt: null, lockedBy: null })
    .where(and(eq(posts.id, postId), eq(posts.lockedAt, lockedAt)));
}

/**
 * Entra em "Publicando" (INSTAGRAM-065): zera `next_attempt_at` e `container_next_check_at`;
 * vindo de aprovado/agendado (rodada nova) zera também tentativas e o último erro; retomado
 * (já publicando) ou em retry (falhou) mantém o contador. Na transação, com o post travado e
 * conferido (mesma versão, mesmo status lido, não excluído); auditoria `updated` sem causador.
 *
 * Container mantido por uma falha no `media_publish` que já passou das 24 h (INSTAGRAM-225):
 * sai junto com os filhos do carrossel em `publish_meta` — o Laravel sobrescrevia só o
 * container e reaproveitaria filhos vencidos; aqui o container novo nasce limpo.
 */
async function enterPublishing(post: EnginePostRow, now: Date): Promise<EnginePostRow> {
  return withTransaction(async (tx) => {
    const current = await lockEnginePost(tx, post.id);
    if (
      current === null ||
      current.deletedAt !== null ||
      current.currentVersion !== post.currentVersion ||
      current.status !== post.status
    ) {
      throw new PostChangedError();
    }
    const changes: Partial<typeof posts.$inferInsert> = {
      nextAttemptAt: null,
      containerNextCheckAt: null,
      ...(PostStatus.isPublishable(current.status)
        ? { publishAttempts: 0, lastError: null, lastErrorIsPermanent: false }
        : {}),
      ...(current.externalContainerId !== null &&
      current.externalPostId === null &&
      !hasUsableContainer(current, now)
        ? { externalContainerId: null, containerCreatedAt: null, publishMeta: null }
        : {}),
    };
    let after: EnginePostRow;
    if (current.status === PostStatus.Publishing) {
      const [saved] = await tx
        .update(posts)
        .set(changes)
        .where(eq(posts.id, current.id))
        .returning();
      if (saved === undefined) {
        throw new PostChangedError();
      }
      after = saved;
    } else {
      after = await transitionPost(tx, current, PostStatus.Publishing, changes);
    }
    await auditModelChange(
      { model: 'Post', event: 'updated', subjectId: after.id, before: current, after },
      tx,
    );
    return after;
  });
}

function tokenOf(account: PublisherAccount): string {
  return account.accessToken ?? '';
}

// ---------------------------------------------------------------------------
// create-container (`CreateContainerJob`)

export async function runCreateContainer(
  input: PostJobInput,
  deps: EngineDeps,
): Promise<PostJobResult> {
  return runPostStep(input, deps, async (followUps) => {
    const { now, logger } = deps;
    const db = getDb();
    const loaded = await loadEnginePost(db, input.postId);
    if (loaded === null || loaded.currentVersion !== input.version) {
      return 'stale';
    }
    const client = await loadEngineClient(db, loaded.clientId);
    if (client.deletedAt !== null) {
      // Cliente arquivado não publica (decisão, INSTAGRAM-364): o Laravel seguia publicando.
      logger.info({ post_id: loaded.id }, 'Publicação: cliente arquivado; post não publicado');
      return 'client_archived';
    }
    const decision = createContainerDecision(loaded, now);
    if (!decision.run) {
      if (decision.reason === 'approval') {
        logger.info(
          { post_id: loaded.id },
          'Publicação: versão atual difere da aprovada; post não publicado',
        );
      }
      return `not_run:${decision.reason}`;
    }
    // Lock pessimista (INSTAGRAM-059): UPDATE condicional, só um processo ganha.
    if (!(await acquirePublishLock(db, loaded.id, null, now))) {
      logger.info({ post_id: loaded.id }, 'Publicação: post já travado por outro processo');
      return 'locked';
    }
    let post: EnginePostRow = { ...loaded, lockedAt: now, lockedBy: null };
    try {
      const account = await loadEngineAccount(db, post.socialAccountId);
      const problem = accountProblem(post, account);
      if (problem !== null || account === null) {
        post = await enterPublishing(post, now);
        await handlePublishFailure(
          {
            post,
            error: new PublishingFailedError(problem ?? PUBLISHING_MESSAGES.noAccount, true),
            stage: PublishStage.Container,
            request: {},
            handle: account === null ? null : accountHandle(account),
            // Container mantido de um media_publish sem resposta fica: reconectada a conta, o
            // reagendamento o reconsulta em vez de criar outro (M10, seção 25).
            containerUnaffected: true,
          },
          deps,
        );
        return 'failed:account';
      }
      const publisherAccount = publisherAccountOf(account);
      const handle = publisherAccount.handle;

      // Retry depois de falha transitória no media_publish: o container ainda vale; sem cota
      // e sem container novo, só volta a consultar o status (que barra PUBLISHED).
      if (hasUsableContainer(post, now)) {
        post = await enterPublishing(post, now);
        const scheduled = await scheduleStatusCheck(post, 0, followUps, now);
        return scheduled ? 'reused_container' : 'stale';
      }

      // Cota ANTES de mudar de estado: publicando só sai para publicado ou falhou.
      const quotaRequest: PublishPayload = {
        fields: 'quota_usage,config',
        access_token: tokenOf(publisherAccount),
      };
      let limit: PublishingLimit;
      try {
        limit = await checkQuota(
          db,
          { socialAccountId: account.id, account: publisherAccount },
          { publisher: deps.publisher, now, logger },
        );
      } catch (error) {
        post = await enterPublishing(post, now);
        await handlePublishFailure(
          { post, error, stage: PublishStage.Quota, request: quotaRequest, handle },
          deps,
        );
        return 'failed:quota';
      }
      if (isQuotaExhausted(limit)) {
        await rescheduleForQuota(post, account, limit, quotaRequest, deps);
        return 'rescheduled:quota';
      }
      // Antes de entrar em publicando: numa rodada nova, a tentativa deste log é a do contador
      // antigo + 1 (INSTAGRAM-223).
      await recordPublishSuccess(db, post, PublishStage.Quota, quotaRequest, {
        quota_usage: limit.quotaUsage,
        quota_total: limit.quotaTotal,
      });

      post = await enterPublishing(post, now);
      const request: { current: PublishPayload } = { current: {} };
      let containerId: string | null;
      try {
        const media = await loadEngineMedia(db, post.id);
        containerId =
          post.type === PostType.Carousel
            ? await createCarousel(post, media, publisherAccount, request, deps)
            : await createSingle(post, media, publisherAccount, request, deps);
      } catch (error) {
        if (error instanceof PostChangedError) {
          throw error;
        }
        await handlePublishFailure(
          { post, error, stage: PublishStage.Container, request: request.current, handle },
          deps,
        );
        return 'failed:container';
      }

      // Carrossel grande: parte dos filhos fica para a próxima execução (INSTAGRAM-071).
      if (containerId === null) {
        await releaseOwnLock(post.id, now);
        followUps.push(postJob(JobName.CreateContainer, post.id, input.version));
        return 'carousel_batch';
      }

      const saved = await updatePublishing(
        post,
        { externalContainerId: containerId, containerCreatedAt: now },
        [isNull(posts.externalContainerId)],
      );
      if (saved === null) {
        throw new PostChangedError();
      }
      await scheduleStatusCheck(saved, PUBLISHING_ENGINE.checkDelaySeconds, followUps, now);
      return 'container_created';
    } catch (error) {
      if (error instanceof PostChangedError) {
        await releaseOwnLock(input.postId, now);
        logger.info(
          { post_id: input.postId },
          'Publicação: o post mudou durante a criação do container; nada mais a fazer',
        );
        return 'changed';
      }
      throw error;
    }
  });
}

/** Próxima checagem de status (INSTAGRAM-068): `container_next_check_at` e o job com atraso. */
async function scheduleStatusCheck(
  post: EnginePostRow,
  delaySeconds: number,
  followUps: EnqueueItem[],
  now: Date,
): Promise<boolean> {
  const saved = await updatePublishing(post, {
    containerNextCheckAt: new Date(now.getTime() + delaySeconds * 1000),
  });
  if (saved === null) {
    return false;
  }
  followUps.push(
    postJob(JobName.CheckContainerStatus, post.id, post.currentVersion, delaySeconds * 1000),
  );
  return true;
}

function isVideoAsset(asset: { mimeType: string | null }): boolean {
  return (asset.mimeType ?? '').startsWith('video/');
}

/**
 * Container único (INSTAGRAM-073 a INSTAGRAM-077): só a primeira mídia; legenda só para quem
 * aceita (não Story); feed de imagem sem `media_type`; vídeo no feed e Reel como REELS com o
 * `thumb_offset`; Story com `video_url` (vídeo) ou `image_url`.
 */
async function buildSingleContainer(
  post: EnginePostRow,
  media: EngineMediaItem[],
  deps: Pick<EngineDeps, 'bridge' | 'now'>,
): Promise<MediaContainerData> {
  const first = media[0];
  if (first === undefined || first.asset === null) {
    throw new PublishingFailedError(PUBLISHING_MESSAGES.noMedia, true);
  }
  const url = await deps.bridge.publish(first.asset, deps.now);
  const caption = PostType.acceptsCaption(post.type) ? post.caption : null;
  switch (post.type) {
    case PostType.FeedImage:
      return ContainerData.image(url, caption);
    case PostType.FeedVideo:
    case PostType.Reel:
      return ContainerData.reel(url, { caption, thumbOffsetMs: first.item.thumbnailOffsetMs });
    case PostType.Story:
      return isVideoAsset(first.asset)
        ? ContainerData.story({ videoUrl: url })
        : ContainerData.story({ imageUrl: url });
    default:
      throw PublishingFailedError.unexpectedState('carrossel não usa container único');
  }
}

async function createSingle(
  post: EnginePostRow,
  media: EngineMediaItem[],
  account: PublisherAccount,
  request: { current: PublishPayload },
  deps: EngineDeps,
): Promise<string> {
  const data = await buildSingleContainer(post, media, deps);
  return createContainerCall(post, data, account, request, deps);
}

/** Filho do carrossel (INSTAGRAM-078): vídeo → VIDEO + `video_url`; imagem → `image_url`. */
async function buildCarouselItem(
  item: EngineMediaItem,
  deps: Pick<EngineDeps, 'bridge' | 'now'>,
): Promise<MediaContainerData> {
  if (item.asset === null) {
    // Mídia excluída da biblioteca (dado inconsistente): falha permanente com o nome do
    // arquivo, em vez do TypeError transitório do Laravel (INSTAGRAM-349).
    throw MediaBridgeError.sourceMissing({ filename: await deletedFilename(item) });
  }
  const url = await deps.bridge.publish(item.asset, deps.now);
  return isVideoAsset(item.asset)
    ? ContainerData.carouselItem({ videoUrl: url })
    : ContainerData.carouselItem({ imageUrl: url });
}

async function deletedFilename(item: EngineMediaItem): Promise<string> {
  return (await loadAssetEvenDeleted(getDb(), item.item.mediaAssetId))?.filename ?? 'mídia';
}

/**
 * Carrossel em lotes (INSTAGRAM-069 a INSTAGRAM-072): 2 a 10 itens (senão falha permanente,
 * antes de qualquer `POST /media`); um container por filho, gravado em `publish_meta.children`
 * logo depois de criado (uma reexecução não o recria); no máximo 4 filhos por execução —
 * faltando, devolve `null` e o job se reenfileira; com todos, o pai CAROUSEL com os ids na
 * ordem e a legenda.
 */
async function createCarousel(
  post: EnginePostRow,
  media: EngineMediaItem[],
  account: PublisherAccount,
  request: { current: PublishPayload },
  deps: EngineDeps,
): Promise<string | null> {
  const min = PostType.minMediaItems(PostType.Carousel);
  const max = PostType.maxMediaItems(PostType.Carousel);
  if (media.length < min || media.length > max) {
    throw new PublishingFailedError(carouselOutOfRangeMessage(media.length), true);
  }
  let current = post;
  const meta = (current.publishMeta ?? {}) as Record<string, unknown>;
  const stored = Array.isArray(meta.children) ? (meta.children as unknown[]) : [];
  const children: Array<string | undefined> = stored.map((id) =>
    typeof id === 'string' && id !== '' ? id : undefined,
  );
  let createdNow = 0;
  for (const [index, item] of media.entries()) {
    if (children[index] !== undefined) {
      continue;
    }
    if (createdNow >= PUBLISHING_ENGINE.carouselChildrenPerRun) {
      deps.logger.info(
        {
          post_id: post.id,
          filhos_criados: children.filter((id) => id !== undefined).length,
          total: media.length,
        },
        'Publicação: carrossel continua na próxima execução',
      );
      return null;
    }
    const data = await buildCarouselItem(item, deps);
    children[index] = await createContainerCall(current, data, account, request, deps);
    createdNow += 1;
    const nextMeta = {
      ...((current.publishMeta ?? {}) as Record<string, unknown>),
      children: [...children].map((id) => id ?? null),
    };
    const saved = await updatePublishing(current, { publishMeta: nextMeta });
    if (saved === null) {
      throw new PostChangedError();
    }
    current = saved;
  }
  const ids = children.filter((id): id is string => id !== undefined);
  return createContainerCall(
    current,
    ContainerData.carousel(ids, post.caption),
    account,
    request,
    deps,
  );
}

/** `POST /{ig-user-id}/media` com o log de sucesso (INSTAGRAM-067). */
async function createContainerCall(
  post: EnginePostRow,
  data: MediaContainerData,
  account: PublisherAccount,
  request: { current: PublishPayload },
  deps: EngineDeps,
): Promise<string> {
  request.current = { ...containerParams(data), access_token: tokenOf(account) };
  const id = await deps.publisher.createContainer(account, data);
  await recordPublishSuccess(getDb(), post, PublishStage.Container, request.current, { id });
  return id;
}

/**
 * Cota esgotada (`rescheduleForQuota`, INSTAGRAM-108 a INSTAGRAM-110, INSTAGRAM-221,
 * INSTAGRAM-222): não tenta. Publicando (retomado) → falhou com a próxima tentativa na janela;
 * aprovado ou falhou → agendado; agendado continua. `scheduled_at` = próxima janela livre,
 * erro transitório, lock solto, tentativas intactas. Aviso "Post adiado por limite" só aos
 * gestores. Além do Laravel (INSTAGRAM-373): container e `publish_meta` zerados — os filhos de
 * um carrossel em lotes teriam mais de 24 h no retry.
 */
async function rescheduleForQuota(
  post: EnginePostRow,
  account: EngineAccountRow,
  limit: PublishingLimit,
  request: PublishPayload,
  deps: EngineDeps,
): Promise<void> {
  const { now, logger } = deps;
  const handle = accountHandle(account);
  const client = await loadEngineClient(getDb(), post.clientId);
  const timeZone = displayTimezone(client.timezone);
  const outbox = new MailOutbox();
  const done = await withTransaction(async (tx) => {
    const current = await lockEnginePost(tx, post.id);
    if (
      current === null ||
      current.deletedAt !== null ||
      current.currentVersion !== post.currentVersion ||
      current.status !== post.status
    ) {
      return null;
    }
    const previous = current.scheduledAt ?? now;
    const next = await quotaNextFreeWindow(tx, account.id, limit, now);
    const message = quotaExhaustedMessage(handle, limit.quotaTotal, next, timeZone);
    await recordPublishFailure(tx, current, PublishStage.Quota, request, message, {
      quota_usage: limit.quotaUsage,
      quota_total: limit.quotaTotal,
    });
    // Publicando (retomado de um job morto) → falhou; aprovado ou falhou → agendado.
    const target =
      current.status === PostStatus.Publishing ? PostStatus.Failed : PostStatus.Scheduled;
    const changes: Partial<typeof posts.$inferInsert> = {
      scheduledAt: next,
      lastError: message,
      lastErrorIsPermanent: false,
      nextAttemptAt: target === PostStatus.Failed ? next : null,
      lockedAt: null,
      lockedBy: null,
      externalContainerId: null,
      containerCreatedAt: null,
      containerNextCheckAt: null,
      publishMeta: null,
    };
    let after: EnginePostRow;
    if (current.status === target) {
      const [saved] = await tx
        .update(posts)
        .set(changes)
        .where(eq(posts.id, current.id))
        .returning();
      if (saved === undefined) {
        return null;
      }
      after = saved;
    } else {
      after = await transitionPost(tx, current, target, changes);
    }
    await auditModelChange(
      { model: 'Post', event: 'updated', subjectId: after.id, before: current, after },
      tx,
    );
    await notifyPostRescheduledByQuota(tx, outbox, {
      postId: after.id,
      previousScheduledAt: previous,
      quotaTotal: limit.quotaTotal,
    });
    return { after, next };
  });
  if (done === null) {
    await releaseOwnLock(post.id, now);
    return;
  }
  await outbox.flush();
  logger.warn(
    { post_id: post.id, conta: handle, novo_horario: done.next.toISOString() },
    'Publicação adiada por cota',
  );
}

// ---------------------------------------------------------------------------
// check-container-status (`CheckContainerStatusJob`)

export async function runCheckContainerStatus(
  input: PostJobInput,
  deps: EngineDeps,
): Promise<PostJobResult> {
  return runPostStep(input, deps, async (followUps) => {
    const { now, logger } = deps;
    const db = getDb();
    const post = await loadEnginePost(db, input.postId);
    if (
      post === null ||
      post.currentVersion !== input.version ||
      post.status !== PostStatus.Publishing ||
      post.externalContainerId === null ||
      post.externalPostId !== null
    ) {
      // Já publicou, falhou ou ainda não tem container: nada a checar (INSTAGRAM-083).
      return 'stale';
    }
    // Renova o lock a cada checagem (INSTAGRAM-084).
    const touched = await updatePublishing(post, { lockedAt: now });
    if (touched === null) {
      return 'stale';
    }
    const containerId = post.externalContainerId;
    const account = await loadEngineAccount(db, post.socialAccountId);
    const problem = accountProblem(post, account);
    if (problem !== null || account === null) {
      // Conta que sumiu, mudou de cliente ou precisa reconectar no meio (INSTAGRAM-348).
      await handlePublishFailure(
        {
          post: touched,
          error: new PublishingFailedError(problem ?? PUBLISHING_MESSAGES.noAccount, true),
          stage: PublishStage.Status,
          request: { container_id: containerId, fields: 'status_code,status' },
          handle: account === null ? null : accountHandle(account),
          containerUnaffected: true,
        },
        deps,
      );
      return 'failed:account';
    }
    const publisherAccount = publisherAccountOf(account);
    const handle = publisherAccount.handle;
    const request: PublishPayload = {
      container_id: containerId,
      fields: 'status_code,status',
      access_token: tokenOf(publisherAccount),
    };
    const expired = processingDeadlinePassed(touched.containerCreatedAt, now);
    let status: Awaited<ReturnType<SocialPublisher['containerStatus']>>;
    try {
      status = await deps.publisher.containerStatus(publisherAccount, containerId);
    } catch (error) {
      // Instabilidade na consulta não é falha da publicação: dentro dos 5 min só reconsulta,
      // sem gastar tentativa (INSTAGRAM-086, INSTAGRAM-220).
      if (!expired && !isPermanentPublishError(error)) {
        await recordPublishFailure(db, touched, PublishStage.Status, request, error);
        await recheckLater(touched, followUps, now);
        return 'recheck:error';
      }
      // A reconsulta não respondeu (ou a conta a recusou: token, permissão): nada se soube do
      // container. O de um media_publish sem resposta fica, para o próximo retry reconsultar
      // em vez de criar outro e publicar em dobro (M10, seção 25).
      await handlePublishFailure(
        {
          post: touched,
          error,
          stage: PublishStage.Status,
          request,
          handle,
          containerUnaffected: saysNothingAboutContainer(error),
        },
        deps,
      );
      return 'failed:status';
    }
    await recordPublishSuccess(db, touched, PublishStage.Status, request, {
      status_code: status.code,
      status: status.message === null ? null : cleanMultilineText(status.message),
    });

    if (ContainerStatusCode.isReady(status.code)) {
      // Sem próxima checagem durante o media_publish; FINISHED vale mesmo depois do prazo. A
      // reconsulta respondeu que nada saiu deste container: a marca de um media_publish sem
      // resposta sai junto (o publish-container a grava de novo antes de chamar), M10 — mas fica
      // o `unanswered_at`, porque a chamada sem resposta pode estar em andamento na Meta (§25).
      const saved = await updatePublishing(touched, {
        containerNextCheckAt: null,
        publishMeta: unconfirmedToUnanswered(now),
      });
      if (saved !== null) {
        followUps.push(postJob(JobName.PublishContainer, post.id, input.version));
      }
      return 'finished';
    }
    if (ContainerStatusCode.isFailed(status.code)) {
      await handlePublishFailure(
        {
          post: touched,
          error: PublishingFailedError.containerRejected(
            status.message === null ? null : cleanMultilineText(status.message),
          ),
          stage: PublishStage.Status,
          request,
          handle,
        },
        deps,
      );
      return 'failed:rejected';
    }
    if (status.code === ContainerStatusCode.Published) {
      // Não fomos nós: publicar de novo duplicaria o post no perfil (INSTAGRAM-090).
      await handlePublishFailure(
        {
          post: touched,
          error: new PublishingFailedError(PUBLISHING_MESSAGES.alreadyPublished, true),
          stage: PublishStage.Status,
          request,
          handle,
        },
        deps,
      );
      return 'failed:already_published';
    }
    if (expired) {
      await handlePublishFailure(
        {
          post: touched,
          error: PublishingFailedError.containerTimedOut(),
          stage: PublishStage.Status,
          request,
          handle,
        },
        deps,
      );
      return 'failed:timeout';
    }
    await recheckLater(touched, followUps, now);
    logger.debug({ post_id: post.id }, 'Publicação: container ainda em processamento');
    return 'recheck';
  });
}

/**
 * Erro da reconsulta do status que não diz nada sobre o container: instabilidade (transitório)
 * ou recusa pela conta (token revogado, permissão retirada). Um container que não existe mais
 * (código 100) ou outro erro definitivo da API diz.
 */
function saysNothingAboutContainer(error: unknown): boolean {
  if (!isPermanentPublishError(error)) {
    return true;
  }
  return (
    error instanceof InstagramApiError && (error.isTokenInvalid() || error.isPermissionDenied())
  );
}

/** IN_PROGRESS (ou instabilidade) dentro do prazo: reconsulta em 60 s (INSTAGRAM-092). */
async function recheckLater(
  post: EnginePostRow,
  followUps: EnqueueItem[],
  now: Date,
): Promise<void> {
  const delay = PUBLISHING_ENGINE.recheckSeconds;
  const saved = await updatePublishing(post, {
    containerNextCheckAt: new Date(now.getTime() + delay * 1000),
  });
  if (saved !== null) {
    followUps.push(
      postJob(JobName.CheckContainerStatus, post.id, post.currentVersion, delay * 1000),
    );
  }
}

// ---------------------------------------------------------------------------
// publish-container (`PublishContainerJob`)

export async function runPublishContainer(
  input: PostJobInput,
  deps: EngineDeps,
): Promise<PostJobResult> {
  return runPostStep(input, deps, async (followUps, lock) => {
    const { now, logger } = deps;
    const db = getDb();
    const post = await loadEnginePost(db, input.postId);
    if (
      post === null ||
      post.currentVersion !== input.version ||
      post.status !== PostStatus.Publishing ||
      post.externalContainerId === null
    ) {
      return 'stale';
    }
    // Um media_publish neste container ficou sem resposta e nenhuma reconsulta respondeu
    // depois (o job reentregue depois de o processo morrer no meio da chamada): nada de chamar
    // de novo às cegas. Só a reconsulta diz se a Meta publicou (PUBLISHED) ou não (FINISHED,
    // que tira a marca e volta para cá), M10.
    if (post.externalPostId === null && hasUnconfirmedPublish(post)) {
      const touched = await updatePublishing(post, { lockedAt: now });
      if (touched === null) {
        return 'stale';
      }
      return (await scheduleStatusCheck(touched, 0, followUps, now))
        ? 'recheck:unconfirmed'
        : 'stale';
    }
    const containerId = post.externalContainerId;
    const loadedAccount = await loadEngineAccount(db, post.socialAccountId);
    const problem = accountProblem(post, loadedAccount);
    const willPublish = post.externalPostId === null && problem === null && loadedAccount !== null;
    // Renova o lock antes de publicar (INSTAGRAM-094). Se o media_publish vai ser chamado, a
    // marca de media_publish sem resposta entra no mesmo UPDATE, ANTES da chamada (M10): o
    // processo que morre no meio dela (OOM, kill -9, máquina que cai) deixa o container
    // marcado, e a reconsulta que cair depois do prazo o mantém em vez de descartá-lo. A
    // resposta tira a marca: o id da mídia (publicado) ou a recusa da Meta (tratador). A
    // conexão da trava do post caiu antes daqui: outro job pode publicar; este para.
    if (willPublish) {
      lock.assertHeld();
    }
    let current = await updatePublishing(
      post,
      willPublish ? { lockedAt: now, publishMeta: withUnconfirmedMark() } : { lockedAt: now },
      willPublish ? [isNull(posts.externalPostId)] : [],
    );
    if (current === null) {
      return 'stale';
    }
    if ((problem !== null || loadedAccount === null) && current.externalPostId === null) {
      await handlePublishFailure(
        {
          post: current,
          error: new PublishingFailedError(problem ?? PUBLISHING_MESSAGES.noAccount, true),
          stage: PublishStage.Publish,
          request: { creation_id: containerId },
          handle: loadedAccount === null ? null : accountHandle(loadedAccount),
        },
        deps,
      );
      return 'failed:account';
    }
    // A mídia já saiu no perfil (processo morto depois do media_publish) e a conta deixou de
    // valer: conclui como publicado, sem permalink nem comentário — marcar "Falhou" levaria a
    // um "Publicar de novo" que duplicaria o post no Instagram (além do Laravel).
    const account = problem === null ? loadedAccount : null;
    const publisherAccount = account === null ? null : publisherAccountOf(account);

    let mediaId = current.externalPostId;
    if (mediaId === null) {
      if (publisherAccount === null) {
        return 'stale';
      }
      const handle = publisherAccount.handle;
      const request: PublishPayload = {
        creation_id: containerId,
        access_token: tokenOf(publisherAccount),
      };
      try {
        mediaId = await deps.publisher.publish(publisherAccount, containerId);
      } catch (error) {
        await handlePublishFailure(
          { post: current, error, stage: PublishStage.Publish, request, handle },
          deps,
        );
        return 'failed:publish';
      }
      // Gravado na hora, antes de qualquer outra chamada: uma reexecução retoma daqui sem
      // publicar duas vezes (INSTAGRAM-095). Com o id, a marca de media_publish sem resposta
      // sai: a resposta veio.
      const saved = await updatePublishing(
        current,
        { externalPostId: mediaId, publishMeta: withoutPublishMarks() },
        [isNull(posts.externalPostId)],
      );
      await recordPublishSuccess(db, current, PublishStage.Publish, request, { id: mediaId });
      if (saved === null) {
        logger.error(
          { post_id: post.id, media_id: mediaId },
          'Publicação: o post mudou depois do media_publish; o id da mídia não foi gravado',
        );
        return 'changed';
      }
      current = saved;
    }

    const permalink =
      publisherAccount === null
        ? null
        : await fetchPermalink(current, publisherAccount, mediaId, deps);

    const outbox = new MailOutbox();
    const published = await withTransaction(async (tx) => {
      const locked = await lockEnginePost(tx, current.id);
      if (
        locked === null ||
        locked.deletedAt !== null ||
        locked.currentVersion !== input.version ||
        locked.status !== PostStatus.Publishing
      ) {
        return null;
      }
      const after = await transitionPost(tx, locked, PostStatus.Published, {
        externalPermalink: permalink,
        publishedAt: now,
        lastError: null,
        lastErrorIsPermanent: false,
        nextAttemptAt: null,
        containerNextCheckAt: null,
      });
      await auditModelChange(
        { model: 'Post', event: 'updated', subjectId: after.id, before: locked, after },
        tx,
      );
      // `publish_attempts` não é zerado: o post publicado guarda as falhas que teve (INSTAGRAM-100).
      if (account !== null) {
        await consumeQuota(tx, account.id, now);
      }
      await notifyPostPublished(tx, outbox, { postId: after.id });
      return after;
    });
    if (published === null) {
      return 'changed';
    }
    await outbox.flush();
    if (account !== null && publisherAccount !== null) {
      await forgetQuotaCache(account.id, logger);
      await postFirstComment(published, publisherAccount, mediaId, deps);
    }

    try {
      await releasePostMedia(db, published.id, deps.bridge);
    } catch (error) {
      // No Laravel o releaseAll depois de publicar não era protegido (INSTAGRAM-350).
      logger.warn(
        { post_id: published.id, erro: error instanceof Error ? error.message : String(error) },
        'Não foi possível liberar a ponte de mídia',
      );
    }
    await releasePublishLock(db, published.id);
    logger.info(
      { post_id: published.id, client_id: published.clientId, media_id: mediaId, permalink },
      'Publicação concluída',
    );
    return 'published';
  });
}

/**
 * Permalink (INSTAGRAM-096): sucesso → log `publish` com o link; falha → log de falha e aviso
 * "Permalink indisponível após publicar", link nulo e a publicação segue.
 */
async function fetchPermalink(
  post: EnginePostRow,
  account: PublisherAccount,
  mediaId: string,
  deps: EngineDeps,
): Promise<string | null> {
  const request: PublishPayload = {
    media_id: mediaId,
    fields: 'permalink',
    access_token: tokenOf(account),
  };
  try {
    const raw = await deps.publisher.permalink(account, mediaId);
    // Texto da Meta numa coluna `text`: sem NUL nem controles; vazio vira nulo.
    const link = raw === null ? null : cleanSingleLineText(raw).trim() || null;
    await recordPublishSuccess(getDb(), post, PublishStage.Publish, request, { permalink: link });
    return link;
  } catch (error) {
    await recordPublishFailure(getDb(), post, PublishStage.Publish, request, error);
    deps.logger.warn(
      { post_id: post.id, erro: error instanceof Error ? error.message : String(error) },
      'Permalink indisponível após publicar',
    );
    return null;
  }
}

/**
 * Primeiro comentário (INSTAGRAM-098, POSTS-212): só com texto (aparado), tipo que aceita
 * legenda (não Story) e sem `comment_id` ainda; falha vira log e aviso, sem desfazer a
 * publicação e sem nova tentativa.
 */
async function postFirstComment(
  post: EnginePostRow,
  account: PublisherAccount,
  mediaId: string,
  deps: EngineDeps,
): Promise<void> {
  const message = (post.firstComment ?? '').trim();
  const meta = (post.publishMeta ?? {}) as Record<string, unknown>;
  if (message === '' || !PostType.acceptsCaption(post.type) || meta.comment_id !== undefined) {
    return;
  }
  const request: PublishPayload = { media_id: mediaId, message, access_token: tokenOf(account) };
  let commentId: string;
  try {
    commentId = await deps.publisher.createComment(account, mediaId, message);
  } catch (error) {
    await recordPublishFailure(getDb(), post, PublishStage.Comment, request, error);
    deps.logger.warn(
      { post_id: post.id, erro: error instanceof Error ? error.message : String(error) },
      'Primeiro comentário não publicado',
    );
    return;
  }
  await recordPublishSuccess(getDb(), post, PublishStage.Comment, request, { id: commentId });
  await getDb()
    .update(posts)
    .set({ publishMeta: { ...meta, comment_id: commentId } })
    .where(eq(posts.id, post.id));
}
