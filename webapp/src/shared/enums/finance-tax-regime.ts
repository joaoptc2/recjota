import { defineEnum } from './define';

/**
 * Regime tributário da agência (decisão 8 do dono, "Regime simples nacional, banco sicob";
 * ESPEC-FASE-5, D-D6 e D-D8). Mora no JSON de `settings` (`finance.tax.regime`), **sem migration**:
 * ausente vale `simples_nacional` na leitura. Fora da lista: MEI (agência não pode), Lucro Presumido e
 * Lucro Real ("outro" cobre). Nenhuma alíquota mora aqui: a efetiva é a que o contador informa. Só do
 * webapp.
 */
const base = defineEnum(
  'FinanceTaxRegime',
  {
    SimplesNacional: 'simples_nacional',
    Outro: 'outro',
  },
  {
    simples_nacional: 'Simples Nacional',
    outro: 'Outro regime',
  },
);
export type FinanceTaxRegime = (typeof base.values)[number];

export const FinanceTaxRegime = Object.freeze({
  ...base,

  /** Regime de quem nunca salvou o campo (decisão 8 do dono). */
  default: base.SimplesNacional as FinanceTaxRegime,

  /** Nome do imposto nas telas (D-D8): no Simples, "DAS"; em outro regime, "imposto". */
  taxName(regime: FinanceTaxRegime): 'DAS' | 'imposto' {
    return regime === base.SimplesNacional ? 'DAS' : 'imposto';
  },
});
