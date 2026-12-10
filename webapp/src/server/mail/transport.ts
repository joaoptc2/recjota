import 'server-only';
import nodemailer, { type Transporter } from 'nodemailer';
import { type Env, getEnv } from '@/server/lib/env';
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

/**
 * Prazos do SMTP (B-15). Sem eles valiam os do nodemailer: 2 min para conectar e **10 min**
 * de silêncio do servidor, e um SMTP lento, mudo ou com a porta descartada por firewall
 * prendia cada job `send-mail` por minutos. A fila `mail` tem 5 vagas e leva também os
 * `send-push`: cinco envios presos paravam e-mails e avisos no aparelho, e no encerramento o
 * job era abandonado aos 48 s (`jobsTimeoutMs`) e voltava como travado (e-mail repetido).
 * Agora o pior caso é conectar (10 s, DNS e saudação inclusos: o nodemailer 10 limita os
 * dois pelo que resta do `connectionTimeout`) mais 30 s de silêncio no meio da conversa, 40 s
 * no total, abaixo dos 48 s. O `.env` pode encurtar (os testes usam isso) ou alongar até os
 * tetos de `SMTP_TIMEOUT_LIMITS` (env.ts), que mantêm a soma abaixo dos 48 s.
 */
export const SMTP_TIMEOUTS = Object.freeze({
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  dnsTimeout: 10_000,
  socketTimeout: 30_000,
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
