import 'server-only';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { socialAccounts } from '@/server/db/schema';
import { InstagramApiError } from '@/server/integrations/instagram/errors';
import type { Logger } from '@/server/lib/logger';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { notifyPostPublishFailed } from '@/server/modules/notifications/publishing';
import { transitionPost } from '@/server/modules/posts/transition';
import { ConnectionStatus, PostStatus, type PublishStage } from '@/shared/enums';
import { hasUsableContainer } from '@/shared/rules/post-lifecycle';
import { attemptsExhaustedMessage, failureOutcome } from '@/shared/rules/publishing';
import { cleanMultilineText } from '@/shared/rules/text';
import { type PublicMediaBridge, releasePostMedia } from './bridge';
import { isPermanentPublishError, publishFailureMessage } from './errors';
import { type PublishPayload, recordPublishFailure } from './publish-logger';
import { type EnginePostRow, lockEnginePost } from './records';

/**
 * Único lugar que decide o destino de um post cuja publicação falhou (`PublishFailureHandler`,
 * INSTAGRAM-101 a INSTAGRAM-107, INSTAGRAM-351, INSTAGRAM-375):
 *
 * - grava o log da chamada que falhou (mascarado, com a tentativa corrente) e só então conta:
 *   tentativas = contador + 1; esgotou = transitória e tentativas > 5; definitiva = permanente
 *   ou esgotou;
 * - "Falhou" com o motivo em pt-BR (`last_error`), `last_error_is_permanent`, a próxima
 *   tentativa pelo backoff (1m/5m/15m/1h/4h) ou nula, e o lock sempre solto;
 * - o container fica só quando a falha não é definitiva, a etapa é `publish` e ele ainda vale
 *   (< 24 h): o retry não cria outro; senão container, `container_created_at` e `publish_meta`
 *   são zerados e a ponte é solta (erro ao soltar vira aviso, sem interromper);
 * - erro 190 marca a conta inteira como `expired` (se ainda não estava), com auditoria e
 *   **sem** o aviso "Reconecte o Instagram" (INSTAGRAM-351): o aviso é o desta falha;
 * - aviso "Post não publicado" (e-mail, linha em `notifications` e push) aos gestores (ou
 *   owners/admins) e ao autor **só na falha definitiva**; a transitória não avisa ninguém.
 *
 * Tudo numa transação com o post travado; o e-mail e o push saem depois do commit. Se o post
 * já não está "Publicando" na mesma versão (outro job tratou a mesma falha, alguém o excluiu),
 * nada é gravado nem avisado: duas checagens que recebem o mesmo ERROR avisam uma vez.
 */

export interface PublishFailureInput {
  post: Pick<EnginePostRow, 'id' | 'currentVersion'>;
  error: unknown;
  stage: PublishStage;
  /** Payload da chamada que falhou (vai mascarado para o `publish_logs`). */
  request: PublishPayload;
  /** "@usuário" da conta, ou `null` sem conta ("a conta" na mensagem). */
  handle: string | null;
}

export interface PublishFailureDeps {
  now: Date;
  logger: Logger;
  bridge: PublicMediaBridge;
}

export type PublishFailureResult =
  | {
      handled: true;
      post: EnginePostRow;
      message: string;
      definitive: boolean;
      keptContainer: boolean;
    }
  | { handled: false };

