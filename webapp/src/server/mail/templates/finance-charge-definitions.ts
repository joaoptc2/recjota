import 'server-only';
import { z } from 'zod';
import { firstName } from '@/shared/rules/approvals';
import { FINANCE_REMINDER_OFFSETS, formatCalendarDate } from '@/shared/rules/finance';
import { formatBrl } from '@/shared/rules/money';
import type { AgencyBranding } from '../branding';
import { define } from './define';

/**
 * E-mails da cobrança (ESPEC-FASES-2-4, H.7, H.8 e H.9; passo F4-6):
 *
 * - `finance-charge` (**Enviar por e-mail** da folha Cobrar) e `finance-charge-reminder` (régua
 *   `lembrar-cobrancas`), para o contato de cobrança do cliente, com o link `/pagar/<token>`:
 *   `sensitive` (o job sai do Redis ao terminar). Nunca levam o código Pix, a chave Pix, CPF/CNPJ
 *   ou a linha digitável: só o link, que abre a página com o Pix montado na hora.
 * - `finance-payer-notified`, para a agência ("{cliente} avisou que pagou a cobrança {código}"),
 *   sem link com token (leva o caminho do título no painel).
 *
 * Os três falam de um cliente (`aboutClient`, com o `clientUlid` como marcador da exclusão LGPD) e
 * levam o ULID do título (`entryUlid`). Os dois de cobrança levam também o ULID do link
 * (`linkUlid`): o worker relê título e link antes de enviar e descarta o e-mail se o título foi pago,
 * cancelado ou pausado, ou se o link já não vale (`staleChargeMail`, em
 * `src/server/modules/finance/charge-mail.ts`).
 */

const httpUrl = z.url({ protocol: /^https?$/ });
const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const chargeFields = {
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  /** "2026/0123". */
  code: z.string().min(1),
  description: z.string().min(1),
  /** O saldo no envio (o valor do Pix quando a página abrir pode ser menor, se entrar parcial). */
  balanceCents: z.number().int().positive(),
  dueOn: calendarDate,
  /** Último dia em que o link abre (`max(vencimento, hoje) + 60`). */
  linkExpiresOn: calendarDate,
  payUrl: httpUrl,
  entryUlid: ulid,
  linkUlid: ulid,
};

export const financeChargeData = z.object(chargeFields);

export const financeChargeReminderData = z.object({
  ...chargeFields,
  /** O dia da régua: −3 (antes), 0 (no dia), 3 ou 10 (depois). */
  offsetDays: z
    .number()
    .int()
    .refine((value) => (FINANCE_REMINDER_OFFSETS as readonly number[]).includes(value)),
});

export const financePayerNotifiedData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  code: z.string().min(1),
  description: z.string().min(1),
  balanceCents: z.number().int().min(0),
  /** O recado opcional de quem pagou (até 500 caracteres; texto do cliente, mostrado como texto). */
  message: z.string().max(500).nullable(),
  /** "pelo link de cobrança" ou "pelo portal". */
  via: z.enum(['link', 'portal']),
  /** O título no painel (Financeiro → A receber → título). */
  entryUrl: httpUrl,
  entryUlid: ulid,
});

export type FinanceChargeData = z.output<typeof financeChargeData>;
export type FinanceChargeReminderData = z.output<typeof financeChargeReminderData>;
export type FinancePayerNotifiedData = z.output<typeof financePayerNotifiedData>;

function dueSentence(dueOn: string): string {
  return `Vencimento: ${formatCalendarDate(dueOn)}.`;
}

/** Textos da cobrança enviada pela agência (`finance-charge`). */
export function financeChargeSentences(data: FinanceChargeData, branding: AgencyBranding) {
  return {
    subject: `Cobrança ${data.code} — ${branding.name}`,
    heading: 'Sua cobrança está pronta',
    greeting: firstName(data.recipientName),
    lead: `Segue a cobrança ${data.code} de ${data.clientName}: ${data.description}, no valor de ${formatBrl(data.balanceCents)}.`,
    due: dueSentence(data.dueOn),
    button: 'Ver e pagar com Pix',
    how: 'O link abre uma página com o código Pix copia e cola e o QR Code. Se houver boleto, ele também aparece lá.',
    after: `Depois de pagar, a ${branding.name} confirma o recebimento em até 1 dia útil. Se você já pagou, ignore este e-mail.`,
    validity: `O link vale até ${formatCalendarDate(data.linkExpiresOn)}. Não encaminhe: ele é desta cobrança.`,
  };
}

