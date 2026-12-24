import 'server-only';
import { removeQueuedJobs, ulidsIn } from '@/server/jobs/purge';
import { QueueName } from '@/server/jobs/queues';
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
 * destinatário removido. O `request-password-reset` (mesma fila, só o e-mail digitado) de uma
 * pessoa removida também sai (revisão E4): falho, ele guardava o e-mail dela por 14 dias.
 */

export interface ClientMailMarkers {
  /** ULIDs do cliente, dos posts, dos relatórios e das galerias dele (estão nas URLs dos e-mails). */
  ulids: ReadonlySet<string>;
  /** Começo dos caminhos de arquivo do cliente (`clients/{id}/`: o anexo do PDF mensal). */
  storagePrefix: string;
  /** E-mails das pessoas removidas, em minúsculas. */
  emails: ReadonlySet<string>;
}

/**
 * O job da fila `mail` cita o cliente (o marcador `clientUlid`, URL com ULID dele, anexo dele,
 * destinatário removido ou, no `request-password-reset`, o e-mail de uma pessoa removida)?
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
  if (ulidsIn(text).some((ulid) => markers.ulids.has(ulid))) {
    return true;
  }
  const removed = (address: unknown) =>
    typeof address === 'string' && markers.emails.has(address.toLowerCase());
  const { to, email } = (data ?? {}) as { to?: unknown; email?: unknown };
  return (Array.isArray(to) && to.some(removed)) || removed(email);
}

/**
 * Tira da fila `mail` os jobs (esperando — inclusive com a fila pausada —, atrasados, priorizados,
 * falhos ou concluídos, revisão E5) que citam o cliente. Job em andamento não sai (está travado
 * pelo worker): o `processSendMail` o descarta ao ver que o cliente do marcador não existe mais.
 * Devolve quantos saíram; Redis fora lança.
 */
export async function purgeClientMailJobs(
  markers: ClientMailMarkers,
  logger: Logger,
): Promise<number> {
  return removeQueuedJobs(
    QueueName.Mail,
    (job) => mailJobMentionsClient(job.data, markers),
    logger,
    'Exclusão LGPD: e-mail não saiu da fila',
  );
}
