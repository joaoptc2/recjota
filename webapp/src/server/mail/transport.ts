import 'server-only';
import nodemailer, { type Transporter } from 'nodemailer';
import { type Env, getEnv } from '@/server/lib/env';
import { createLogger, maskEmails } from '@/server/lib/logger';

/**
 * Transporte de e-mail, escolhido por `MAIL_DRIVER`:
 * - `smtp`: envio real pelo SMTP do `.env` (nodemailer);
 * - `log`: não envia; registra o template, os destinatários mascarados
 *   (`a***@dominio`) e quantos anexos (nunca o assunto, que pode levar valor e
 *   nome do cliente, nem o corpo, que pode ter link com token; revisão F4-15,
 *   F415-07);
 * - `memory`: guarda as mensagens na memória do processo para os testes
 *   inspecionarem (`sentMail()`, `clearSentMail()`).
 */

/** Anexo pronto para o envio: caminho absoluto já conferido dentro de `STORAGE_PATH`. */
export interface MailAttachment {
  filename: string;
  path: string;
  contentType: string;
}

export interface MailMessage {
  to: string[];
  subject: string;
  html: string;
  text: string;
  /** Nome do template (para log e para os testes). */
  template: string;
  attachments?: MailAttachment[];
}

export interface SentMail extends MailMessage {
  from: string;
  sentAt: Date;
}

export interface MailTransport {
  readonly driver: 'smtp' | 'log' | 'memory';
  send(message: MailMessage): Promise<void>;
}

const log = createLogger({ component: 'mail' });

// Caixa de saída do driver memory (por processo).
const MEMORY_KEY = Symbol.for('recjota.mail.memory');
type GlobalWithOutbox = typeof globalThis & { [MEMORY_KEY]?: SentMail[] };

function outbox(): SentMail[] {
  const holder = globalThis as GlobalWithOutbox;
  holder[MEMORY_KEY] ??= [];
  return holder[MEMORY_KEY];
}

/** Mensagens "enviadas" pelo driver memory, da mais antiga para a mais nova. */
export function sentMail(): readonly SentMail[] {
  return [...outbox()];
}

export function clearSentMail(): void {
  outbox().length = 0;
}

/**
 * Prazos do SMTP (B-15, VS-01). Sem eles valiam os do nodemailer: 2 min para conectar e
 * **10 min** de silêncio do servidor, e um SMTP lento, mudo ou com a porta descartada por
 * firewall prendia cada job `send-mail` por minutos. A fila `mail` tem 5 vagas (até a Fase E levava
 * também os `send-push`, que hoje têm a fila `push`, §8.1): cinco envios presos paravam os e-mails,
 * e no encerramento o job era abandonado aos 48 s (`jobsTimeoutMs`) e voltava como travado
 * (e-mail repetido).
 *
 * - `connectionTimeout` (10 s): conectar, com o DNS e a saudação inclusos (o nodemailer 10
 *   limita os dois pelo que resta dele).
 * - `socketTimeout` (30 s): limita **cada silêncio** do servidor no meio da conversa, não a
 *   conversa inteira. Um servidor que responde cada comando pouco antes dos 30 s (EHLO, MAIL,
 *   RCPT, DATA, o fim da mensagem…) passaria de 3 min só com ele.
 * - `sendDeadline` (40 s): o **prazo total** do envio, do início da conexão à resposta do
 *   fim da mensagem. É ele que garante o teto: estourou, a conexão é encerrada (o `signal` do
 *   nodemailer fecha o socket) e o envio falha com `SmtpDeadlineError`, abaixo dos 48 s que o
 *   encerramento do worker espera um job.
 *
 * O `.env` pode encurtar os três (os testes usam isso) ou alongar os dois primeiros até os tetos
 * de `SMTP_TIMEOUT_LIMITS` (env.ts); o prazo total só encurta.
 */
export const SMTP_TIMEOUTS = Object.freeze({
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  dnsTimeout: 10_000,
  socketTimeout: 30_000,
  sendDeadline: 40_000,
});

/** Opções do transporte SMTP para o `.env` dado (com os prazos de `SMTP_TIMEOUTS`). */
export function smtpTransportOptions(env: Env) {
  const connection = env.SMTP_CONNECTION_TIMEOUT_MS ?? SMTP_TIMEOUTS.connectionTimeout;
  return {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    connectionTimeout: connection,
    greetingTimeout: Math.min(SMTP_TIMEOUTS.greetingTimeout, connection),
    dnsTimeout: Math.min(SMTP_TIMEOUTS.dnsTimeout, connection),
    socketTimeout: env.SMTP_SOCKET_TIMEOUT_MS ?? SMTP_TIMEOUTS.socketTimeout,
  };
}

/** Prazo total de um envio pelo SMTP, em ms (`SMTP_SEND_DEADLINE_MS` ou o padrão). */
export function smtpSendDeadlineMs(env: Env): number {
  return env.SMTP_SEND_DEADLINE_MS ?? SMTP_TIMEOUTS.sendDeadline;
}

/**
 * O envio pelo SMTP passou do prazo total e a conexão foi encerrada (VS-01). Erro comum (não
 * `UnrecoverableError`): o job `send-mail` falha pela regra da fila (`attempts: 1`, sem nova
 * tentativa automática), como uma falha de conexão. O servidor pode ter aceitado a mensagem
 * pouco antes do corte (o fim do DATA chegou e a resposta não): aí o e-mail sai mesmo com o
 * job marcado como falho.
 */
