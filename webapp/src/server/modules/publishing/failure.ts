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
import { ConnectionStatus, PostStatus, PublishStage } from '@/shared/enums';
import { hasUsableContainer } from '@/shared/rules/post-lifecycle';
import {
  attemptsExhaustedMessage,
  failureOutcome,
  hasUnansweredPublish,
  hasUnconfirmedPublish,
  PUBLISH_UNANSWERED_AT_META_KEY,
  PUBLISH_UNCONFIRMED_META_KEY,
} from '@/shared/rules/publishing';
import { cleanMultilineText } from '@/shared/rules/text';
import { type PublicMediaBridge, releasePostMedia } from './bridge';
import { isPermanentPublishError, mediaPublishUnanswered, publishFailureMessage } from './errors';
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
 * - o container fica quando a falha é transitória na etapa `publish` e ele ainda vale (< 24 h):
 *   o retry não cria outro. Com o `media_publish` sem resposta (rede, prazo, HTTP ≥ 500, 2xx
 *   malformado, `mediaPublishUnanswered`) ele fica com a marca `publish_meta.publish_unconfirmed`
 *   (gravada pelo `publish-container` antes da chamada) — também na 6ª falha (esgotou), como
 *   marca de que o `media_publish` pode ter saído (`publishOutcomeUnknown`: a página troca o
 *   "Publicar de novo" pelo que conferir, M10/ARQUITETURA §25). Com a recusa da Meta (HTTP 4xx:
 *   limite de chamadas, código desconhecido) o post não saiu: o container fica sem a marca para
 *   o retry automático e, na 6ª, sai como no Laravel — a não ser que uma chamada anterior no
 *   mesmo container tenha ficado sem resposta (`publish_meta.unanswered_at`, Fase E): aí a recusa
 *   não prova que nada saiu, e o container fica com a marca, transitória ou definitiva (a Meta
 *   pode estar publicando a chamada anterior). O container marcado (ou só com o
 *   `unanswered_at`, devolvido com a marca) fica também quando a
 *   falha não diz nada sobre ele (`containerUnaffected`: a reconsulta do status ficou sem
 *   resposta ou foi recusada pela conta, ou a conta do post deixou de valer) e ele ainda vale:
 *   só a reconsulta responde se a Meta publicou, e descartá-lo levaria o retry (ou o "Publicar
 *   de novo") a criar outro e publicar em dobro — além do Laravel, que o descartava. Senão
 *   container, `container_created_at` e `publish_meta` são zerados. A ponte é solta sempre que
 *   o motor não vai voltar sozinho (container descartado ou falha definitiva; erro ao soltar
 *   vira aviso, sem interromper);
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
  /**
   * A falha não diz nada sobre o container (a reconsulta do status ficou sem resposta ou foi
   * recusada pela conta; a conta do post deixou de valer): o container marcado com
   * `media_publish` sem resposta fica (ARQUITETURA, seção 25).
   */
  containerUnaffected?: boolean;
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
    const transientOnPublish =
      !permanent && input.stage === PublishStage.Publish && current.externalContainerId !== null;
    // `media_publish` sem resposta (rede, prazo, 5xx, 2xx malformado): o retry reconsulta o
    // container em vez de criar outro, e a marca (gravada antes da chamada) fica. Esgotada
    // (6ª), o container fica mesmo assim — a Meta pode ter publicado e não há retry
    // automático: é a marca que barra o "Publicar de novo" cego (publishOutcomeUnknown).
    const unconfirmedOnPublish =
      transientOnPublish &&
      mediaPublishUnanswered(input.error) &&
      (outcome.definitive || hasUsableContainer(current, now));
    // A Meta respondeu e recusou esta chamada, mas uma anterior no mesmo container ficou sem
    // resposta (`unanswered_at`, Fase E, §25): a recusa (a Meta não publica o mesmo container
    // duas vezes; código 100, por exemplo) não prova que nada saiu — aquela chamada pode ter
    // publicado depois de a reconsulta ler FINISHED. O container fica com a marca, transitória
    // ou definitiva (permanente, 6ª): a página troca o "Publicar de novo" pelo que conferir e o
    // retry, ou o calendário, reconsulta em vez de chamar às cegas.
    const refusedAfterUnanswered =
      input.stage === PublishStage.Publish &&
      current.externalContainerId !== null &&
      !mediaPublishUnanswered(input.error) &&
      hasUnansweredPublish(current) &&
      (outcome.definitive || hasUsableContainer(current, now));
    // A Meta respondeu e recusou (4xx: limite de chamadas, código desconhecido): o post não
    // saiu. O container fica para o retry automático, sem a marca; esgotada (6ª), sai como no
    // Laravel e o "Publicar de novo" continua valendo.
    const refusedOnPublish =
      !refusedAfterUnanswered &&
      transientOnPublish &&
      !mediaPublishUnanswered(input.error) &&
      !outcome.definitive &&
      hasUsableContainer(current, now);
    // A reconsulta do container marcado não respondeu (ou a conta caiu antes dela): ele fica,
    // transitória ou definitiva — o próximo retry, ou o reagendamento depois de reconectar,
    // o reconsulta; o vencido sai no `enterPublishing` (INSTAGRAM-225). Vale também para o
    // container que só guarda o instante de uma chamada sem resposta (`unanswered_at`: uma
    // reconsulta FINISHED tirou a marca, mas o `publish-container` seguinte não rodou — processo
    // ou Redis caiu — e a rede de segurança o reconsultou): a Meta pode estar publicando aquela
    // chamada, e descartá-lo levaria o retry a criar outro e publicar em dobro (Fase E, §25). A
    // marca volta, para o "Publicar de novo" cego continuar proibido na falha definitiva.
    const unconfirmedUnanswered =
      input.stage !== PublishStage.Publish &&
      input.containerUnaffected === true &&
      (hasUnconfirmedPublish(current) || hasUnansweredPublish(current)) &&
      hasUsableContainer(current, now);
    const keptContainer =
      unconfirmedOnPublish || refusedAfterUnanswered || refusedOnPublish || unconfirmedUnanswered;
    const { [PUBLISH_UNCONFIRMED_META_KEY]: _mark, ...unmarkedMeta } = current.publishMeta ?? {};
    // Chamada sem resposta (agora ou antes): a marca e o instante da primeira (`unanswered_at`).
    const unconfirmedMeta = {
      ...unmarkedMeta,
      [PUBLISH_UNCONFIRMED_META_KEY]: true,
      [PUBLISH_UNANSWERED_AT_META_KEY]:
        typeof unmarkedMeta[PUBLISH_UNANSWERED_AT_META_KEY] === 'string'
          ? unmarkedMeta[PUBLISH_UNANSWERED_AT_META_KEY]
          : now.toISOString(),
    };
    const after = await transitionPost(tx, current, PostStatus.Failed, {
      publishAttempts: outcome.attempts,
      lastError: message,
      lastErrorIsPermanent: outcome.definitive,
      nextAttemptAt: outcome.nextAttemptAt,
      containerNextCheckAt: null,
      lockedAt: null,
      lockedBy: null,
      ...(unconfirmedOnPublish ||
      refusedAfterUnanswered ||
      (unconfirmedUnanswered && !hasUnconfirmedPublish(current))
        ? { publishMeta: unconfirmedMeta }
        : refusedOnPublish
          ? { publishMeta: Object.keys(unmarkedMeta).length === 0 ? null : unmarkedMeta }
          : keptContainer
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
  if (!result.keptContainer || result.definitive) {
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
