import 'server-only';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { approvalPolicy, postPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { approvals, MorphType, posts } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { findPostByUlid } from '@/server/modules/posts/records';
import { POST_MESSAGES } from '@/server/modules/posts/rules';
import { ApprovalStatus } from '@/shared/enums';
import { VIDEO_REVIEW_MESSAGES } from '@/shared/rules/video-review';
import { revisionRoundSchema } from '@/shared/schemas/approvals';
import { clientBasics } from '../records';
import { approvalRowsOfPosts, deliveriesFromRows } from '../rounds';

const RETURN_STATUSES = [ApprovalStatus.ChangesRequested, ApprovalStatus.Rejected] as const;

/**
 * "Não contar esta rodada" / "Contar esta rodada de novo" (ESPEC-FASE-5, V-D8; V.4 item 4): a
 * entrega pelo número V (calculado na hora, V-D3) e, para tirar da conta, o motivo (1 a 500
 * caracteres, só a equipe vê). Autorização: `view` no post e `approvalPolicy.manageRounds`
 * (`approvals.request` no cliente: owner, admin, gestor; criador e usuário do cliente → 403).
 *
 * Travas na ordem da A.8: o post (`FOR UPDATE`, o mesmo que a decisão e o reenvio travam) e
 * depois as linhas de `approvals` daquela versão com "Ajustes solicitados" ou "Reprovado", em
 * ordem de id. A gravação é condicional ao estado atual (`round_excluded_at` nulo ou não): duas
 * marcações que se cruzam gravam uma vez; a segunda lê "Nada mudou". Uma decisão nova que chega
 * junto espera a trava do post e cria outra V; a V marcada continua a mesma.
 *
 * Auditoria: `Approval updated` no post (`activity_log` sem o texto do motivo, que é livre e pode
 * citar alguém; fica só `has_reason`). Cliente arquivado → 404 (como toda edição).
 */
export async function setRevisionRoundCounted(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ message: string; changed: boolean }> {
  const data = parseInput(revisionRoundSchema, input);
  return withTransaction(async (tx) => {
    const found = await findPostByUlid(data.postUlid, tx);
    assertCan(ctx, postPolicy, 'view', found);
    assertCan(ctx, approvalPolicy, 'manageRounds', { clientId: found.clientId });
    if ((await clientBasics(found.clientId, tx)).deletedAt !== null) {
      throw new NotFoundError(POST_MESSAGES.clientArchivedEdit);
    }
    const [post] = await tx
      .select()
      .from(posts)
      .where(eq(posts.id, found.id))
      .limit(1)
      .for('update');
    if (post === undefined) {
      throw new NotFoundError(POST_MESSAGES.postNotFound);
    }
    const rows = (await approvalRowsOfPosts(tx, [post.id])).get(post.id) ?? [];
    const delivery = deliveriesFromRows(rows, post.currentVersion).find(
      (item) => item.number === data.delivery,
    );
    if (delivery === undefined) {
      throw new NotFoundError(VIDEO_REVIEW_MESSAGES.deliveryNotFound);
    }
    const returning = await tx
      .select({ id: approvals.id, roundExcludedAt: approvals.roundExcludedAt })
      .from(approvals)
      .where(
        and(
          eq(approvals.postId, post.id),
          eq(approvals.postVersion, delivery.postVersion),
          inArray(approvals.status, [...RETURN_STATUSES]),
        ),
      )
      .orderBy(asc(approvals.id))
      .for('update');
    if (returning.length === 0) {
      throw new DomainError(VIDEO_REVIEW_MESSAGES.roundNotAReturn(delivery.label), {
        code: 'revision_round_not_a_return',
        status: 422,
      });
    }
    const ids = returning.map((row) => row.id);
    const changed = data.counted
      ? await tx
          .update(approvals)
          .set({ roundExcludedAt: null, roundExcludedBy: null, roundExcludedReason: null })
          .where(and(inArray(approvals.id, ids), isNotNull(approvals.roundExcludedAt)))
          .returning({ id: approvals.id })
      : await tx
          .update(approvals)
          .set({
            roundExcludedAt: now,
            roundExcludedBy: ctx.user?.id ?? null,
            roundExcludedReason: data.reason,
          })
          .where(and(inArray(approvals.id, ids), isNull(approvals.roundExcludedAt)))
          .returning({ id: approvals.id });
    if (changed.length === 0) {
      return {
        message: VIDEO_REVIEW_MESSAGES.roundNothingToChange(delivery.label, data.counted),
        changed: false,
      };
    }
    await recordActivity(
      {
        logName: 'Approval',
        description: 'updated',
        event: 'updated',
        subject: { type: MorphType.Post, id: post.id },
        causerId: ctx.user?.id ?? null,
        properties: {
          client_id: post.clientId,
          post_ulid: post.ulid,
          delivery: delivery.label,
          post_version: delivery.postVersion,
          old: { round_counted: !data.counted },
          attributes: { round_counted: data.counted, has_reason: data.reason !== null },
        },
      },
      tx,
    );
    return {
      message: data.counted
        ? VIDEO_REVIEW_MESSAGES.roundIncluded(delivery.label)
        : VIDEO_REVIEW_MESSAGES.roundExcluded(delivery.label),
      changed: true,
    };
  });
}
