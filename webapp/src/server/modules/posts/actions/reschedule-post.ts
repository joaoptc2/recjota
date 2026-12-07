import 'server-only';
import { eq } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import { clients, posts } from '@/server/db/schema';
import { DomainError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { displayTimezone } from '@/server/modules/clients/queries';
import { ApprovalStatus, PostStatus } from '@/shared/enums';
import { isStorableInstant, sameMinute, truncateToMinute } from '@/shared/rules/datetime';
import {
  cannotRescheduleMessage,
  isApprovedVersionCurrent,
  requiresApproval,
  rescheduleSummary,
} from '@/shared/rules/post-lifecycle';
import { POST_FORM_MESSAGES } from '@/shared/schemas/posts';
import { recordPostVersion } from '../persistence';
import { findPostByUlid, type PostRow } from '../records';
import { POST_MESSAGES } from '../rules';
import { clearedFailureColumns, transitionPost } from '../transition';

export interface RescheduleResult {
  post: PostRow;
  /** A data mudou (nasceu a versão "Reagendado de … para …"). */
  changed: boolean;
}

/**
 * Reagendar (`ReschedulePost`, POSTS-053 a POSTS-056): o caso de uso que o
 * arrastar do calendário (passo C2) e o menu de ação do celular chamam.
 * Post publicando ou publicado não se move ("Um post publicado não pode ser
 * reagendado.", 409: negar por estado é frase, não 403, POSTS-151); data
 * no passado é aceita (POSTS-056, POSTS-230). Mesma data (no minuto) não
 * gera versão; data nova incrementa `current_version` e grava "Reagendado
 * de {antes} para {depois}" no fuso do cliente.
 *
 * Diferenças do Laravel (ARQUITETURA, seção 18): roda numa transação com o
 * post travado e autoriza `reschedule` aqui (POSTS-324); a data é gravada
 * no minuto (POSTS-339); aprovação que valia para a versão anterior
 * continua valendo (só a data mudou: `approved_version` acompanha a versão
 * nova; no Laravel a aprovação ficava presa à versão antiga e o despachante
 * pulava o post sem aviso, POSTS-229); e um post "Falhou" reagendado para
 * uma data volta para a fila (POSTS-340): com a aprovação valendo (ou sem
 * aprovação exigida) vai para "Agendado" com as tentativas e o erro
 * zerados; sem ela, volta para rascunho, para ser enviado de novo ao
 * cliente.
 */
export async function reschedulePost(
  ctx: RequestContext,
  postUlid: string,
  scheduledAt: Date | null,
): Promise<RescheduleResult> {
  // `Invalid Date` (RangeError no `toISOString`) ou ano de cinco dígitos (erro de
  // banco): recusa no campo, antes de abrir a transação.
  if (scheduledAt !== null && !isStorableInstant(scheduledAt)) {
    throw ValidationError.field('scheduledAt', POST_FORM_MESSAGES.scheduledAt);
  }
  return withTransaction(async (tx) => {
    const before = await findPostByUlid(postUlid, tx, { forUpdate: true });
    assertCan(ctx, postPolicy, 'reschedule', before);
    return applyReschedule(tx, ctx, before, scheduledAt);
  });
}

/**
 * O reagendamento em si, para quem já carregou o post **travado** (`FOR
 * UPDATE`) na própria transação e já autorizou `reschedule`: o "mover para o
 * dia" do calendário (`movePostToDay`), que precisa ler a hora atual do post
 * na mesma transação em que grava a nova. Confere o status (publicando ou
 * publicado → 409 com a frase), compara no minuto, grava a versão
 * "Reagendado de … para …" e a auditoria.
 */
export async function applyReschedule(
  tx: Transaction,
  ctx: RequestContext,
  before: PostRow,
  scheduledAt: Date | null,
): Promise<RescheduleResult> {
  if (scheduledAt !== null && !isStorableInstant(scheduledAt)) {
    throw ValidationError.field('scheduledAt', POST_FORM_MESSAGES.scheduledAt);
  }
  if (!PostStatus.isMovableInCalendar(before.status)) {
    throw new DomainError(cannotRescheduleMessage(before.status), {
      code: 'post_not_movable',
      status: 409,
    });
  }
  if (sameMinute(before.scheduledAt, scheduledAt)) {
    return { post: before, changed: false };
  }
  const [client] = await tx
    .select({ timezone: clients.timezone })
    .from(clients)
    .where(eq(clients.id, before.clientId))
    .limit(1);
  const version = before.currentVersion + 1;
  const next = truncateToMinute(scheduledAt);
  const approvalStillValid = isApprovedVersionCurrent(before);
  const base = {
    scheduledAt: next,
    currentVersion: version,
    approvedVersion: approvalStillValid ? version : before.approvedVersion,
  };

  let post: PostRow;
  if (before.status === PostStatus.Failed && next !== null) {
    post =
      approvalStillValid || !requiresApproval(before)
        ? await transitionPost(tx, before, PostStatus.Scheduled, {
            ...base,
            ...clearedFailureColumns(),
          })
        : await transitionPost(tx, before, PostStatus.Draft, {
            ...base,
            ...clearedFailureColumns(),
            approvalStatus: ApprovalStatus.Pending,
            approvedVersion: null,
          });
  } else {
    const [saved] = await tx.update(posts).set(base).where(eq(posts.id, before.id)).returning();
    if (saved === undefined) {
      throw new NotFoundError(POST_MESSAGES.postNotFound);
    }
    post = saved;
  }

  await recordPostVersion(
    tx,
    post,
    rescheduleSummary(before.scheduledAt, post.scheduledAt, displayTimezone(client?.timezone)),
    ctx.user?.id ?? null,
  );
  await auditModelChange(
    { model: 'Post', event: 'updated', subjectId: post.id, before, after: post, causer: ctx },
    tx,
  );
  return { post, changed: true };
}
