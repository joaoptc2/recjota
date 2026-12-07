import 'server-only';
import { and, count, eq, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clients, mediaAssets, postMedia, socialAccounts } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { displayTimezone } from '@/server/modules/clients/queries';
import { toLocalInputIn } from '@/shared/rules/datetime';
import {
  COMPOSER_MESSAGES,
  type ComposerAccountInput,
  composerBlockingIssues,
  composerWarnings,
} from '@/shared/rules/posts';
import { findPostByUlid, type PostRow } from './records';

/**
 * Contrato para o envio para aprovação (bloco 3 da Fase B). O pedido em si
 * (revisão interna, link mágico, e-mails, fila) não existe ainda: aqui fica
 * a conferência que ele precisa fazer antes de enviar — a mesma lista
 * "Resolva antes de enviar para aprovação" que o composer mostra, calculada
 * de novo no servidor a partir do que está gravado (`composerBlockingIssues`,
 * src/shared/rules/posts.ts) —, e a permissão de pedir aprovação
 * (`requestApproval` = `approvals.request`; no Laravel o composer não a
 * conferia e o criador enviava, POSTS-225).
 *
 * Uso esperado no bloco 3 (`sendForApproval(ctx, postUlid)`): salvar o que
 * está no composer (`savePostDraft`), abrir a transação com o post travado,
 * chamar `assertPostReadyForApproval(ctx, post, tx)` e só então transicionar
 * (`transitionPost`) para `in_review` ou `awaiting_client`.
 */

export interface ApprovalReadiness {
  /** Pontos que impedem o envio (vazio = pronto). */
  blockers: string[];
  /** Avisos que não impedem (alertas azuis). */
  warnings: string[];
  /** Quem age pode pedir aprovação (`approvals.request` no cliente). */
  canRequestApproval: boolean;
}

/** Calcula a lista de bloqueios do post gravado. */
export async function computeApprovalReadiness(
  ctx: RequestContext,
  post: PostRow,
  db: DbOrTx = getDb(),
  now: Date = new Date(),
): Promise<ApprovalReadiness> {
  const [client] = await db
    .select({ timezone: clients.timezone })
    .from(clients)
    .where(eq(clients.id, post.clientId))
    .limit(1);
  const timeZone = displayTimezone(client?.timezone);
  const media = await db
    .select({
      filename: mediaAssets.filename,
      mimeType: mediaAssets.mimeType,
      sizeBytes: mediaAssets.sizeBytes,
      width: mediaAssets.width,
      height: mediaAssets.height,
      durationMs: mediaAssets.durationMs,
    })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(eq(postMedia.postId, post.id), isNull(mediaAssets.deletedAt)))
    .orderBy(postMedia.position);
  let account: ComposerAccountInput | null = null;
  if (post.socialAccountId !== null) {
    const [row] = await db
      .select({
        accountType: socialAccounts.accountType,
        connectionStatus: socialAccounts.connectionStatus,
        username: socialAccounts.username,
        displayName: socialAccounts.displayName,
      })
      .from(socialAccounts)
      .where(and(eq(socialAccounts.id, post.socialAccountId), isNull(socialAccounts.deletedAt)))
      .limit(1);
    account = row ?? null;
  }
  const [accounts] = await db
    .select({ total: count() })
    .from(socialAccounts)
    .where(and(eq(socialAccounts.clientId, post.clientId), isNull(socialAccounts.deletedAt)));
  const input = {
    type: post.type,
    media,
    account,
    clientHasAccounts: (accounts?.total ?? 0) > 0,
    caption: post.caption ?? '',
    scheduledAt: toLocalInputIn(post.scheduledAt, timeZone),
    currentScheduledAt: post.scheduledAt,
    timeZone,
    now,
  };
  return {
    blockers: composerBlockingIssues(input),
    warnings: composerWarnings(input),
    canRequestApproval: can(ctx, postPolicy, 'requestApproval', post),
  };
}

/** Bloqueios do post por ULID (`view` no post; 403 para cliente alheio, 404 para inexistente). */
export async function getApprovalReadiness(
  ctx: RequestContext,
  postUlid: string,
  now: Date = new Date(),
): Promise<ApprovalReadiness> {
  const db = getDb();
  const post = await findPostByUlid(postUlid, db);
  assertCan(ctx, postPolicy, 'view', post);
  return computeApprovalReadiness(ctx, post, db, now);
}

/**
 * O que o envio do bloco 3 chama antes de transicionar: sem `approvals.request`
 * → 403; com bloqueios → erro de validação no campo `caption` com "Corrija os
 * pontos listados antes de enviar para aprovação." (POSTS-075, POSTS-133) e
 * a lista em `details.blockers`.
 */
export async function assertPostReadyForApproval(
  ctx: RequestContext,
  post: PostRow,
  db: DbOrTx,
  now: Date = new Date(),
): Promise<ApprovalReadiness> {
  assertCan(ctx, postPolicy, 'requestApproval', post);
  const readiness = await computeApprovalReadiness(ctx, post, db, now);
  if (readiness.blockers.length > 0) {
    throw new ValidationError(
      { caption: [COMPOSER_MESSAGES.fixBeforeSending] },
      COMPOSER_MESSAGES.fixBeforeSending,
      { details: { blockers: readiness.blockers } },
    );
  }
  return readiness;
}
