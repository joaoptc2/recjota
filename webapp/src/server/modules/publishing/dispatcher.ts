import 'server-only';
import { and, asc, eq, isNotNull, isNull, lte, or, type SQL, sql } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients, posts, socialAccounts } from '@/server/db/schema';
import { type EnqueueItem, enqueueMany, JobName } from '@/server/jobs/queues';
import { INSTAGRAM_DISABLED_LOG, instagramEnabled } from '@/server/lib/features';
import type { Logger } from '@/server/lib/logger';
import { postScopes } from '@/server/modules/posts/scopes';
import { prunePublishLogsBatched } from '@/server/modules/system/retention';
import { PostStatus } from '@/shared/enums';
import { accountHandle } from '@/shared/rules/posts';
import {
  containerCheckLine,
  containerCheckSummary,
  dispatchedLine,
  dispatchSkippedLine,
  dispatchSummary,
  PUBLISHING_ENGINE,
} from '@/shared/rules/publishing';
import { restoreInvalidMessage, restoreListState, restorePendingMessage } from './restore-list';
import { withTryAdvisoryLock } from './step-lock';

/**
 * Rotinas do motor (adaptação 4: casos de uso chamados pelos jobs de rotina, sem console):
 *
 * - `dispatchDuePosts` = `posts:dispatch-due` (agendamento `despachar-publicacoes`, a cada
 *   minuto; INSTAGRAM-053 a INSTAGRAM-056, INSTAGRAM-157, INSTAGRAM-227);
 * - `checkContainers` = `instagram:check-containers` (agendamento `checar-containers`, a cada
 *   minuto; INSTAGRAM-189, INSTAGRAM-158), mais a saída do estado preso de INSTAGRAM-347.
 *
 * "Uma passada por vez" (o `withoutOverlapping` do Laravel): cada rotina roda com um advisory
 * lock de sessão; a passada que chega com outra em andamento sai sem fazer nada. Contexto de
 * sistema explícito (INSTAGRAM-171). As linhas e o resumo que o comando imprimia vão para o
 * log e para o resultado do job.
 */

export interface RoutineDeps {
  now: Date;
  logger: Logger;
  enqueue?: (items: readonly EnqueueItem[]) => Promise<void>;
}

async function enqueueAll(deps: RoutineDeps, items: EnqueueItem[]): Promise<void> {
  if (items.length === 0) {
    return;
  }
  if (deps.enqueue !== undefined) {
    await deps.enqueue(items);
    return;
  }
  await enqueueMany(items);
}

/**
 * O banco voltou e a lista do `posts:before-restore` não foi aplicada (ARQUITETURA §32): o post que
 * já está no Instagram pode ter voltado "Agendado" ou "Aguardando cliente", o alterado com a data
 * antiga. Enquanto a lista existe, o motor não publica nada — o `posts:after-restore` é impossível
 * de pular. A lista que existe e não se lê também fecha (não dá para saber o que ela protege). A
 * mensagem (no log, a cada passada; e o aviso vermelho da Saúde do sistema) diz o que rodar.
 */
async function restoreSuspension(logger: Logger): Promise<string | null> {
  const state = await restoreListState();
  if (state.kind === 'none') {
    return null;
  }
  const message =
    state.kind === 'pending'
      ? `Publicação suspensa. ${restorePendingMessage(state.list)}`
      : `Publicação suspensa. ${restoreInvalidMessage()}`;
  logger.warn(state.kind === 'pending' ? { ponto: state.list.pointLabel } : {}, message);
  return message;
}

export interface DispatchResult {
  /** `false` quando outra passada estava em andamento. */
  ran: boolean;
  /** A lista do `posts:before-restore` não foi aplicada: nada foi despachado. */
  suspended?: true;
  /** Publicação automática desligada (`INSTAGRAM_ENABLED`, ARQUITETURA §34): nada foi despachado. */
  disabled?: true;
  dispatched: number;
  skipped: number;
  lines: string[];
  summary: string;
}

/**
 * Despachante: até `limit` (20) posts elegíveis (vencidos, retry vencido ou presos sem
 * container), sem lock e com a aprovação que deixa publicar (não exigida, ou da versão atual),
 * por `scheduled_at` (os sem data primeiro, como no MySQL) e `id`; enfileira `create-container`
 * com a versão atual. Só seleciona: quem trava é o job. Post sem conta entra, para falhar com
 * instrução clara. Post excluído e post de cliente arquivado ficam de fora (decisão,
 * INSTAGRAM-364).
 *
 * Divergência do Laravel (INSTAGRAM-227, ARQUITETURA §25): lá o limite vale antes do filtro de
 * versão, e os posts com a aprovação de outra versão (os presos pelo reagendamento do calendário,
 * INSTAGRAM-228, que o importador traz) ocupavam as vagas — com 20 deles vencidos, nada mais
 * publicava. Aqui o filtro vai no SQL, antes do limite; os pulados continuam no log com a linha do
 * motivo (INSTAGRAM-055), por uma consulta à parte com o mesmo limite.
 */
