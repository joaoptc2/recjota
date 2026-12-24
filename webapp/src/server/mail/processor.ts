import 'server-only';
import { type Job, UnrecoverableError } from 'bullmq';
import { and, inArray } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { scrubJobData } from '@/server/jobs/purge';
import {
  type DiscardedJobData,
  getRedis,
  isDiscardedJob,
  type JobData,
  type JobName,
  whenRedisReady,
  withTimeout,
} from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { createLogger, type Logger } from '@/server/lib/logger';
import { isChargeMailTemplate, staleChargeMail } from '@/server/modules/finance/charge-mail';
import { recordSensitiveMailFailure } from '@/server/modules/system/failed-jobs';
import { getStorage } from '@/server/storage';
import type { JobProcessor } from '@/worker/processors';
import { getAgencyBranding } from './branding';
import { type RenderedMail, renderMail } from './render';
import type { MailJob } from './send';
import { isMailTemplateName, mailTemplates } from './templates/definitions';
import { getMailTransport, type MailAttachment } from './transport';

const log = createLogger({ component: 'mail' });

/**
 * Anexos que ainda existem em `STORAGE_PATH` (o PDF do relatório pode ter sido
 * apagado entre o enfileiramento e a entrega): o que sumiu fica de fora e o
 * e-mail sai assim mesmo, como o `Storage::exists` do `MonthlyReportReady`.
 */
async function existingAttachments(rendered: RenderedMail): Promise<MailAttachment[]> {
  const storage = getStorage();
  const found: MailAttachment[] = [];
  for (const item of rendered.attachments) {
    try {
      if ((await storage.stat(item.storagePath)) !== null) {
        found.push({
          filename: item.filename,
          path: storage.absolutePath(item.storagePath),
          contentType: item.contentType,
        });
      }
    } catch (error) {
      log.warn(
        { err: error, filename: item.filename },
        'Anexo do e-mail ignorado (caminho recusado).',
      );
    }
  }
  return found;
}

/**
 * Processador da fila `mail` (registrado em src/worker/processors.ts):
 * lê o branding da agência na hora do envio, monta o e-mail e entrega pelo
 * transporte do `MAIL_DRIVER`. Uma tentativa só (padrão das filas).
 */

/** O job `send-mail` com destinatários e dados (não o descartado, só com ids). */
export type DeliverableMailJob = Exclude<JobData<typeof JobName.SendMail>, DiscardedJobData>;

/** Monta e entrega um e-mail agora (worker e testes). */
export async function deliverMail(job: MailJob | DeliverableMailJob): Promise<void> {
  if (!isMailTemplateName(job.template)) {
    throw new UnrecoverableError(
      `Template de e-mail desconhecido: "${job.template}". Declare-o em src/server/mail/templates/definitions.ts.`,
    );
  }
  const branding = await getAgencyBranding();
  const rendered = renderMail(job.template, job.data, branding);
  const attachments = await existingAttachments(rendered);
  await getMailTransport().send({
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    to: [...job.to],
    template: job.template,
    ...(attachments.length > 0 ? { attachments } : {}),
  });
}

/**
 * Marca "entregue ao transporte" de um job `send-mail`
 * (`{REDIS_PREFIX}:mail:delivered:{fila}:{id}:{criado}`, 15 dias, mais que os 14 dias em que o job
 * falho fica na lista; ARQUITETURA §29). O mesmo job rodando de novo — o "Tentar de novo" de
 * Configurações num job que falhou depois de entregar, ou um job que voltou como travado (worker
 * morto entre a entrega e a gravação do resultado) — não manda o e-mail outra vez. O instante de
 * criação do job (`timestamp`, que o `retry` e o travado mantêm) entra na chave: se o contador de
 * ids da fila voltar do zero (fila apagada numa manutenção) sem apagar as marcas, o job novo com
 * um id reaproveitado não é tomado por entregue. Só ids e o instante, nada do payload.
 */
export const MAIL_DELIVERED_TTL_SECONDS = 15 * 86_400;

export function mailDeliveredKey(job: Pick<Job, 'id' | 'queueName' | 'timestamp'>): string | null {
  return job.id === undefined
    ? null
    : `${getEnv().REDIS_PREFIX}:mail:delivered:${job.queueName}:${job.id}:${job.timestamp}`;
}

/**
 * E-mail com link secreto que falhou: o job some do Redis (`removeOnFail: true`), então a falha
 * vai para a contagem própria que o batimento soma ao alerta de jobs falhados (sem payload).
 */
async function noteSensitiveFailure(
  job: Pick<Job, 'id' | 'timestamp'>,
  template: string,
  logger: Logger,
): Promise<void> {
  if (!isMailTemplateName(template) || !mailTemplates[template].sensitive) {
    return;
  }
  try {
    await recordSensitiveMailFailure({
      template,
      jobId: job.id ?? 'sem-id',
      createdAt: job.timestamp,
    });
  } catch (error) {
    logger.warn({ err: error, template }, 'Falha do e-mail com link não registrada para o alerta.');
  }
}

async function wasDelivered(key: string, logger: Logger): Promise<boolean> {
  try {
    const redis = getRedis();
    await whenRedisReady(redis, 500);
    return (await withTimeout(redis.exists(key), 1_000)) === 1;
  } catch (error) {
    // Sem como conferir: entrega (o pior caso é o de antes, um e-mail repetido).
    logger.warn({ err: error }, 'Marca de e-mail entregue indisponível; entregando assim mesmo.');
    return false;
  }
}

