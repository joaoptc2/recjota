import { defineEnum } from './define';

/**
 * Tipo do documento brasileiro (ESPEC-FASES-2-4, G.3.1): CPF (pessoa física) ou CNPJ (pessoa
 * jurídica, inclusive o alfanumérico). A conferência dos dígitos está em
 * `src/shared/rules/br-document.ts`.
 */
const base = defineEnum(
  'BrDocumentKind',
  { Cpf: 'cpf', Cnpj: 'cnpj' },
  { cpf: 'CPF', cnpj: 'CNPJ' },
);
export type BrDocumentKind = (typeof base.values)[number];

export const BrDocumentKind = Object.freeze({
  ...base,

  /** "Pessoa física" ou "Pessoa jurídica". */
  personLabel(kind: BrDocumentKind): string {
    return kind === 'cpf' ? 'Pessoa física' : 'Pessoa jurídica';
  },
});