export async function dispatchDuePosts(
  deps: RoutineDeps,
  options: { limit?: number } = {},
): Promise<DispatchResult> {
  const limit = Math.max(1, Math.trunc(options.limit ?? PUBLISHING_ENGINE.dispatchLimit));
  // Modo organizador: o agendamento não é registrado; um disparo que sobrou na fila não despacha.
  if (!instagramEnabled()) {
    deps.logger.info(INSTAGRAM_DISABLED_LOG);
    return {
      ran: true,
      disabled: true,
      dispatched: 0,
      skipped: 0,
      lines: [],
      summary: INSTAGRAM_DISABLED_LOG,
    };
  }
  const suspended = await restoreSuspension(deps.logger);
  if (suspended !== null) {
    return { ran: true, suspended: true, dispatched: 0, skipped: 0, lines: [], summary: suspended };
  }
  const followUps: EnqueueItem[] = [];
  const locked = await withTryAdvisoryLock('publishing-routine:dispatch-due-posts', async () => {
    const due = (approval: SQL) =>
      getDb()
        .select({
          id: posts.id,
          currentVersion: posts.currentVersion,
          approvedVersion: posts.approvedVersion,
          approvalStatus: posts.approvalStatus,
          username: socialAccounts.username,
          displayName: socialAccounts.displayName,
          accountId: socialAccounts.id,
        })
        .from(posts)
        .innerJoin(clients, eq(clients.id, posts.clientId))
        .leftJoin(
          socialAccounts,
          and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
        )
        .where(
          and(
            tenantScope(systemContext(), posts.clientId),
            postScopes.notDeleted(),
            isNull(clients.deletedAt),
            postScopes.eligibleForPublishing(deps.now),
            postScopes.unlocked(deps.now),
            approval,
          ),
        )
        .orderBy(sql`${posts.scheduledAt} asc nulls first`, asc(posts.id))
        .limit(limit);
    const rows = await due(postScopes.approvalAllowsPublishing());
    // Aprovação vale para uma versão: editou depois, não sai (INSTAGRAM-055). Só para o log.
    const skippedRows = await due(postScopes.approvalOfOtherVersion());
    const lines: string[] = [];
    let dispatched = 0;
    for (const row of rows) {
      followUps.push({
        name: JobName.CreateContainer,
        payload: { postId: row.id, version: row.currentVersion },
      });
      dispatched += 1;
      lines.push(
        dispatchedLine(
          row.id,
          row.accountId === null ? null : accountHandle(row),
          row.currentVersion,
        ),
      );
    }
    for (const row of skippedRows) {
      lines.push(dispatchSkippedLine(row.id, row.currentVersion, row.approvedVersion));
    }
    return { dispatched, skipped: skippedRows.length, lines };
  });
  if (!locked.acquired) {
    deps.logger.info('Despachante: outra passada em andamento; esta não faz nada');
    return { ran: false, dispatched: 0, skipped: 0, lines: [], summary: dispatchSummary(0, 0) };
  }
  await enqueueAll(deps, followUps);
  const summary = dispatchSummary(locked.value.dispatched, locked.value.skipped);
  deps.logger.info({ linhas: locked.value.lines }, summary);
  return { ran: true, ...locked.value, summary };
}

export interface CheckContainersResult {
  ran: boolean;
  /** A lista do `posts:before-restore` não foi aplicada: nada foi retomado. */
  suspended?: true;
  /** Publicação automática desligada (`INSTAGRAM_ENABLED`, ARQUITETURA §34): nada foi retomado. */
  disabled?: true;
  /** Checagens de status reenfileiradas. */
  requeued: number;
  /** Publicações retomadas (estado preso de INSTAGRAM-347). */
  resumed: number;
  lines: string[];
  summary: string;
}

/**
 * Rede de segurança do polling (INSTAGRAM-189): posts publicando com container e sem mídia
 * publicada cuja próxima checagem é nula ou venceu há 1 min ou mais (a folga evita duplicar o
 * job que só espera a vez), pela previsão (nulas primeiro), até 20; para cada um, a previsão
 * vai para agora + 60 s e a checagem é enfileirada. Não olha o lock (INSTAGRAM-237): a trava
 * de passo dos jobs serializa.
 *
 * Além do Laravel (INSTAGRAM-347): o post que ficou "Publicando" com a mídia já publicada
 * (`external_post_id` gravado e o processo morto antes de virar "Publicado") nunca saía desse
 * estado. Com o lock vencido (15 min), a publicação é retomada: `publish-container` não chama
 * o `media_publish` de novo, busca o permalink e conclui.
 */