async function markDelivered(key: string, logger: Logger): Promise<void> {
  try {
    const redis = getRedis();
    await whenRedisReady(redis, 500);
    await withTimeout(redis.set(key, '1', 'EX', MAIL_DELIVERED_TTL_SECONDS), 1_000);
  } catch (error) {
    logger.warn({ err: error }, 'Não foi possível gravar a marca de e-mail entregue.');
  }
}

/**
 * Os clientes que o e-mail cita: o marcador (`clientUlid`) e, no alerta de tokens vencendo, os
 * ULIDs dos clientes que o texto nomeia (`data.clientUlids`, que não aparecem no e-mail; revisão
 * E6, rodada 2, LGPD-ALERTA-EMAIL-NAO-DESCARTADO).
 */
function citedClientUlids(data: DeliverableMailJob): string[] {
  const listed = (data.data as { clientUlids?: unknown }).clientUlids;
  const fromData = Array.isArray(listed)
    ? listed.filter((value): value is string => typeof value === 'string')
    : [];
  return [...new Set([...(data.clientUlid === undefined ? [] : [data.clientUlid]), ...fromData])];
}

/**
 * O primeiro cliente citado que não existe mais (excluído de vez pela LGPD), ou `null`. O arquivado
 * continua existindo: o e-mail sobre ele sai (o aviso de conta expirada de um cliente arquivado é
 * legítimo e leva a `/painel`). Contexto de sistema explícito: o worker confere qualquer cliente.
 */
async function goneClient(ulids: readonly string[]): Promise<string | null> {
  if (ulids.length === 0) {
    return null;
  }
  const rows = await getDb()
    .select({ ulid: clients.ulid })
    .from(clients)
    .where(and(tenantScope(systemContext(), clients.id), inArray(clients.ulid, [...ulids])));
  const existing = new Set(rows.map((row) => row.ulid));
  return ulids.find((ulid) => !existing.has(ulid)) ?? null;
}

const MAIL_DISCARDED_MESSAGE = 'E-mail descartado: o cliente citado não existe mais';

/**
 * Processador do `send-mail`. Antes de tudo (revisão E5, LGPD-RESTO-NA-FILA; ARQUITETURA §30), o
 * e-mail que cita um cliente que não existe mais (excluído de vez) é descartado sem enviar e sem
 * erro, com uma linha de log só com ids, e os dados do próprio job são reduzidos ao template e ao
 * marcador do cliente excluído (`scrubJobData`): o job em andamento na hora da exclusão, o que
 * escapou da limpeza (Redis fora) e o falho que alguém devolve à fila pelo "Tentar de novo" não
 * mandam nada e não guardam destinatário, nome nem legenda. "Cita" é o marcador `clientUlid` e,
 * no alerta de tokens vencendo dos owners, os ULIDs dos clientes que o texto nomeia
 * (`data.clientUlids`; revisão E6, rodada 2, LGPD-ALERTA-EMAIL-NAO-DESCARTADO): o alerta sai de
 * novo no batimento seguinte, só com as contas que ficaram (a exclusão solta a trava de 12 h dele).
 * O e-mail que já estava sendo entregue no instante da exclusão sai (a conferência veio antes dela).
 */
export const processSendMail: JobProcessor<typeof JobName.SendMail> = async (
  data,
  { job, logger },
) => {
  if (isDiscardedJob(data)) {
    logger.info(
      { template: data.template, client_ulid: data.clientUlid ?? null },
      MAIL_DISCARDED_MESSAGE,
    );
    return { sent: 0, skipped: 'gone' };
  }
  const gone = await goneClient(citedClientUlids(data));
  if (gone !== null) {
    // Só ids (nada de destinatário, nome do cliente ou legenda).
    logger.info({ template: data.template, client_ulid: gone }, MAIL_DISCARDED_MESSAGE);
    await scrubJobData(job, { discarded: true, template: data.template, clientUlid: gone }, logger);
    return { sent: 0, skipped: 'gone' };
  }
  // Cobrança (ESPEC-FASES-2-4, H.8; passo F4-6): o e-mail com link de cobrança relê o título e o
  // link na hora do envio e não sai se o título foi pago ou cancelado, o link foi revogado ou
  // venceu, ou (só no lembrete) os lembretes foram pausados. Log só com ids.
  if (isChargeMailTemplate(data.template)) {
    const stale = await staleChargeMail(data.template, data.data as Record<string, unknown>);
    if (stale !== null) {
      logger.info(
        { template: data.template, client_ulid: data.clientUlid ?? null, reason: stale },
        'E-mail de cobrança descartado: o título ou o link mudou depois do enfileiramento',
      );
      return { sent: 0, skipped: stale };
    }
  }
  const key = mailDeliveredKey(job);
  if (key !== null && (await wasDelivered(key, logger))) {
    logger.warn(
      { template: data.template, recipients: data.to.length },
      'E-mail já entregue por este job antes; não reenviado',
    );
    return { sent: 0, alreadyDelivered: true };
  }
  try {
    await deliverMail(data);
  } catch (error) {
    await noteSensitiveFailure(job, data.template, logger);
    throw error;
  }
  if (key !== null) {
    await markDelivered(key, logger);
  }
  logger.info(
    { template: data.template, recipients: data.to.length },
    'E-mail entregue ao transporte',
  );
  return { sent: data.to.length };
};
