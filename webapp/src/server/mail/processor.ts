import 'server-only';
import { type Job, UnrecoverableError } from 'bullmq';
import {
  getRedis,
  type JobData,
  type JobName,
  whenRedisReady,
  withTimeout,
} from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { createLogger, type Logger } from '@/server/lib/logger';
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

/** Monta e entrega um e-mail agora (worker e testes). */
export async function deliverMail(job: MailJob | JobData<typeof JobName.SendMail>): Promise<void> {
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

export const processSendMail: JobProcessor<typeof JobName.SendMail> = async (
  data,
  { job, logger },
) => {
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
