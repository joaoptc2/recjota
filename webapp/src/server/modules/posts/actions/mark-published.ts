import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { auditModelChange, recordActivity } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { approvalLinks, clients, MorphType } from '@/server/db/schema';
import { DomainError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone } from '@/server/modules/clients/queries';
import { postMediaCoverage } from '@/server/modules/consents/records';
import { PostStatus } from '@/shared/enums';
import { localDateIn } from '@/shared/rules/agency-time';
import { CONSENT_MESSAGES } from '@/shared/rules/consents';
import { localInputToUtc } from '@/shared/rules/datetime';
import {
  chosenPublishedAt,
  isPublishedAtInFuture,
  MANUAL_PUBLISH_MESSAGES,
  notMarkableMessage,
} from '@/shared/rules/manual-publish';
import { isLocked } from '@/shared/rules/post-lifecycle';
import {
  MARK_PUBLISHED_FIELDS,
  markPublishedSchema,
  retryPostSchema,
} from '@/shared/schemas/publishing';
import { findPostByUlid, type PostRow } from '../records';
import { POST_MESSAGES } from '../rules';
import { transitionPost } from '../transition';

export interface MarkPublishedResult {
  post: PostRow;
  /** Links de aprovação do post que ainda valiam e foram revogados. */
  revokedLinks: number;
  message: string;
}

/**
 * "Marcar como publicado" (Fase 1, o organizador; ARQUITETURA §34): a equipe postou à mão no
 * Instagram e registra no sistema. Sem equivalente no Laravel, que só chegava a "Publicado" pelo
 * motor.
 *
 * - Autoriza `publish` no post (posts.publish no cliente: owner, admin e gestor vinculado; o
 *   criador e o cliente nunca); post de outro cliente → 403, inexistente ou ULID malformado → 404.
 * - Na transação, com o post travado (`FOR UPDATE`): cliente arquivado → 404; situação que não
 *   seja aprovado ou agendado → 409 com o motivo e o que fazer (vem antes do `lock_version`: quem
 *   perde a corrida de dois cliques lê "já está marcado como publicado"); `lock_version`
 *   diferente do que a tela recebeu → 409 neutro (o post mudou depois que a tela abriu); post
 *   travado pelo motor (só com a publicação automática ligada) → 409.
 * - `published_at`: agora, ou a data e hora local no fuso do cliente (`localInputToUtc`, a regra
 *   do horário de verão do composer); no futuro (além do minuto da tela) → erro no campo. O campo
 *   chega com o "agora" de quando a página abriu: mandado sem mexer (`publishedAtShown` igual),
 *   vale o agora do envio (`chosenPublishedAt`).
 *   `external_permalink`: o link do Instagram, opcional e validado no schema.
 * - Transita para "Publicado" por `transitionPost` (approved/scheduled → published, as transições
 *   manuais da Fase 1), zerando o que era do motor (próxima tentativa, trava, aviso de erro, a
 *   próxima checagem de container); revoga os links de aprovação do post que ainda valiam (o
 *   post publicado não volta ao cliente) e grava a auditoria: a mudança de status
 *   (`auditModelChange`) e a linha "Marcado como publicado" com a data e o link.
 *
 * - Autorizações de imagem (ESPEC-FASE-5, trilha C1): mídia com termo revogado ou vencido, ou com
 *   paciente sem termo válido, recusa com 409 citando o arquivo.
 *
 * Pedidos de aprovação pendentes não existem para post aprovado ou agendado da versão atual (a
 * aprovação ou a dispensa dela é o que leva a esses estados); os de versões antigas já não
 * aparecem na fila nem geram lembrete (`remindPendingApprovals` confere a versão atual).
 */
