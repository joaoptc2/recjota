import { ApprovalStatus } from '../enums/approval-status';
import { PostStatus } from '../enums/post-status';
import type { PostType } from '../enums/post-type';
import { formatDateTimeIn, truncateToMinute } from './datetime';

/**
 * Invariantes e utilitários do post (`../app/Models/Post.php`,
 * `../app/Actions/Posts/*`), em código puro: o que o motor de publicação
 * (Fase C) e os casos de uso de `src/server/modules/posts` consultam.
 */

/** A tentativa de número 6 é a última (POSTS-028). */
export const MAX_PUBLISH_ATTEMPTS = 5;
/** Lock de publicação vale 15 min (um processo morto não trava o post para sempre). */
export const LOCK_TTL_MINUTES = 15;
/** Container da Meta vence em 24 h. */
export const CONTAINER_TTL_HOURS = 24;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface VersionedPost {
  currentVersion: number;
  approvedVersion: number | null;
}

/** A aprovação vale para uma versão específica (POSTS-029). */
export function isApprovedVersionCurrent(post: VersionedPost): boolean {
  return post.approvedVersion !== null && post.approvedVersion === post.currentVersion;
}

/** `locked_at` mais recente que agora − 15 min (POSTS-030). */
export function isLocked(post: { lockedAt: Date | null }, now: Date): boolean {
  return (
    post.lockedAt !== null && post.lockedAt.getTime() > now.getTime() - LOCK_TTL_MINUTES * MINUTE
  );
}

/** `publish_attempts` ≤ 5 (POSTS-031). */
export function hasPublishAttemptsLeft(post: { publishAttempts: number }): boolean {
  return post.publishAttempts <= MAX_PUBLISH_ATTEMPTS;
}

/** Container criado há menos de 24 h (POSTS-031). */
export function hasUsableContainer(
  post: { externalContainerId: string | null; containerCreatedAt: Date | null },
  now: Date,
): boolean {
  return (
    post.externalContainerId !== null &&
    post.containerCreatedAt !== null &&
    post.containerCreatedAt.getTime() > now.getTime() - CONTAINER_TTL_HOURS * HOUR
  );
}

/**
 * Chave de idempotência dos jobs: `post:{id}:v{versão}` (POSTS-032). Um job
 * de uma versão antiga nunca publica o conteúdo novo, e o mesmo job rodando
 * duas vezes reconhece o que já fez.
 */
export function idempotencyKey(post: { id: number; currentVersion: number }): string {
  return `post:${post.id}:v${post.currentVersion}`;
}

// ---------------------------------------------------------------------------
// Conteúdo relevante e versões (POSTS-046, POSTS-048)

export interface PostContent {
  type: PostType;
  caption: string | null;
  firstComment: string | null;
  scheduledAt: Date | null;
  socialAccountId: number | null;
  media: ReadonlyArray<{ mediaAssetId: number; position: number; altText: string | null }>;
}

/**
 * "Conteúdo relevante" (o que o cliente vê), para decidir se nasce versão
 * nova: legenda, primeiro comentário, tipo, data, conta e a mídia em ordem
 * com o texto alternativo. A campanha não entra (POSTS-217). A data entra
 * no minuto (POSTS-339): segundos gravados por outro caminho não contam
 * como mudança.
 */
export function relevantContentKey(content: PostContent): string {
  return JSON.stringify([
    content.caption,
    content.firstComment,
    content.type,
    content.scheduledAt === null ? null : truncateToMinute(content.scheduledAt).toISOString(),
    content.socialAccountId,
    [...content.media]
      .sort((a, b) => a.position - b.position)
      .map((item) => [item.mediaAssetId, item.position, item.altText]),
  ]);
}

/** O que do post vai no container do Instagram (`containerContentKey`). */
export interface ContainerContent {
  type: PostType;
  caption: string | null;
  socialAccountId: number | null;
  media: ReadonlyArray<{
    mediaAssetId: number;
    position: number;
    thumbnailOffsetMs: number | null;
    coverPath: string | null;
  }>;
}

/**
 * Chave do que o container do Instagram leva do post: tipo, legenda, conta e mídia na ordem
 * (com o quadro e a capa do vídeo). Mudou → o container mantido por uma falha transitória no
 * `media_publish` não serve mais e sai junto com `publish_meta` (INSTAGRAM-226: no Laravel ele
 * era reaproveitado e o Instagram publicava a legenda e a mídia antigas). A data e o primeiro
 * comentário ficam de fora: não vão no container, e descartá-lo por eles tiraria a reconsulta
 * que barra a publicação em dobro (INSTAGRAM-090).
 */
export function containerContentKey(content: ContainerContent): string {
  return JSON.stringify([
    content.type,
    content.caption,
    content.socialAccountId,
    [...content.media]
      .sort((a, b) => a.position - b.position)
      .map((item) => [item.mediaAssetId, item.position, item.thumbnailOffsetMs, item.coverPath]),
  ]);
}

export interface SnapshotInput {
  type: PostType;
  caption: string | null;
  firstComment: string | null;
  scheduledAt: Date | null;
  socialAccountId: number | null;
  campaignId: number | null;
  status: PostStatus;
  media: ReadonlyArray<{
    mediaAssetId: number;
    position: number;
    altText: string | null;
    thumbnailOffsetMs: number | null;
    filename: string | null;
    checksum: string | null;
  }>;
}

/** Snapshot imutável da versão (`RecordPostVersion::snapshot`, POSTS-046), em snake_case como no Laravel. */
export function versionSnapshot(post: SnapshotInput): Record<string, unknown> {
  return {
    type: post.type,
    caption: post.caption,
    first_comment: post.firstComment,
    scheduled_at: post.scheduledAt === null ? null : post.scheduledAt.toISOString(),
    social_account_id: post.socialAccountId,
    campaign_id: post.campaignId,
    status: post.status,
    media: [...post.media]
      .sort((a, b) => a.position - b.position)
      .map((item) => ({
        media_asset_id: item.mediaAssetId,
        position: item.position,
        alt_text: item.altText,
        thumbnail_offset_ms: item.thumbnailOffsetMs,
        filename: item.filename,
        checksum: item.checksum,
      })),
  };
}

export const VERSION_SUMMARIES = Object.freeze({
  created: 'Rascunho criado',
  changed: 'Conteúdo alterado',
});

/** "Reagendado de {dd/mm/aaaa HH:MM|sem data} para {…}" no fuso do cliente (POSTS-055, POSTS-140). */
export function rescheduleSummary(
  before: Date | null,
  after: Date | null,
  timeZone: string,
): string {
  const label = (date: Date | null) =>
    date === null ? 'sem data' : formatDateTimeIn(date, timeZone);
  return `Reagendado de ${label(before)} para ${label(after)}`;
}

/** "Um post {status em minúsculas} não pode ser reagendado." (POSTS-053, POSTS-139). */
export function cannotRescheduleMessage(status: PostStatus): string {
  return `Um post ${PostStatus.label(status).toLowerCase()} não pode ser reagendado.`;
}

/** Editar post aprovado ou agendado devolve ao cliente (POSTS-051). */
export function returnsToClientOnEdit(status: PostStatus): boolean {
  return status === PostStatus.Approved || status === PostStatus.Scheduled;
}

/** O post tem aprovação a respeitar (`approval_status` ≠ `not_required`). */
export function requiresApproval(post: { approvalStatus: ApprovalStatus }): boolean {
  return post.approvalStatus !== ApprovalStatus.NotRequired;
}
