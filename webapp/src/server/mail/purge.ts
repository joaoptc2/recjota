import 'server-only';
import type { Job } from 'bullmq';
import {
  getQueue,
  getRedis,
  QueueName,
  REDIS_COMMAND_TIMEOUT_MS,
  whenRedisReady,
  withTimeout,
} from '@/server/jobs/queues';
import type { Logger } from '@/server/lib/logger';

/**
 * E-mails de um cliente excluído de vez (LGPD, ARQUITETURA §30; revisão E3,
 * LGPD-EMAIL-FALHO-REENVIADO). O payload do `send-mail` guarda os destinatários e os dados do
 * e-mail (nome do cliente, legenda, URLs). Os de template sem link secreto ficam no Redis por 14
 * dias quando falham (`removeOnFail` do `DEFAULT_JOB_OPTIONS`), e o "Tentar de novo" da Saúde do
 * sistema os reenviava depois da exclusão — à pessoa apagada, com o nome do cliente apagado; e os
 * ainda na fila (worker parado ou atrasado, envio com atraso) saíam do mesmo jeito. A exclusão
 * chama `purgeClientMailJobs` depois do commit: sai da fila todo job de e-mail ainda não entregue
 * ou falho que cita o cliente. Todo e-mail que fala de um cliente leva no job o ULID dele
 * (`clientUlid`, fora dos dados do template; `prepareMail` recusa o que não leva), porque o pedido
 * e o prazo de aprovação e o convite não trazem ULID nenhum nos dados (só o link com o token);
 * os jobs de antes do marcador ainda são achados pelo ULID nas URLs, pelo anexo ou pelo
 * destinatário removido.
 */

export interface ClientMailMarkers {
  /** ULIDs do cliente, dos posts e dos relatórios dele (estão nas URLs dos e-mails). */
  ulids: ReadonlySet<string>;
  /** Começo dos caminhos de arquivo do cliente (`clients/{id}/`: o anexo do PDF mensal). */
  storagePrefix: string;
  /** E-mails das pessoas removidas, em minúsculas. */
  emails: ReadonlySet<string>;
}

/** ULID (Crockford base32 em maiúsculas), como sai nas URLs. */
const ULID_LIKE = /[0-9A-HJKMNP-TV-Z]{26}/g;

/** Estados em que o job ainda pode ser entregue (ou reenviado pelo "Tentar de novo"). */
const PURGEABLE_STATES = ['waiting', 'delayed', 'prioritized', 'failed'] as const;

/**
 * O job de e-mail cita o cliente (o marcador `clientUlid`, URL com ULID dele, anexo dele ou
 * destinatário removido)?
 */
export function mailJobMentionsClient(data: unknown, markers: ClientMailMarkers): boolean {
  const marker = (data as { clientUlid?: unknown } | null)?.clientUlid;
  if (typeof marker === 'string' && markers.ulids.has(marker)) {
    return true;
  }
  const text = JSON.stringify(data ?? null);
  if (text.includes(`"${markers.storagePrefix}`)) {
    return true;
  }
  for (const match of text.matchAll(ULID_LIKE)) {
    if (markers.ulids.has(match[0])) {
      return true;
    }
  }
  const to = (data as { to?: unknown } | null)?.to;
  return (
    Array.isArray(to) &&
    to.some((address) => typeof address === 'string' && markers.emails.has(address.toLowerCase()))
  );
}

/**
 * Tira da fila `mail` os jobs (esperando — inclusive com a fila pausada —, atrasados ou falhos) que citam o cliente.
 * Job em andamento não sai (está travado pelo worker). Devolve quantos saíram; Redis fora lança.
 */
export async function purgeClientMailJobs(
  markers: ClientMailMarkers,
  logger: Logger,
): Promise<number> {
  await whenRedisReady(getRedis(), REDIS_COMMAND_TIMEOUT_MS);
  const queue = getQueue(QueueName.Mail);
  const jobs: Array<Job | undefined> = await withTimeout(
    queue.getJobs([...PURGEABLE_STATES], 0, -1),
    REDIS_COMMAND_TIMEOUT_MS * 5,
  );
  let removed = 0;
  for (const job of jobs) {
    if (job === undefined || !mailJobMentionsClient(job.data, markers)) {
      continue;
    }
    try {
      await withTimeout(job.remove(), REDIS_COMMAND_TIMEOUT_MS);
      removed += 1;
    } catch (error) {
      // Em andamento (travado pelo worker) ou já removido: só o id no log.
      logger.warn({ err: error, job_id: job.id }, 'Exclusão LGPD: e-mail não saiu da fila');
    }
  }
  return removed;
}
