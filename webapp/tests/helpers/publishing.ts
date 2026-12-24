import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { mediaAssets, notifications, posts, publishLogs } from '@/server/db/schema';
import { getSocialPublisher } from '@/server/integrations/instagram';
import type { EnqueueItem } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import type { Logger } from '@/server/lib/logger';
import { type PublicMediaBridge, publicMediaBridge } from '@/server/modules/publishing/bridge';
import { checkContainers, dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import {
  type EngineDeps,
  runCheckContainerStatus,
  runCreateContainer,
  runPublishContainer,
} from '@/server/modules/publishing/engine';
import { ApprovalStatus, PostStatus, PostType, RoleName } from '@/shared/enums';
import {
  attachMediaToPost,
  type ClientRow,
  createClient,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
  type MediaAssetKind,
  type PostRow,
  type SocialAccountWithToken,
  type UserRow,
} from './factories';
import type { FetchMock } from './http';
import { captureLogger } from './log-capture';
import { jpeg, png } from './media';

/**
 * Apoio dos testes do motor de publicação (Fase C, passo C2): post publicável com mídia de
 * verdade no disco (a ponte confere o MIME real), dependências do motor com o relógio injetado
 * e os jobs seguintes capturados (o teste roda cada etapa quando quer), e as respostas da Graph
 * API interceptadas com as fixtures reais.
 */

export const GRAPH = 'https://graph.instagram.com/v23.0';
export const ACCESS_TOKEN = 'IGAAtokenDoMotorDePublicacao0000';
export const APP_SECRET = 'segredo-do-app-do-motor';

export interface Harness {
  log: ReturnType<typeof captureLogger>;
  enqueued: EnqueueItem[];
  deps(now: Date, overrides?: Partial<EngineDeps>): EngineDeps;
}

export function engineHarness(): Harness {
  const log = captureLogger();
  const enqueued: EnqueueItem[] = [];
  return {
    log,
    enqueued,
    deps(now, overrides = {}) {
      return {
        now,
        logger: log.logger,
        publisher: getSocialPublisher({ logger: log.logger, now: () => now }),
        bridge: publicMediaBridge,
        enqueue: async (items) => {
          enqueued.push(...items);
        },
        ...overrides,
      };
    },
  };
}

/** Grava o arquivo original da mídia no `STORAGE_PATH` e o caminho no registro. */
export async function storeOriginal(
  assetId: number,
  clientId: number,
  ulid: string,
  content: Buffer,
) {
  const localPath = `clients/${clientId}/midia/${ulid}-original`;
  const absolute = path.join(getEnv().STORAGE_PATH, localPath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
  await getDb().update(mediaAssets).set({ localPath }).where(eq(mediaAssets.id, assetId));
}

/** Um MP4 mínimo que o `file-type` reconhece como `video/mp4`. */
export function tinyMp4(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x20ftypisom\x00\x00\x02\x00isomiso2avc1mp41', 'latin1'),
    Buffer.alloc(64),
  ]);
}

export interface PublishableSetup {
  client: ClientRow;
  gestor: UserRow;
  author: UserRow;
  account: SocialAccountWithToken;
  post: PostRow;
  media: Array<{ id: number; ulid: string }>;
}

/**
 * Cliente com gestor e criador, conta conectada com token e um post aprovado (versão 1),
 * agendado no passado em relação a `now`, com `mediaCount` mídias de verdade no disco.
 */
export async function publishablePost(options: {
  now: Date;
  type?: PostType;
  kinds?: MediaAssetKind[];
  caption?: string | null;
  firstComment?: string | null;
  status?: 'approved' | 'scheduled' | 'failed' | 'publishing';
  post?: Partial<typeof posts.$inferInsert>;
  account?: Parameters<typeof createSocialAccount>[0];
  clientName?: string;
}): Promise<PublishableSetup> {
  const client = await createClient({ name: options.clientName ?? 'Café Aurora' });
  const gestor = await createUser({
    role: RoleName.Gestor,
    name: 'Gestora Ana',
    email: `gestora-${client.id}@agencia.test`,
    clients: [client],
  });
  const author = await createUser({
    role: RoleName.Criador,
    name: 'Criador Bruno',
    email: `criador-${client.id}@agencia.test`,
    clients: [client],
  });
  const account = await createSocialAccount({
    clientId: client.id,
    accessToken: ACCESS_TOKEN,
    username: `loja_${client.id}`,
    externalId: `17841400000${String(client.id).padStart(4, '0')}`,
    ...options.account,
  });
  const type = options.type ?? PostType.FeedImage;
  const status = options.status ?? 'approved';
  const post = await createPost({
    clientId: client.id,
    socialAccountId: account.id,
    createdBy: author.id,
    type,
    caption: options.caption === undefined ? 'Legenda do post #cafe' : options.caption,
    firstComment: options.firstComment ?? null,
    scheduledAt: new Date(options.now.getTime() - 60_000),
    status:
      status === 'scheduled'
        ? PostStatus.Scheduled
        : status === 'failed'
          ? PostStatus.Failed
          : status === 'publishing'
            ? PostStatus.Publishing
            : PostStatus.Approved,
    approvalStatus: ApprovalStatus.Approved,
    approvedVersion: 1,
    currentVersion: 1,
    ...options.post,
  });
  const kinds =
    options.kinds ??
    (type === PostType.Carousel
      ? (['image', 'image', 'image'] as MediaAssetKind[])
      : type === PostType.FeedVideo || type === PostType.Reel
        ? (['video'] as MediaAssetKind[])
        : (['image'] as MediaAssetKind[]));
  const media: Array<{ id: number; ulid: string }> = [];
  for (const [index, kind] of kinds.entries()) {
    const asset = await createMediaAsset({ clientId: client.id, kind });
    const content =
      kind === 'video' ? tinyMp4() : index % 2 === 0 ? await jpeg(40, 50) : await png(40, 50);
    await storeOriginal(asset.id, client.id, asset.ulid, content);
    await attachMediaToPost(post, asset, { position: index });
    media.push({ id: asset.id, ulid: asset.ulid });
  }
  return { client, gestor, author, account, post, media };
}

