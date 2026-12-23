import { defineEnum } from './define';

/** Por onde saiu o link de cobrança (`finance_charge_links.channel`, H.3.2). Só do webapp. */
const base = defineEnum(
  'FinanceChargeChannel',
  {
    Email: 'email',
    Whatsapp: 'whatsapp',
    Copy: 'copy',
    Reminder: 'reminder',
  },
  {
    email: 'E-mail',
    whatsapp: 'WhatsApp',
    copy: 'Link copiado',
    reminder: 'Lembrete automático',
  },
);
export type FinanceChargeChannel = (typeof base.values)[number];

export const FinanceChargeChannel = Object.freeze({ ...base });
