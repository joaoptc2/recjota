import { defineEnum } from './define';

/** Resultado do registro de cobrança (`finance_collection_events.outcome`, H.3.2). Só do webapp. */
const base = defineEnum(
  'FinanceCollectionOutcome',
  {
    Queued: 'queued',
    NotQueued: 'not_queued',
    Skipped: 'skipped',
    Recorded: 'recorded',
  },
  {
    queued: 'Na fila de envio',
    not_queued: 'Não enviado',
    skipped: 'Pulado',
    recorded: 'Registrado',
  },
);
export type FinanceCollectionOutcome = (typeof base.values)[number];

export const FinanceCollectionOutcome = Object.freeze({ ...base });
