import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import { approvalLinks, type posts } from '@/server/db/schema';
import { ConflictError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { recordPostVersion } from '@/server/modules/posts/persistence';
import { clearedFailureColumns, transitionPost } from '@/server/modules/posts/transition';
import { ApprovalStatus, PostStatus } from '@/shared/enums';
import {
  CONSENT_LIMITS,
  CONSENT_WITHDRAW_SUMMARIES,
  type WithdrawCounts,
  type WithdrawReason,
  withdrawOutcomeFor,
} from '@/shared/rules/consents';
import { requiresApproval } from '@/shared/rules/post-lifecycle';
import { lockMedia, lockPosts, type MediaRow, postIdsUsingMedia } from './records';

type PostRow = typeof posts.$inferSelect;

/**
 * Tirar posts do fluxo quando a mídia perde a autorização (ESPEC-FASE-5, CFM-D13; trilha C1).
 *
 * - Revisão interna, aguardando cliente, aprovado, agendado (e "Falhou", que voltaria a publicar)
 *   → "Rascunho" por `transitionPost`, com versão nova (o pedido pendente da versão antiga não
 *   decide mais nem é lembrado, como na guarda de restauração), aprovação pendente e
 *   `approved_version` nula quando o cliente exige aprovação, os links de aprovação do post
 *   revogados e a auditoria.
 * - Publicado → vai para a lista "Retirar do ar à mão" (derivada dos termos revogados ou vencidos;
 *   nada a gravar aqui).
 * - "Publicando" (só com a publicação automática) → aviso no log; quem confere é a página do post.
 * - O resto (rascunho, ajustes, reprovado, cancelado) não muda: o envio passa pela conferência.
 *
 * A retirada não é decisão do cliente e não conta rodada (A.10, item 25).
 */
export interface WithdrawResult extends WithdrawCounts {
  draftedUlids: string[];
  takedownUlids: string[];
}

export async function withdrawPostsForMedia(
  tx: DbOrTx,
  ctx: RequestContext,
  lockedPosts: readonly PostRow[],
  reason: WithdrawReason,
  now: Date,
): Promise<WithdrawResult> {
  const result: WithdrawResult = {
    drafted: 0,
    takedown: 0,
    publishing: 0,
    draftedUlids: [],
    takedownUlids: [],
  };
  for (const before of lockedPosts) {
    const outcome = withdrawOutcomeFor(before.status);
    if (outcome === 'takedown') {
      result.takedown += 1;
      result.takedownUlids.push(before.ulid);
      continue;
    }
    if (outcome === 'publishing') {
      result.publishing += 1;
      logger.warn(
        { post_id: before.id, reason },
        'Autorização de imagem deixou de valer com o post sendo publicado: confira na página do post',
      );
      continue;
    }
    if (outcome !== 'drafted') {
      continue;
    }
    const approval = requiresApproval(before)
      ? { approvalStatus: ApprovalStatus.Pending, approvedVersion: null }
      : {};
    const after = await transitionPost(tx, before, PostStatus.Draft, {
      ...(before.status === PostStatus.Failed ? clearedFailureColumns() : {}),
      nextAttemptAt: null,
      lockedAt: null,
      lockedBy: null,
      currentVersion: before.currentVersion + 1,
      ...approval,
    });
    await recordPostVersion(tx, after, CONSENT_WITHDRAW_SUMMARIES[reason], ctx.user?.id ?? null);
    await tx
      .update(approvalLinks)
      .set({ revokedAt: now })
      .where(and(eq(approvalLinks.postId, before.id), isNull(approvalLinks.revokedAt)));
    await auditModelChange(
      { model: 'Post', event: 'updated', subjectId: before.id, before, after, causer: ctx },
      tx,
    );
    result.drafted += 1;
    result.draftedUlids.push(before.ulid);
  }
  return result;
}

/** A leitura sem trava ficou velha: um post (ou uma mídia) entrou no meio. Refaz do começo. */
export class UsageChangedError extends Error {
  constructor() {
    super('O uso das mídias mudou entre a leitura e a trava.');
    this.name = 'UsageChangedError';
  }
}

function sameOrSubset(found: readonly number[], locked: ReadonlySet<number>): boolean {
  return found.every((id) => locked.has(id));
}

export interface LockedUsage {
  posts: PostRow[];
  media: MediaRow[];
}

/**
 * Trava, na ordem global (A.8), os posts que usam as mídias e depois as mídias; relê os posts
 * com as mídias já travadas (ninguém liga a mídia a um post novo sem esperar: a chave estrangeira
 * de `post_media` pede `FOR KEY SHARE` na mídia) e lança `UsageChangedError` se apareceu post
 * fora da trava. Os ids das mídias vêm de quem chama (`mediaIds`, já lidos).
 */
export async function lockUsage(
  tx: Transaction,
  mediaIds: readonly number[],
  expectedPostIds: readonly number[],
): Promise<LockedUsage> {
  const lockedPosts = await lockPosts(tx, expectedPostIds);
  const media = await lockMedia(tx, mediaIds);
  const again = await postIdsUsingMedia(tx, mediaIds);
  const locked = new Set(lockedPosts.map((post) => post.id));
  if (!sameOrSubset(again, locked)) {
    throw new UsageChangedError();
  }
  return { posts: lockedPosts.filter((post) => again.includes(post.id)), media };
}

/**
 * Roda `work` numa transação, refazendo sozinho (até 3 vezes, revisão adversarial) quando a leitura
 * sem trava ficou velha; na terceira, 409 com `racedMessage`. `prepare` lê, sem trava, o que vai
 * ser travado (mídias e posts) a cada tentativa.
 */
export async function withUsageRetries<P, T>(
  prepare: (db: DbOrTx) => Promise<P>,
  work: (tx: Transaction, prepared: P) => Promise<T>,
  racedMessage: string,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const prepared = await prepare(getDb());
    try {
      return await withTransaction((tx) => work(tx, prepared));
    } catch (error) {
      if (!(error instanceof UsageChangedError)) {
        throw error;
      }
      if (attempt >= CONSENT_LIMITS.attempts) {
        throw new ConflictError(racedMessage, { code: 'consent_usage_changed' });
      }
    }
  }
}
