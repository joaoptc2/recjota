import 'server-only';
import { z } from 'zod';
import { firstName } from '@/shared/rules/approvals';
import { recurrenceAlertTexts } from '@/shared/rules/finance-recurrence';
import { define } from './define';

/**
 * Aviso do fee mensal (ESPEC-FASES-2-4, H.2.2-B e H.8; passo F4-5): a rotina `financeiro-diario`
 * avisa, 30 dias antes, o reajuste e o fim de cada fee a quem tem `finance.manage` (owner e admin).
 * Fala de um cliente (`aboutClient`, com o `clientUlid` como marcador da exclusão LGPD) e leva o ULID
 * do fee. Nenhum valor, código Pix ou link com token.
 */

const httpUrl = z.url({ protocol: /^https?$/ });
const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

export const financeRecurrenceAlertData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  kind: z.enum(['adjustment', 'end']),
  /** A competência do reajuste ou o último mês (dia 1). */
  competence: z.string().regex(/^\d{4}-\d{2}-01$/),
  recurrenceUlid: ulid,
  /** Financeiro → Fee mensal → o fee. */
  feeUrl: httpUrl,
});

export type FinanceRecurrenceAlertData = z.output<typeof financeRecurrenceAlertData>;

export function financeRecurrenceAlertSentences(data: FinanceRecurrenceAlertData) {
  const texts = recurrenceAlertTexts(data.kind, data.clientName, data.competence);
  return {
    subject: texts.title,
    greeting: firstName(data.recipientName),
    lead: texts.message,
    button: data.kind === 'adjustment' ? 'Abrir o fee e aplicar o reajuste' : 'Abrir o fee',
  };
}

export const financeRecurrenceTemplates = {
  'finance-recurrence-alert': define({
    schema: financeRecurrenceAlertData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => financeRecurrenceAlertSentences(data).subject,
    text: (data, branding) => {
      const s = financeRecurrenceAlertSentences(data);
      return [
        ...(s.greeting === null ? [] : [`Olá, ${s.greeting}.`, '']),
        s.lead,
        '',
        `${s.button}: ${data.feeUrl}`,
        '',
        branding.name,
      ].join('\n');
    },
  }),
};
