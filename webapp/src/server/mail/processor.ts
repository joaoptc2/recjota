import 'server-only';
import { UnrecoverableError } from 'bullmq';
import type { JobData, JobName } from '@/server/jobs/queues';
import { createLogger } from '@/server/lib/logger';
import { getStorage } from '@/server/storage';
import type { JobProcessor } from '@/worker/processors';
import { getAgencyBranding } from './branding';
import { type RenderedMail, renderMail } from './render';
import type { MailJob } from './send';
import { isMailTemplateName } from './templates/definitions';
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

export const processSendMail: JobProcessor<typeof JobName.SendMail> = async (data, { logger }) => {
  await deliverMail(data);
  logger.info(
    { template: data.template, recipients: data.to.length },
    'E-mail entregue ao transporte',
  );
  return { sent: data.to.length };
};
