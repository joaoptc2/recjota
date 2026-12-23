import 'server-only';
import { removeQueuedJobs, ulidsIn } from '@/server/jobs/purge';
import { QueueName } from '@/server/jobs/queues';
import type { Logger } from '@/server/lib/logger';

/**
 * Avisos no aparelho de um cliente excluído de vez (LGPD, ARQUITETURA §30; revisão E4,
 * LGPD-PUSH-FALHO-REENVIADO). O `send-push` guarda o título ("Post não publicado — {cliente}",
 * "Aprovação pendente — {cliente}", "… um post — {cliente}") e o começo da legenda, não só ids.
 * Falho, fica 14 dias no Redis, e o "Tentar de novo" da Saúde do sistema o devolvia à fila depois
 * da exclusão: o worker entregava a quem continua inscrito (a equipe da agência, o aprovador que
 * também aprova outro cliente) o nome e a legenda do cliente apagado — e o aviso que ainda
 * esperava na fila (worker parado) saía do mesmo jeito.
 *
 * Os três avisos que existem (`src/shared/rules/push.ts`: aprovação pendente, decisão e falha de
 * publicação) levam o ULID do post no caminho e na `tag`, e todo job leva o marcador `clientUlid`
 * (`MailOutbox.push` o exige). A exclusão acha o job pelo marcador, por um ULID do cliente, de um
 * post ou de um relatório dele no caminho ou na `tag`, ou pela pessoa removida (`userId`).
 */

export interface ClientPushMarkers {
  /** ULIDs do cliente, dos posts, dos relatórios e das galerias dele. */
  ulids: ReadonlySet<string>;
  /** Ids das pessoas removidas junto com o cliente. */
  userIds: ReadonlySet<number>;
}

/** O job de push cita o cliente (marcador, ULID no caminho ou na `tag`, pessoa removida)? */
export function pushJobMentionsClient(data: unknown, markers: ClientPushMarkers): boolean {
  const { clientUlid, url, tag, userId } = (data ?? {}) as {
    clientUlid?: unknown;
    url?: unknown;
    tag?: unknown;
    userId?: unknown;
  };
  if (typeof clientUlid === 'string' && markers.ulids.has(clientUlid)) {
    return true;
  }
  const cited = [url, tag].filter((value): value is string => typeof value === 'string');
  if (cited.some((value) => ulidsIn(value).some((ulid) => markers.ulids.has(ulid)))) {
    return true;
  }
  return typeof userId === 'number' && markers.userIds.has(userId);
}

/**
 * Tira da fila `push` os avisos (esperando, atrasados, priorizados, falhos ou concluídos — o
 * histórico de 24 h guarda o título e a legenda; revisão E5) que citam o cliente. Devolve quantos
 * saíram; Redis fora lança.
 */
export async function purgeClientPushJobs(
  markers: ClientPushMarkers,
  logger: Logger,
): Promise<number> {
  return removeQueuedJobs(
    QueueName.Push,
    (job) => pushJobMentionsClient(job.data, markers),
    logger,
    'Exclusão LGPD: aviso no aparelho não saiu da fila',
  );
}
