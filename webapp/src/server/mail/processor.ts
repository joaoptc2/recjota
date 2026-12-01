import 'server-only';
import { UnrecoverableError } from 'bullmq';
import type { JobData, JobName } from '@/server/jobs/queues';
import type { JobProcessor } from '@/worker/processors';
import { getAgencyBranding } from './branding';
import { renderMail } from './render';
import type { MailJob } from './send';
import { isMailTemplateName } from './templates/definitions';
import { getMailTransport } from './transport';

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
  await getMailTransport().send({ ...rendered, to: [...job.to], template: job.template });
}

export const processSendMail: JobProcessor<typeof JobName.SendMail> = async (data, { logger }) => {
  await deliverMail(data);
  logger.info(
    { template: data.template, recipients: data.to.length },
    'E-mail entregue ao transporte',
  );
  return { sent: data.to.length };
};
