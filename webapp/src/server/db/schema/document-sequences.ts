import { integer, pgTable, primaryKey, smallint, text } from 'drizzle-orm/pg-core';
import { DocumentSequenceScope } from '../../../shared/enums/document-sequence-scope';
import { enumCheck, timestamptz } from './_helpers';

/**
 * Numeração anual sem buraco (ESPEC-FASES-2-4, A.8), compartilhada pelo comercial (orçamento e
 * contrato, Fase 3) e pelo financeiro (cobrança, Fase 4): uma linha por escopo e ano, com o
 * último número entregue. `nextDocumentNumber` (C2) faz `INSERT … ON CONFLICT DO UPDATE …
 * RETURNING` e trava só a linha; o rollback devolve o número. Sem `id` nem `ulid` (nunca aparece
 * em URL) e sem policy: só os casos de uso que numeram leem e gravam.
 */
export const documentSequences = pgTable(
  'document_sequences',
  {
    scope: text('scope', { enum: DocumentSequenceScope.values }).notNull(),
    /** Ano no fuso da agência (`AGENCY_TIMEZONE`). */
    year: smallint('year').notNull(),
    lastValue: integer('last_value').notNull().default(0),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.year], name: 'document_sequences_pkey' }),
    enumCheck('document_sequences', t.scope, DocumentSequenceScope.values),
  ],
);