export async function checkContainers(
  deps: RoutineDeps,
  options: { limit?: number } = {},
): Promise<CheckContainersResult> {
  const limit = Math.max(1, Math.trunc(options.limit ?? PUBLISHING_ENGINE.checkContainersLimit));
  // Modo organizador: um post que ficou "Publicando" de antes do deploy fica como está.
  if (!instagramEnabled()) {
    deps.logger.info(INSTAGRAM_DISABLED_LOG);
    return {
      ran: true,
      disabled: true,
      requeued: 0,
      resumed: 0,
      lines: [],
      summary: INSTAGRAM_DISABLED_LOG,
    };
  }
  const suspended = await restoreSuspension(deps.logger);
  if (suspended !== null) {
    return { ran: true, suspended: true, requeued: 0, resumed: 0, lines: [], summary: suspended };
  }
  const followUps: EnqueueItem[] = [];
  const graceCutoff = new Date(deps.now.getTime() - PUBLISHING_ENGINE.safetyNetGraceSeconds * 1000);
  const locked = await withTryAdvisoryLock('publishing-routine:check-containers', async () => {
    const db = getDb();
    const due = await db
      .select({
        id: posts.id,
        currentVersion: posts.currentVersion,
        containerId: posts.externalContainerId,
      })
      .from(posts)
      .where(
        and(
          tenantScope(systemContext(), posts.clientId),
          postScopes.notDeleted(),
          postScopes.awaitingContainer(),
          or(isNull(posts.containerNextCheckAt), lte(posts.containerNextCheckAt, graceCutoff)),
        ),
      )
      .orderBy(sql`${posts.containerNextCheckAt} asc nulls first`, asc(posts.id))
      .limit(limit);
    const lines: string[] = [];
    const nextCheck = new Date(deps.now.getTime() + PUBLISHING_ENGINE.recheckSeconds * 1000);
    for (const row of due) {
      await db
        .update(posts)
        .set({ containerNextCheckAt: nextCheck })
        .where(and(eq(posts.id, row.id), eq(posts.status, PostStatus.Publishing)));
      followUps.push({
        name: JobName.CheckContainerStatus,
        payload: { postId: row.id, version: row.currentVersion },
      });
      lines.push(containerCheckLine(row.id, row.containerId ?? ''));
    }
    const stuck = await db
      .select({ id: posts.id, currentVersion: posts.currentVersion })
      .from(posts)
      .where(
        and(
          tenantScope(systemContext(), posts.clientId),
          postScopes.notDeleted(),
          eq(posts.status, PostStatus.Publishing),
          isNotNull(posts.externalContainerId),
          isNotNull(posts.externalPostId),
          postScopes.unlocked(deps.now),
        ),
      )
      .orderBy(asc(posts.id))
      .limit(limit);
    for (const row of stuck) {
      followUps.push({
        name: JobName.PublishContainer,
        payload: { postId: row.id, version: row.currentVersion },
      });
      lines.push(`#${row.id}: publicação retomada (a mídia já estava publicada).`);
    }
    return { requeued: due.length, resumed: stuck.length, lines };
  });
  if (!locked.acquired) {
    deps.logger.info('Rede de segurança dos containers: outra passada em andamento');
    return { ran: false, requeued: 0, resumed: 0, lines: [], summary: containerCheckSummary(0) };
  }
  await enqueueAll(deps, followUps);
  const summary = containerCheckSummary(locked.value.requeued);
  deps.logger.info({ linhas: locked.value.lines, retomadas: locked.value.resumed }, summary);
  return { ran: true, ...locked.value, summary };
}

/** Retenção do log de publicação: 90 dias (`PublishLog::prunable`, CLIENTES-074, INSTAGRAM-123). */
export { PUBLISH_LOG_RETENTION_DAYS } from '@/shared/rules/system-health';

/**
 * Poda do `publish_logs` (agendamento `limpar-logs`, 02:50 UTC; CLIENTES-170): apaga as linhas
 * com `created_at` anterior a agora − 90 dias, em lotes (`prunePublishLogsBatched`, §29).
 * Devolve quantas saíram. O job `cleanup-logs` chama `runLogRetention`, que faz esta poda, a da
 * auditoria (365 dias) e a dos pedidos de PDF falhos.
 */
export async function prunePublishLogs(deps: { now: Date; logger: Logger }): Promise<number> {
  const { deleted } = await prunePublishLogsBatched(deps.now);
  deps.logger.info({ removidos: deleted }, 'Limpeza: log de publicação com mais de 90 dias');
  return deleted;
}
