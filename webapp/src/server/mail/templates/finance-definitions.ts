import 'server-only';
import { z } from 'zod';
import { formatDateTime } from '@/server/lib/dates';
import { firstName } from '@/shared/rules/approvals';
import { formatCalendarDate } from '@/shared/rules/finance';
import { formatBrl } from '@/shared/rules/money';
import type { AgencyBranding } from '../branding';
import { define } from './define';

/**
 * E-mails do núcleo do financeiro (ESPEC-FASES-2-4, H.5 e H.8; passo F4-3): o aviso da troca da
 * chave Pix (para todos os proprietários) e o recibo do recebimento (para o contato de cobrança do
 * cliente). Nenhum leva a chave Pix inteira, o código Pix, CPF/CNPJ ou link com token. O recibo fala
 * de um cliente (`aboutClient`, com o `clientUlid` como marcador da exclusão LGPD) e leva o ULID do
 * título nos dados (`entryUlid`). Os e-mails da cobrança (`finance-charge`, `finance-charge-reminder`,
 * `finance-payer-notified`) e o aviso do fee entram nos passos F4-5 e F4-6.
 */

const httpUrl = z.url({ protocol: /^https?$/ });
const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const financePixKeyChangedData = z.object({
  recipientName: z.string().nullable(),
  changedByName: z.string().min(1),
  /** "CNPJ", "CPF", "E-mail", "Celular", "Chave aleatória". */
  keyTypeLabel: z.string().min(1),
  /** Só os 4 últimos caracteres ("••••0195"). */
  keyMasked: z.string().regex(/^•{4}.{1,4}$/u),
  merchantName: z.string().min(1),
  merchantCity: z.string().min(1),
  changedAt: z.iso.datetime({ offset: true }),
  timezone: z.string().min(1),
  /** Financeiro → Configurações. */
  settingsUrl: httpUrl,
});

export const financeReceiptData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  description: z.string().min(1),
  /** "2026/0123" (o a receber sempre tem). */
  code: z.string().nullable(),
  /** O que entrou na conta. */
  cashCents: z.number().int().positive(),
  paidOn: calendarDate,
  /** Quanto ainda falta (0 = quitado). */
  remainingCents: z.number().int().min(0),
  entryUlid: ulid,
});

export type FinancePixKeyChangedData = z.output<typeof financePixKeyChangedData>;
export type FinanceReceiptData = z.output<typeof financeReceiptData>;

export function financePixKeyChangedSentences(
  data: FinancePixKeyChangedData,
  branding: AgencyBranding,
) {
  return {
    subject: `A chave Pix das cobranças foi trocada — ${branding.name}`,
    greeting: firstName(data.recipientName),
    lead: `${data.changedByName} trocou a chave Pix que vai nas cobranças em ${formatDateTime(data.changedAt, data.timezone)}.`,
    key: `Nova chave: ${data.keyTypeLabel} ${data.keyMasked}.`,
    receiver: `No app do banco do cliente vai aparecer: ${data.merchantName} · ${data.merchantCity}.`,
    warning:
      'Se ninguém da equipe fez esta troca, entre agora no financeiro, confira a chave e troque a sua senha.',
  };
}

export function financeReceiptSentences(data: FinanceReceiptData) {
  const what = data.code === null ? data.description : `${data.code} · ${data.description}`;
  return {
    subject: `Recebemos ${formatBrl(data.cashCents)} de ${data.clientName} — obrigado`,
    greeting: firstName(data.recipientName),
    lead: `Recebemos ${formatBrl(data.cashCents)} em ${formatCalendarDate(data.paidOn)}, referente a ${what}.`,
    balance:
      data.remainingCents > 0
        ? `Ainda falta ${formatBrl(data.remainingCents)} desta cobrança.`
        : 'Esta cobrança está quitada. Obrigado!',
    help: 'Qualquer dúvida, é só responder este e-mail.',
  };
}

export const financeTemplates = {
  'finance-pix-key-changed': define({
    schema: financePixKeyChangedData,
    sensitive: false,
    subject: (data, branding) => financePixKeyChangedSentences(data, branding).subject,
    text: (data, branding) => {
      const s = financePixKeyChangedSentences(data, branding);
      return [
        ...(s.greeting === null ? [] : [`Olá, ${s.greeting}.`, '']),
        s.lead,
        s.key,
        s.receiver,
        '',
        s.warning,
        '',
        `Abrir as configurações do financeiro: ${data.settingsUrl}`,
        '',
        branding.name,
      ].join('\n');
    },
  }),
  'finance-receipt': define({
    schema: financeReceiptData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => financeReceiptSentences(data).subject,
    text: (data, branding) => {
      const s = financeReceiptSentences(data);
      return [
        ...(s.greeting === null ? [] : [`Olá, ${s.greeting}.`, '']),
        s.lead,
        s.balance,
        '',
        s.help,
        '',
        branding.name,
      ].join('\n');
    },
  }),
};