export async function handlePublishFailure(
  input: PublishFailureInput,
  deps: PublishFailureDeps,
): Promise<PublishFailureResult> {
  const { now, logger } = deps;
  const permanent = isPermanentPublishError(input.error);
  // O `error_user_msg` da Meta entra na mensagem acionável: sem NUL nem controles (o
  // Postgres recusa o NUL em `text`).
  const reason = cleanMultilineText(publishFailureMessage(input.error, input.handle));
  const outbox = new MailOutbox();

  const result = await withTransaction(async (tx) => {
    const current = await lockEnginePost(tx, input.post.id);
    if (
      current === null ||
      current.deletedAt !== null ||
      current.currentVersion !== input.post.currentVersion ||
      current.status !== PostStatus.Publishing
    ) {
      return null;
    }
    await recordPublishFailure(
      tx,
      {
        id: current.id,
        publishAttempts: current.publishAttempts,
        socialAccountId: current.socialAccountId,
      },
      input.stage,
      input.request,
      input.error,
    );
    const outcome = failureOutcome(current.publishAttempts, permanent, now);
    const message = outcome.exhausted ? attemptsExhaustedMessage(outcome.attempts, reason) : reason;
    const keptContainer =
      !outcome.definitive && input.stage === 'publish' && hasUsableContainer(current, now);
    const after = await transitionPost(tx, current, PostStatus.Failed, {
      publishAttempts: outcome.attempts,
      lastError: message,
      lastErrorIsPermanent: outcome.definitive,
      nextAttemptAt: outcome.nextAttemptAt,
      containerNextCheckAt: null,
      lockedAt: null,
      lockedBy: null,
      ...(keptContainer
        ? {}
        : { externalContainerId: null, containerCreatedAt: null, publishMeta: null }),
    });
    // Linha automática do model Post (status), sem causador: o job não tem usuário.
    await auditModelChange(
      { model: 'Post', event: 'updated', subjectId: after.id, before: current, after },
      tx,
    );
    if (
      input.error instanceof InstagramApiError &&
      input.error.isTokenInvalid() &&
      after.socialAccountId !== null
    ) {
      const [account] = await tx
        .select()
        .from(socialAccounts)
        .where(
          and(
            tenantScope(systemContext(), socialAccounts.clientId),
            eq(socialAccounts.id, after.socialAccountId),
          ),
        )
        .for('update')
        .limit(1);
      if (
        account !== undefined &&
        account.deletedAt === null &&
        account.connectionStatus !== ConnectionStatus.Expired
      ) {
        const [marked] = await tx
          .update(socialAccounts)
          .set({
            connectionStatus: ConnectionStatus.Expired,
            lastError: input.error.actionableMessage(),
            updatedAt: now,
          })
          .where(
            and(
              eq(socialAccounts.id, account.id),
              ne(socialAccounts.connectionStatus, ConnectionStatus.Expired),
              isNull(socialAccounts.deletedAt),
            ),
          )
          .returning();
        if (marked !== undefined) {
          await auditModelChange(
            {
              model: 'SocialAccount',
              event: 'updated',
              subjectId: account.id,
              before: account,
              after: marked,
            },
            tx,
          );
        }
      }
    }
    if (outcome.definitive) {
      await notifyPostPublishFailed(tx, outbox, {
        postId: after.id,
        reason: message,
        stage: input.stage,
      });
    }
    return { after, message, definitive: outcome.definitive, keptContainer, outcome };
  });

  if (result === null) {
    logger.info(
      { post_id: input.post.id, etapa: input.stage },
      'Publicação: a falha já foi tratada ou o post mudou; nada a gravar',
    );
    return { handled: false };
  }
  await outbox.flush();
  if (!result.keptContainer) {
    try {
      await releasePostMedia(getDb(), result.after.id, deps.bridge);
    } catch (error) {
      logger.warn(
        { post_id: result.after.id, erro: error instanceof Error ? error.message : String(error) },
        'Não foi possível liberar a ponte de mídia',
      );
    }
  }
  const level = result.definitive ? 'error' : 'warn';
  logger[level](
    {
      post_id: result.after.id,
      client_id: result.after.clientId,
      etapa: input.stage,
      tentativa: result.outcome.attempts,
      permanente: result.definitive,
      proxima: result.after.nextAttemptAt?.toISOString() ?? null,
      erro: input.error instanceof Error ? input.error.message : String(input.error),
    },
    'Publicação falhou',
  );
  return {
    handled: true,
    post: result.after,
    message: result.message,
    definitive: result.definitive,
    keptContainer: result.keptContainer,
  };
}
