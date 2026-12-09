import 'server-only';
import { eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { pushSubscriptions, users } from '@/server/db/schema';
import type { JobName } from '@/server/jobs/queues';
import type { Logger } from '@/server/lib/logger';
import { pushEndpointHost } from '@/shared/rules/push';
import type { JobProcessor } from '@/worker/processors';
import { getPushConfig } from './config';
import { subscriptionsOf } from './subscriptions';
import { deliverWebPush } from './transport';

/**
 * Processador do job `send-push` (fila `mail`, uma tentativa): manda o aviso
 * a cada aparelho inscrito do usuário. O serviço respondeu 404/410 → a
 * inscrição morreu (o navegador a cancelou, o app foi desinstalado) e é
 * apagada. Outra recusa ou falha de rede vai para o log com o host do serviço
 * (o endereço inteiro funciona como credencial da inscrição) e não impede os
 * outros aparelhos. Usuário desativado ou excluído não recebe: as inscrições
 * dele saem. Inscrição de sessão vencida ou com chaves que não servem para
 * cifrar também sai, sem envio.
 * Rodar de novo só repete o aviso, que o aparelho junta pela `tag`.
 */

export interface PushJobResult {
  sent: number;
  removed: number;
  failed: number;
  skipped?: 'disabled' | 'inactive';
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

export const processSendPush: JobProcessor<typeof JobName.SendPush> = async (data, { logger }) => {
  const result = await sendPushToUser(data, logger);
  logger.info({ tag: data.tag, ...result }, 'Push processado');
  return result;
};
