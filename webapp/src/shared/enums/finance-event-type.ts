import { defineEnum } from './define';

/**
 * O que aconteceu, no histórico só de inclusão do financeiro (`finance_events.event`, H.3.1). Só
 * do webapp. O histórico guarda só campos financeiros (valores, datas, situação, código, conta,
 * categoria), nunca e-mail, telefone ou observação.
 */
const base = defineEnum(
  'FinanceEventType',
  {
    Created: 'created',
    Updated: 'updated',
    AmountChanged: 'amount_changed',
    DueDateChanged: 'due_date_changed',
    PaymentRegistered: 'payment_registered',
    PaymentVoided: 'payment_voided',
    Canceled: 'canceled',
    Reopened: 'reopened',
    RecurrenceCreated: 'recurrence_created',
    RecurrenceAdjusted: 'recurrence_adjusted',
    RecurrencePaused: 'recurrence_paused',
    RecurrenceResumed: 'recurrence_resumed',
    RecurrenceEnded: 'recurrence_ended',
    InvoiceRegistered: 'invoice_registered',
    InvoiceCanceled: 'invoice_canceled',
    InvoiceWaived: 'invoice_waived',
    FileAdded: 'file_added',
    FileRemoved: 'file_removed',
    OpeningBalanceChanged: 'opening_balance_changed',
    PixKeyChanged: 'pix_key_changed',
    TaxRateChanged: 'tax_rate_changed',
    ClientErased: 'client_erased',
    RestoredAfterBackup: 'restored_after_backup',
    MaterializedFromQuote: 'materialized_from_quote',
    // Fase 5 (ESPEC-FASE-5, G5-D18; migration 0021): o título das fotos extras da galeria.
    MaterializedFromGallery: 'materialized_from_gallery',
  },
  {
    created: 'Criado',
    updated: 'Editado',
    amount_changed: 'Valor alterado',
    due_date_changed: 'Vencimento alterado',
    payment_registered: 'Recebimento registrado',
    payment_voided: 'Recebimento estornado',
    canceled: 'Cancelado',
    reopened: 'Reaberto',
    recurrence_created: 'Fee criado',
    recurrence_adjusted: 'Fee reajustado',
    recurrence_paused: 'Fee pausado',
    recurrence_resumed: 'Fee retomado',
    recurrence_ended: 'Fee encerrado',
    invoice_registered: 'Nota fiscal registrada',
    invoice_canceled: 'Nota fiscal cancelada',
    invoice_waived: 'Nota não exigida',
    file_added: 'Arquivo enviado',
    file_removed: 'Arquivo removido',
    opening_balance_changed: 'Saldo inicial alterado',
    pix_key_changed: 'Chave Pix alterada',
    tax_rate_changed: 'Alíquota alterada',
    client_erased: 'Cliente excluído (LGPD)',
    restored_after_backup: 'Ajustado depois da restauração do backup',
    materialized_from_quote: 'Criado a partir do orçamento',
    materialized_from_gallery: 'Criado a partir da escolha da galeria',
  },
);
export type FinanceEventType = (typeof base.values)[number];

export const FinanceEventType = Object.freeze({ ...base });
