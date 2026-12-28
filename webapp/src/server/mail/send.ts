import 'server-only';
import {
  type DiscardedJobData,
  type EnqueueItem,
  enqueue,
  JobName,
  type JobPayload,
} from '@/server/jobs/queues';
import {
  type MailTemplateData,
  type MailTemplateInput,
  type MailTemplateName,
  mailTemplates,
} from './templates/definitions';

/**
 * Envio de e-mail: **sempre pela fila `mail`** (o worker monta o HTML e
 * envia; ver `processor.ts`). Os dados são validados aqui, na hora de
 * enfileirar, para erro de programação aparecer na requisição e não no worker.
 *
 * E-mail com segredo (link com token) tem o job apagado do Redis assim que
 * termina (AUTH-024); o worker nunca registra o payload no log.
 *
 * Testes podem trocar o despacho por entrega imediata com
 * `setMailDispatcher(deliverMail)` (tests/helpers/mail.ts).
 */

export interface MailJob<N extends MailTemplateName = MailTemplateName> {
  template: N;
  to: string[];
  data: MailTemplateData<N>;
  /**
   * ULID do cliente de que o e-mail fala (o template não o usa): o marcador pelo qual a exclusão
   * LGPD tira o job da fila (`purgeClientMailJobs`, ARQUITETURA §30).
   */
  clientUlid?: string;
}

export type MailDispatcher = (job: MailJob) => Promise<void>;

let dispatcher: MailDispatcher | null = null;

/** Troca o despacho (testes: entrega na hora). `null` volta para a fila. */
export function setMailDispatcher(next: MailDispatcher | null): void {
  dispatcher = next;
}

export interface SendMailOptions {
  /** Atraso em milissegundos. */
  delay?: number;
  /**
   * ULID do cliente de que o e-mail fala: obrigatório nos templates com `aboutClient`
   * (`MailJob.clientUlid`).
   */
  clientUlid?: string | null;
}

/** E-mail sobre um cliente sem o marcador: erro de programação, na requisição (§30). */
export class MissingClientMarkerError extends Error {
  constructor(template: string) {
    super(
      `O e-mail "${template}" fala de um cliente e precisa do clientUlid (marcador da exclusão LGPD, ARQUITETURA §30).`,
    );
    this.name = 'MissingClientMarkerError';
  }
}

/** O payload de um `send-mail` a entregar (não o descartado pelo worker, só com ids). */
export type MailJobPayload = Exclude<JobPayload<typeof JobName.SendMail>, DiscardedJobData>;

/**
 * O job de um e-mail, validado (o zod do catálogo lança aqui, na requisição)
 * e pronto para `enqueueMany`; `null` sem destinatário. O `MailOutbox` junta
 * os de um caso de uso e os enfileira de uma vez (B-14).
 */
export function prepareMail<N extends MailTemplateName>(
  template: N,
  to: string | readonly string[],
  data: MailTemplateInput<N>,
  options: SendMailOptions = {},
): {
  job: MailJob;
  item: EnqueueItem<typeof JobName.SendMail> & { payload: MailJobPayload };
} | null {
  const definition = mailTemplates[template];
  const parsed = definition.schema.parse(data) as MailTemplateData<N>;
  const recipients = typeof to === 'string' ? [to] : [...to];
  if (recipients.length === 0) {
    return null;
  }
  const clientUlid = options.clientUlid ?? undefined;
  const aboutClient = definition.aboutClient as ((value: unknown) => boolean) | undefined;
  if (clientUlid === undefined && aboutClient?.(parsed) === true) {
    throw new MissingClientMarkerError(template);
  }
  const marker = clientUlid === undefined ? {} : { clientUlid };
  return {
    job: { template, to: recipients, data: parsed, ...marker } as MailJob,
    item: {
      name: JobName.SendMail,
      payload: { template, to: recipients, data: parsed as Record<string, unknown>, ...marker },
      options: {
        delay: options.delay,
        ...(definition.sensitive ? { removeOnComplete: true, removeOnFail: true } : {}),
      },
    },
  };
}

/** O despacho trocado pelos testes (entrega na hora), ou `null` (fila). */
export function currentMailDispatcher(): MailDispatcher | null {
  return dispatcher;
}

export async function sendMail<N extends MailTemplateName>(
  template: N,
  to: string | readonly string[],
  data: MailTemplateInput<N>,
  options: SendMailOptions = {},
): Promise<void> {
  const prepared = prepareMail(template, to, data, options);
  if (prepared === null) {
    return;
  }
  if (dispatcher !== null) {
    await dispatcher(prepared.job);
    return;
  }
  await enqueue(prepared.item.name, prepared.item.payload, prepared.item.options);
}