const REMINDER_TITLES: Readonly<Record<number, (code: string) => string>> = Object.freeze({
  [-3]: (code: string) => `A cobrança ${code} vence em 3 dias`,
  0: (code: string) => `A cobrança ${code} vence hoje`,
  3: (code: string) => `A cobrança ${code} venceu há 3 dias`,
  10: (code: string) => `A cobrança ${code} venceu há 10 dias`,
});

/** Textos do lembrete automático (`finance-charge-reminder`). */
export function financeChargeReminderSentences(
  data: FinanceChargeReminderData,
  branding: AgencyBranding,
) {
  const title = (REMINDER_TITLES[data.offsetDays] ?? REMINDER_TITLES[0])?.(data.code) ?? '';
  const overdue = data.offsetDays > 0;
  return {
    subject: `${title} — ${branding.name}`,
    heading: title,
    greeting: firstName(data.recipientName),
    lead: overdue
      ? `A cobrança ${data.code} de ${data.clientName} (${data.description}, ${formatBrl(data.balanceCents)}) ainda aparece em aberto para nós.`
      : `Lembrete da cobrança ${data.code} de ${data.clientName}: ${data.description}, no valor de ${formatBrl(data.balanceCents)}.`,
    due: dueSentence(data.dueOn),
    button: 'Ver e pagar com Pix',
    after: overdue
      ? `Se você já pagou, desconsidere: a ${branding.name} confirma em até 1 dia útil. Se tiver o comprovante, responda este e-mail.`
      : `Depois de pagar, a ${branding.name} confirma o recebimento em até 1 dia útil.`,
    validity: `O link vale até ${formatCalendarDate(data.linkExpiresOn)}. Não encaminhe: ele é desta cobrança.`,
  };
}

/** Textos do aviso à agência (`finance-payer-notified`). */
export function financePayerNotifiedSentences(data: FinancePayerNotifiedData) {
  return {
    subject: `${data.clientName} avisou que pagou a cobrança ${data.code}`,
    greeting: firstName(data.recipientName),
    lead: `${data.clientName} avisou ${data.via === 'portal' ? 'pelo portal' : 'pelo link de cobrança'} que pagou a cobrança ${data.code} (${data.description}, saldo de ${formatBrl(data.balanceCents)}).`,
    next: 'Confira no extrato do banco e registre o recebimento no título. Os lembretes automáticos desta cobrança ficam pausados por 3 dias.',
    messageLabel: 'Recado de quem pagou:',
    button: 'Abrir o título',
  };
}

export const financeChargeTemplates = {
  'finance-charge': define({
    schema: financeChargeData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data, branding) => financeChargeSentences(data, branding).subject,
    text: (data, branding) => {
      const s = financeChargeSentences(data, branding);
      return [
        s.heading,
        '',
        ...(s.greeting === null ? [] : [`Olá, ${s.greeting}.`, '']),
        s.lead,
        s.due,
        '',
        `${s.button}: ${data.payUrl}`,
        '',
        s.how,
        s.after,
        '',
        s.validity,
        '',
        branding.name,
      ].join('\n');
    },
  }),
  'finance-charge-reminder': define({
    schema: financeChargeReminderData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data, branding) => financeChargeReminderSentences(data, branding).subject,
    text: (data, branding) => {
      const s = financeChargeReminderSentences(data, branding);
      return [
        s.heading,
        '',
        ...(s.greeting === null ? [] : [`Olá, ${s.greeting}.`, '']),
        s.lead,
        s.due,
        '',
        `${s.button}: ${data.payUrl}`,
        '',
        s.after,
        '',
        s.validity,
        '',
        branding.name,
      ].join('\n');
    },
  }),
  'finance-payer-notified': define({
    schema: financePayerNotifiedData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => financePayerNotifiedSentences(data).subject,
    text: (data, branding) => {
      const s = financePayerNotifiedSentences(data);
      return [
        ...(s.greeting === null ? [] : [`Olá, ${s.greeting}.`, '']),
        s.lead,
        ...(data.message === null ? [] : ['', s.messageLabel, data.message]),
        '',
        s.next,
        '',
        `${s.button}: ${data.entryUrl}`,
        '',
        branding.name,
      ].join('\n');
    },
  }),
};
