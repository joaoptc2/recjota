import 'server-only';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clients, posts, pushSubscriptions, users } from '@/server/db/schema';
import { scrubJobData, ulidsIn } from '@/server/jobs/purge';
import { isDiscardedJob, type JobData, type JobName } from '@/server/jobs/queues';
import type { Logger } from '@/server/lib/logger';
import { pushEndpointHost } from '@/shared/rules/push';
import type { JobProcessor } from '@/worker/processors';
import { getPushConfig } from './config';
import { subscriptionsOf } from './subscriptions';
import { deliverWebPush } from './transport';

/**
 * Processador do job `send-push` (fila `push`, uma tentativa): manda o aviso
 * a cada aparelho inscrito do usuário. O serviço respondeu 404/410 → a
 * inscrição morreu (o navegador a cancelou, o app foi desinstalado) e é
 * apagada. Outra recusa ou falha de rede vai para o log com o host do serviço
 * (o endereço inteiro funciona como credencial da inscrição) e não impede os
 * outros aparelhos. Usuário desativado ou excluído não recebe: as inscrições
 * dele saem. Inscrição de sessão vencida ou com chaves que não servem para
 * cifrar também sai, sem envio.
 * Rodar de novo só repete o aviso, que o aparelho junta pela `tag`.
 *
 * Antes de tudo, o job confere o que o aviso cita (revisão E4, LGPD-PUSH-FALHO-REENVIADO; §30):
 * o post (ULID no caminho e na `tag`) e o cliente (marcador `clientUlid`). Se algum não existe
 * mais — cliente excluído de vez, que leva os posts —, ou se o post ou o cliente foi excluído
 * (soft delete: post na lixeira, cliente arquivado), o aviso é descartado sem erro e sem envio,
 * com uma linha de log só com ids: o job que escapou da limpeza da exclusão (em andamento, numa
 * corrida, ou com o Redis fora na hora) não entrega o nome e a legenda do cliente apagado. E o
 * descarte limpa o próprio job (revisão E5, LGPD-RESTO-NA-FILA): o título e o texto saem dos dados
 * no Redis (`scrubJobData`), ficando só o usuário, o caminho, a tag e o marcador — o registro
 * concluído (24 h) ou falho (14 dias) não guarda o nome nem a legenda, e rodá-lo de novo
 * ("Tentar de novo") só o descarta outra vez.
 */

export interface PushJobResult {
  sent: number;
  removed: number;
  failed: number;
  skipped?: 'disabled' | 'inactive' | 'gone';
}

/**
 * Os ULIDs que o aviso cita (o marcador do cliente e os do caminho e da `tag`) e que não são mais
 * de um post vivo de cliente vivo nem de um cliente vivo ("vivo": existe e não foi excluído nem
 * arquivado). Lista vazia: tudo o que o aviso cita continua aí (ou ele não cita nada).
 */
export async function goneCitedRecords(
  data: Pick<JobData<typeof JobName.SendPush>, 'url' | 'tag' | 'clientUlid'>,
  db: DbOrTx = getDb(),
): Promise<string[]> {
  const cited = [
    ...new Set([
      ...(data.clientUlid === undefined ? [] : [data.clientUlid]),
      ...ulidsIn(data.url),
      ...ulidsIn(data.tag),
    ]),
  ];
  if (cited.length === 0) {
    return [];
  }
  // Contexto de sistema explícito: o worker confere qualquer cliente.
  const ctx = systemContext();
  const livePosts = await db
    .select({ ulid: posts.ulid })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .where(
      and(
        tenantScope(ctx, posts.clientId),
        inArray(posts.ulid, cited),
        isNull(posts.deletedAt),
        isNull(clients.deletedAt),
      ),
    );
  const liveClients = await db
    .select({ ulid: clients.ulid })
    .from(clients)
    .where(
      and(tenantScope(ctx, clients.id), inArray(clients.ulid, cited), isNull(clients.deletedAt)),
    );
  const alive = new Set([...livePosts, ...liveClients].map((row) => row.ulid));
  return cited.filter((ulid) => !alive.has(ulid));
}