export async function markPostPublished(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<MarkPublishedResult> {
  const data = parseInput(markPublishedSchema, input);
  if (!retryPostSchema.safeParse({ postUlid: data.postUlid }).success) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  return withTransaction(async (tx) => {
    const before = await findPostByUlid(data.postUlid, tx, { forUpdate: true });
    assertCan(ctx, postPolicy, 'publish', before);

    const [client] = await tx
      .select({ timezone: clients.timezone })
      .from(clients)
      .where(and(eq(clients.id, before.clientId), isNull(clients.deletedAt)))
      .limit(1);
    if (client === undefined) {
      throw new NotFoundError(POST_MESSAGES.clientArchivedEdit);
    }
    // A situação antes do `lock_version`: quem perde a corrida de dois "Marcar como publicado"
    // (ou chega depois de o cliente pedir ajustes) lê o motivo — "já está marcado como publicado" —
    // em vez do "o post mudou" neutro, que fica para o post que mudou e continua marcável.
    if (!PostStatus.canBeMarkedPublished(before.status)) {
      throw new DomainError(notMarkableMessage(before.status), {
        code: 'post_not_markable',
        status: 409,
      });
    }
    if (before.lockVersion !== data.expectedLockVersion) {
      throw new DomainError(MANUAL_PUBLISH_MESSAGES.conflict, {
        code: 'post_version_conflict',
        status: 409,
      });
    }
    if (isLocked(before, now)) {
      throw new DomainError(MANUAL_PUBLISH_MESSAGES.locked, { code: 'post_locked', status: 409 });
    }
    // Autorizações de imagem (ESPEC-FASE-5, revisão adversarial; trilha C1): na hora, para todo
    // cliente, com as mídias e os termos travados em `FOR SHARE` depois do post (A.8). Termo
    // revogado ou vencido, ou paciente sem termo válido → 409 com o arquivo; "Sem classificação"
    // e "Sem paciente" não travam aqui (a conferência da C2 cobra a marcação no envio).
    const coverage = await postMediaCoverage(
      tx,
      before.id,
      localDateIn(now, displayTimezone(client.timezone)),
      { lock: true },
    );
    const blocked = coverage.find(
      (item) => item.coverage.kind === 'revoked' || item.coverage.kind === 'expired',
    );
    if (blocked !== undefined) {
      throw new DomainError(CONSENT_MESSAGES.markPublishedBlocked(blocked.filename), {
        code: 'consent_not_valid',
        status: 409,
      });
    }
    const missing = coverage.find((item) => item.coverage.kind === 'missing');
    if (missing !== undefined) {
      throw new DomainError(CONSENT_MESSAGES.markPublishedMissing(missing.filename), {
        code: 'consent_missing',
        status: 409,
      });
    }

    let publishedAt = now;
    const chosen = chosenPublishedAt(data.publishedAt, data.publishedAtShown);
    if (chosen !== null) {
      const parsed = localInputToUtc(chosen, displayTimezone(client.timezone));
      if (parsed === null) {
        throw ValidationError.field(
          MARK_PUBLISHED_FIELDS.publishedAt,
          MANUAL_PUBLISH_MESSAGES.publishedAt,
        );
      }
      if (isPublishedAtInFuture(parsed, now)) {
        throw ValidationError.field(
          MARK_PUBLISHED_FIELDS.publishedAt,
          MANUAL_PUBLISH_MESSAGES.publishedAtFuture,
        );
      }
      publishedAt = parsed;
    }

    const post = await transitionPost(tx, before, PostStatus.Published, {
      publishedAt,
      externalPermalink: data.permalink,
      nextAttemptAt: null,
      lockedAt: null,
      lockedBy: null,
      lastError: null,
      lastErrorIsPermanent: false,
      containerNextCheckAt: null,
    });

    const revoked = await tx
      .update(approvalLinks)
      .set({ revokedAt: now })
      .where(and(eq(approvalLinks.postId, post.id), isNull(approvalLinks.revokedAt)))
      .returning({ id: approvalLinks.id });

    await auditModelChange(
      { model: 'Post', event: 'updated', subjectId: post.id, before, after: post, causer: ctx },
      tx,
    );
    await recordActivity(
      {
        logName: 'Post',
        description: MANUAL_PUBLISH_MESSAGES.auditDescription,
        event: 'marked_published',
        subject: { type: MorphType.Post, id: post.id },
        causerId: ctx.user?.id ?? null,
        properties: {
          previous_status: before.status,
          published_at: publishedAt.toISOString(),
          external_permalink: data.permalink,
          revoked_links: revoked.length,
        },
      },
      tx,
    );
    return { post, revokedLinks: revoked.length, message: MANUAL_PUBLISH_MESSAGES.done };
  });
}
