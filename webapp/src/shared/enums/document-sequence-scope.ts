import { defineEnum } from './define';

/**
 * Escopo da numeração anual sem buraco (ESPEC-FASES-2-4, A.8): a chave de `document_sequences`
 * junto com o ano. Só do webapp. Os três valores já existem na Fase 3 (`receivable` fica
 * reservado para a cobrança da Fase 4), para a Fase 4 não precisar mexer no CHECK da tabela.
 * O formato de cada escopo está em `src/shared/rules/document-number.ts`.
 */
const base = defineEnum(
  'DocumentSequenceScope',
  { Quote: 'quote', Contract: 'contract', Receivable: 'receivable' },
  { quote: 'Orçamento', contract: 'Contrato', receivable: 'Cobrança' },
);
export type DocumentSequenceScope = (typeof base.values)[number];

export const DocumentSequenceScope = base;