export class SmtpDeadlineError extends Error {
  override readonly name = 'SmtpDeadlineError';
  readonly code = 'ETIMEDOUT';

  constructor(
    readonly deadlineMs: number,
    options?: { cause?: unknown },
  ) {
    super(
      `O envio pelo SMTP passou do prazo total de ${deadlineMs} ms e a conexão foi encerrada. ` +
        'Confira se o servidor de e-mail (SMTP_HOST) está respondendo; o envio não é repetido sozinho.',
      options,
    );
  }
}

/**
 * O servidor SMTP recusou ou não concluiu o envio (revisão F4-15, F415-02). O erro do nodemailer
 * traz o endereço do destinatário em `message`, `response`, `stack`, `rejected` e
 * `rejectedErrors`, e o worker grava o erro no log ("Job falhou") e o BullMQ grava a mensagem e o
 * stack no Redis (a lista de jobs falhados em Configurações › Saúde mostra a primeira linha). Este
 * erro fica só com o código, a resposta numérica, o comando e a mensagem com os e-mails mascarados
 * (`a***@dominio`); a causa original não vai junto (levaria os endereços de volta).
 */
export class SmtpDeliveryError extends Error {
  override readonly name = 'SmtpDeliveryError';

  constructor(
    message: string,
    readonly code: string | undefined,
    readonly responseCode: number | undefined,
    readonly command: string | undefined,
    readonly permanent: boolean,
  ) {
    super(message);
  }
}

/** O que fazer, pelo código do nodemailer (a mensagem da Saúde diz o que houve e o que fazer). */
function smtpNextStep(code: string | undefined): string {
  switch (code) {
    case 'EENVELOPE':
      return 'Confira o e-mail do destinatário; o envio não é repetido sozinho.';
    case 'EAUTH':
      return 'Confira SMTP_USER e SMTP_PASS no .env; o envio não é repetido sozinho.';
    default:
      return 'Confira se o servidor de e-mail (SMTP_HOST) está respondendo; o envio não é repetido sozinho.';
  }
}

/** O erro do envio pelo SMTP sem nenhum endereço (F415-02); outros valores passam como vieram. */
export function sanitizeSmtpError(error: unknown): unknown {
  if (!(error instanceof Error) || error instanceof SmtpDeliveryError) {
    return error;
  }
  const fields = error as Error & {
    code?: unknown;
    responseCode?: unknown;
    command?: unknown;
    permanent?: unknown;
  };
  const code = typeof fields.code === 'string' ? fields.code : undefined;
  const responseCode = typeof fields.responseCode === 'number' ? fields.responseCode : undefined;
  const command = typeof fields.command === 'string' ? maskEmails(fields.command) : undefined;
  const details = [
    code,
    responseCode === undefined ? null : `resposta ${responseCode}`,
    command === undefined ? null : `no ${command}`,
  ]
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join(', ');
  const original = maskEmails(error.message.split('\n')[0] ?? '').slice(0, 300);
  const message =
    `O envio pelo SMTP falhou${details === '' ? '' : ` (${details})`}: ${original} ` +
    smtpNextStep(code);
  return new SmtpDeliveryError(
    message,
    code,
    responseCode,
    command,
    fields.permanent === true || (responseCode !== undefined && responseCode >= 500),
  );
}

let smtp: { transporter: Transporter; key: string } | undefined;

function smtpTransporter(): Transporter {
  const env = getEnv();
  const options = smtpTransportOptions(env);
  const key = [
    options.host,
    options.port,
    options.secure,
    env.SMTP_USER,
    options.connectionTimeout,
    options.socketTimeout,
  ].join('|');
  if (smtp?.key !== key) {
    smtp?.transporter.close();
    smtp = { key, transporter: nodemailer.createTransport(options) };
  }
  return smtp.transporter;
}

/** Transporte do `MAIL_DRIVER` atual. */
export function getMailTransport(): MailTransport {
  const env = getEnv();
  const from = env.MAIL_FROM;
  switch (env.MAIL_DRIVER) {
    case 'memory':
      return {
        driver: 'memory',
        async send(message) {
          outbox().push({ ...message, to: [...message.to], from, sentAt: new Date() });
        },
      };
    case 'log':
      return {
        driver: 'log',
        async send(message) {
          log.info(
            {
              template: message.template,
              to: message.to.map((address) => maskEmails(address)),
              attachments: message.attachments?.length ?? 0,
            },
            'E-mail não enviado (MAIL_DRIVER=log): só registrado',
          );
        },
      };
    default:
      return {
        driver: 'smtp',
        async send(message) {
          const deadlineMs = smtpSendDeadlineMs(env);
          // Prazo total (VS-01): ao estourar, o nodemailer encerra a conexão deste envio.
          const deadline = AbortSignal.timeout(deadlineMs);
          try {
            await smtpTransporter().sendMail({
              from,
              to: message.to,
              subject: message.subject,
              html: message.html,
              text: message.text,
              attachments: message.attachments?.map((item) => ({
                filename: item.filename,
                path: item.path,
                contentType: item.contentType,
              })),
              signal: deadline,
            });
          } catch (error) {
            if (deadline.aborted && (error as { code?: unknown }).code === 'EABORT') {
              throw new SmtpDeadlineError(deadlineMs, { cause: sanitizeSmtpError(error) });
            }
            throw sanitizeSmtpError(error);
          }
        },
      };
  }
}

/** Fecha a conexão SMTP (encerramento do worker). */
export function closeMailTransport(): void {
  smtp?.transporter.close();
  smtp = undefined;
}