export async function sendPushToUser(
  data: { userId: number; title: string; body: string; url: string; tag: string },
  logger: Logger,
): Promise<PushJobResult> {
  const config = getPushConfig();
  if (!config.enabled) {
    logger.warn({ reason: config.reason }, 'Push não enviado: Web Push desligado.');
    return { sent: 0, removed: 0, failed: 0, skipped: 'disabled' };
  }
  const db = getDb();
  const [user] = await db
    .select({ isActive: users.isActive, deletedAt: users.deletedAt })
    .from(users)
    .where(eq(users.id, data.userId))
    .limit(1);
  // Excluído (soft delete) com `is_active` ainda verdadeiro — dado importado — também não recebe
  // (no Laravel o User usa SoftDeletes e some de toda consulta).
  if (user === undefined || !user.isActive || user.deletedAt !== null) {
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, data.userId));
    return { sent: 0, removed: 0, failed: 0, skipped: 'inactive' };
  }
  const message = { title: data.title, body: data.body, url: data.url, tag: data.tag };
  const result: PushJobResult = { sent: 0, removed: 0, failed: 0 };
  const used: number[] = [];
  const gone: number[] = [];
  for (const subscription of await subscriptionsOf(data.userId, db)) {
    if (!subscription.alive) {
      // A sessão em que o aparelho foi ativado venceu: ele não está mais conectado à conta.
      result.removed += 1;
      gone.push(subscription.id);
      continue;
    }
    let delivery: Awaited<ReturnType<typeof deliverWebPush>>;
    try {
      delivery = await deliverWebPush(subscription, message, config);
    } catch (error) {
      // Nada imprevisto num aparelho impede os outros nem as limpezas já apuradas.
      delivery = {
        outcome: 'failed',
        status: null,
        detail: error instanceof Error ? error.name : 'erro',
      };
    }
    if (delivery.outcome === 'sent') {
      result.sent += 1;
      used.push(subscription.id);
    } else if (delivery.outcome === 'gone') {
      result.removed += 1;
      gone.push(subscription.id);
      if (delivery.reason === 'keys') {
        logger.warn(
          { host: pushEndpointHost(subscription.endpoint) },
          'Inscrição de push com chaves inválidas apagada',
        );
      }
    } else {
      result.failed += 1;
      logger.warn(
        {
          host: pushEndpointHost(subscription.endpoint),
          status: delivery.status,
          detail: delivery.detail,
        },
        'Push recusado pelo serviço do navegador',
      );
    }
  }
  if (gone.length > 0) {
    await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, gone));
  }
  if (used.length > 0) {
    await db
      .update(pushSubscriptions)
      .set({ lastUsedAt: sql`now()` })
      .where(inArray(pushSubscriptions.id, used));
  }
  return result;
}

export const processSendPush: JobProcessor<typeof JobName.SendPush> = async (
  data,
  { job, logger },
) => {
  const discarded = { sent: 0, removed: 0, failed: 0, skipped: 'gone' } satisfies PushJobResult;
  if (isDiscardedJob(data)) {
    // Já descartado e limpo antes (o "Tentar de novo" de um job que falhou depois do descarte).
    logger.info(
      { user_id: data.userId, client_ulid: data.clientUlid ?? null },
      'Push descartado: o post ou o cliente citado não existe mais',
    );
    return discarded;
  }
  const gone = await goneCitedRecords(data);
  if (gone.length > 0) {
    // Só ids (nada do título nem da legenda).
    logger.info(
      { user_id: data.userId, client_ulid: data.clientUlid ?? null, citados: gone },
      'Push descartado: o post ou o cliente citado não existe mais',
    );
    await scrubJobData(
      job,
      {
        discarded: true,
        userId: data.userId,
        url: data.url,
        tag: data.tag,
        ...(data.clientUlid === undefined ? {} : { clientUlid: data.clientUlid }),
      },
      logger,
    );
    return discarded;
  }
  // O marcador fica no job: o aparelho só recebe título, texto, caminho e tag.
  const result = await sendPushToUser(data, logger);
  logger.info({ tag: data.tag, ...result }, 'Push processado');
  return result;
};
