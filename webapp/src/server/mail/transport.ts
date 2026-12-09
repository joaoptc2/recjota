import 'server-only';
import nodemailer, { type Transporter } from 'nodemailer';
import { getEnv } from '@/server/lib/env';
import { createLogger } from '@/server/lib/logger';

/**
 * Transporte de e-mail, escolhido por `MAIL_DRIVER`:
 * - `smtp`: envio real pelo SMTP do `.env` (nodemailer);
 * - `log`: não envia; registra destinatários e assunto (nunca o corpo, que
 *   pode ter link com token);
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

let smtp: { transporter: Transporter; key: string } | undefined;

function smtpTransporter(): Transporter {
  const env = getEnv();
  const key = [env.SMTP_HOST, env.SMTP_PORT, env.SMTP_SECURE, env.SMTP_USER].join('|');
  if (smtp?.key !== key) {
    smtp?.transporter.close();
    smtp = {
      key,
      transporter: nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
      }),
    };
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
              to: message.to,
              subject: message.subject,
              attachments: message.attachments?.map((item) => item.filename) ?? [],
            },
            'E-mail não enviado (MAIL_DRIVER=log): só registrado',
          );
        },
      };
    default:
      return {
        driver: 'smtp',
        async send(message) {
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
          });
        },
      };
  }
}

/** Fecha a conexão SMTP (encerramento do worker). */
export function closeMailTransport(): void {
  smtp?.transporter.close();
  smtp = undefined;
}