export async function postRow(id: number): Promise<PostRow> {
  const [row] = await getDb().select().from(posts).where(eq(posts.id, id));
  if (row === undefined) {
    throw new Error(`post ${id} sumiu`);
  }
  return row;
}

export async function logsOf(postId: number) {
  return getDb()
    .select()
    .from(publishLogs)
    .where(eq(publishLogs.postId, postId))
    .orderBy(publishLogs.id);
}

export async function notificationsOf(type: string) {
  return getDb().select().from(notifications).where(eq(notifications.type, type));
}

// ---------------------------------------------------------------------------
// Respostas da Graph API (fixtures reais de tests/fixtures/instagram)

export function mockQuota(http: FetchMock, externalId: string, data?: unknown, times = 1) {
  const reply = http.on('GET', `${GRAPH}/${externalId}/content_publishing_limit`, {
    query: { fields: 'quota_usage,config' },
  });
  if (data === undefined) {
    reply.replyFixture('instagram/content_publishing_limit.json', { times });
  } else {
    reply.replyJson(data, { times });
  }
}

export function quotaPayload(usage: number, total = 50, duration = 86_400) {
  return {
    data: [{ quota_usage: usage, config: { quota_total: total, quota_duration: duration } }],
  };
}

export function mockCreateContainer(
  http: FetchMock,
  externalId: string,
  id = '17889455560051444',
  body?: (body: string) => boolean,
) {
  http
    .on('POST', `${GRAPH}/${externalId}/media`, body === undefined ? {} : { body })
    .replyJson({ id });
}

export function mockStatus(http: FetchMock, containerId: string, fixtureName: string) {
  http
    .on('GET', `${GRAPH}/${containerId}`, { query: { fields: 'status_code,status' } })
    .replyFixture(`instagram/${fixtureName}.json`);
}

export function mockPublish(http: FetchMock, externalId: string, mediaId = '17895695668004550') {
  http.on('POST', `${GRAPH}/${externalId}/media_publish`).replyJson({ id: mediaId });
}

export function mockPermalink(http: FetchMock, mediaId = '17895695668004550') {
  http
    .on('GET', `${GRAPH}/${mediaId}`, { query: { fields: 'permalink' } })
    .replyFixture('instagram/permalink.json');
}

export function mockComment(http: FetchMock, mediaId = '17895695668004550') {
  http.on('POST', `${GRAPH}/${mediaId}/comments`).replyFixture('instagram/comment.json');
}

/** Corpo form-urlencoded da chamada como objeto. */
export function formOf(body: unknown): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(String(body ?? '')));
}

/** Chamadas feitas para um caminho da Graph API (método + caminho sem a versão). */
export function callsTo(http: FetchMock, method: string, graphPath: string) {
  return http
    .calls()
    .filter(
      (call) => call.method === method && new URL(call.fullUrl).pathname === `/v23.0${graphPath}`,
    );
}

/**
 * Roda os jobs capturados em ordem (a "fila síncrona" do Laravel), ignorando os atrasos, até
 * a fila esvaziar ou `max` jobs. Devolve os nomes rodados.
 */
export async function drain(harness: Harness, deps: EngineDeps, max = 30): Promise<string[]> {
  const ran: string[] = [];
  while (harness.enqueued.length > 0 && ran.length < max) {
    const item = harness.enqueued.shift() as EnqueueItem;
    ran.push(item.name);
    const payload = item.payload as { postId: number; version: number };
    switch (item.name) {
      case 'create-container':
        await runCreateContainer(payload, deps);
        break;
      case 'check-container-status':
        await runCheckContainerStatus(payload, deps);
        break;
      case 'publish-container':
        await runPublishContainer(payload, deps);
        break;
      case 'dispatch-due-posts':
        await dispatchDuePosts({ now: deps.now, logger: deps.logger, enqueue: deps.enqueue });
        break;
      case 'check-containers':
        await checkContainers({ now: deps.now, logger: deps.logger, enqueue: deps.enqueue });
        break;
      default:
        throw new Error(`job inesperado: ${item.name}`);
    }
  }
  return ran;
}

/** Ponte de teste que anota quais mídias foram soltas. */
export function recordingBridge(): PublicMediaBridge & { released: number[] } {
  const released: number[] = [];
  return {
    released,
    publish: (asset, now) => publicMediaBridge.publish(asset, now),
    async release(asset) {
      released.push(asset.id);
    },
  };
}

export type { Logger };
