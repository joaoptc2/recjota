import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import {
  applyReschedule,
  rescheduleTimeZone,
} from '@/server/modules/posts/actions/reschedule-post';
import { findPostByUlid } from '@/server/modules/posts/records';
import { POST_MESSAGES } from '@/server/modules/posts/rules';
import { PostStatus } from '@/shared/enums';
import { sameMinute, truncateToMinute } from '@/shared/rules/datetime';
import {
  publishOutcomeUnknown,
  RETRY_MESSAGES,
  retryWouldDuplicate,
} from '@/shared/rules/publishing';
import { retryPostSchema } from '@/shared/schemas/publishing';

/**
 * "Publicar de novo" na página do post "Falhou" (além do Laravel, em que nenhuma tela devolvia
 * o post à fila, POSTS-340/INSTAGRAM-379; decisão na ARQUITETURA, seção 25): é o reagendamento
 * para agora (`applyReschedule`, as mesmas regras do calendário), com `reschedule` no post
 * (posts.schedule no cliente). Com a aprovação valendo (ou sem aprovação exigida) o post vai
 * para "Agendado" com tentativas, erro e lock zerados, e o despachante o pega na próxima
 * passada (em até um minuto); com a aprovação de outra versão, volta para rascunho, para ser
 * enviado de novo ao cliente. O container que uma falha transitória no `media_publish` manteve
 * fica (`keepsFailedContainer`): o motor o reconsulta e para em PUBLISHED se a Meta publicou
 * apesar do erro, em vez de criar outro e publicar em dobro (INSTAGRAM-090). Post que não está
 * "Falhou" → 409; post que o Instagram já publicou (INSTAGRAM-346) ou que falhou de vez com o
 * container de um `media_publish` sem resposta (`publishOutcomeUnknown`) → 409 com o que
 * conferir; ULID que não passa no schema → 404, como o inexistente.
 */
export async function retryFailedPost(
  ctx: RequestContext,
  input: { postUlid: unknown },
  now: Date = new Date(),
): Promise<{ message: string; status: PostStatus }> {
  const parsed = retryPostSchema.safeParse(input);
  if (!parsed.success) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  return withTransaction(async (tx) => {
    const before = await findPostByUlid(parsed.data.postUlid, tx, { forUpdate: true });
    assertCan(ctx, postPolicy, 'reschedule', before);
    const timeZone = await rescheduleTimeZone(tx, before);
    if (before.status !== PostStatus.Failed) {
      throw new DomainError(RETRY_MESSAGES.notFailed, { code: 'post_not_failed', status: 409 });
    }
    if (retryWouldDuplicate(before)) {
      throw new DomainError(RETRY_MESSAGES.alreadyPublished, {
        code: 'post_already_published',
        status: 409,
      });
    }
    // Um media_publish ficou sem resposta e a falha foi definitiva antes de uma reconsulta
    // responder: pode ter saído. Nada de publicar às cegas; o caminho é conferir o perfil e
    // reagendar pelo calendário (M10, §25).
    if (publishOutcomeUnknown(before)) {
      throw new DomainError(RETRY_MESSAGES.unconfirmedPublish, {
        code: 'post_publish_unconfirmed',
        status: 409,
      });
    }
    // Mesmo minuto da data gravada não mudaria nada: o próximo minuto.
    let target = truncateToMinute(now);
    if (sameMinute(before.scheduledAt, target)) {
      target = new Date(target.getTime() + 60_000);
    }
    const { post } = await applyReschedule(tx, ctx, before, target, timeZone);
    return {
      status: post.status,
      message:
        post.status === PostStatus.Scheduled ? RETRY_MESSAGES.queued : RETRY_MESSAGES.backToDraft,
    };
  });
}
