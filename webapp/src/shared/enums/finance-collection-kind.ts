import { defineEnum } from './define';

/** Tipo do registro do histórico de cobrança (ESPEC-FASES-2-4, H.3.1 e H.3.2). Só do webapp. */
const base = defineEnum(
  'FinanceCollectionKind',
  {
    ReminderEmail: 'reminder_email',
    ManualEmail: 'manual_email',
    Whatsapp: 'whatsapp',
    LinkCopied: 'link_copied',
    PayerNotice: 'payer_notice',
    Note: 'note',
  },
  {
    reminder_email: 'Lembrete por e-mail',
    manual_email: 'Cobrança por e-mail',
    whatsapp: 'Cobrança no WhatsApp',
    link_copied: 'Link copiado',
    payer_notice: 'Cliente avisou que pagou',
    note: 'Contato registrado',
  },
);
export type FinanceCollectionKind = (typeof base.values)[number];

export const FinanceCollectionKind = Object.freeze({ ...base });
