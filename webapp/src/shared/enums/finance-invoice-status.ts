import { defineEnum, frozenList } from './define';

/** Situação da NFS-e registrada (ESPEC-FASES-2-4, H.3.1): `issued → canceled`. Só do webapp. */
const base = defineEnum(
  'FinanceInvoiceStatus',
  {
    Issued: 'issued',
    Canceled: 'canceled',
  },
  {
    issued: 'Emitida',
    canceled: 'Cancelada',
  },
);
export type FinanceInvoiceStatus = (typeof base.values)[number];

const TRANSITIONS: Readonly<Record<FinanceInvoiceStatus, readonly FinanceInvoiceStatus[]>> =
  Object.freeze({
    [base.Issued]: frozenList<FinanceInvoiceStatus>(base.Canceled),
    [base.Canceled]: frozenList<FinanceInvoiceStatus>(),
  });

export const FinanceInvoiceStatus = Object.freeze({
  ...base,

  canTransitionTo(from: FinanceInvoiceStatus, to: FinanceInvoiceStatus): boolean {
    return TRANSITIONS[from].includes(to);
  },
});
