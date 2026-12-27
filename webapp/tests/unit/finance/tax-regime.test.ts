import { describe, expect, it } from 'vitest';
import { FinanceTaxRegime } from '@/shared/enums';
import {
  cashflowTaxUnavailable,
  FINANCE_SCREEN_TEXT as T,
  taxDueDayField,
  taxProvisionLabel,
  taxRateHint,
  taxRateMissingText,
  taxSummaryText,
} from '@/shared/finance-screens';
import { invoiceTakerDocument } from '@/shared/finance-view';
import { FINANCE_MESSAGES, FIRST_ACCOUNT_SUGGESTION, taxNameTitle } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import {
  financeTaxSettingsSchema,
  parseStoredFinanceTax,
  storedFinanceTaxSchema,
} from '@/shared/schemas/finance';

/**
 * Regime tributário, imposto e primeira conta (ESPEC-FASE-5, D-D6 a D-D10 e D-D12; decisão 8 do
 * dono, "Regime simples nacional, banco sicob"): Simples Nacional por padrão (o imposto se chama
 * DAS), alíquota opcional (em branco = "não informada", nunca zero nem número inventado), leitura
 * tolerante do JSON antigo sem regime, a primeira conta sugerida como Sicoob sem agência nem número
 * e o CNPJ ou CPF formatado em "Dados para copiar".
 */

function issue(input: Record<string, unknown>) {
  const parsed = financeTaxSettingsSchema.safeParse(input);
  if (parsed.success) {
    return null;
  }
  const [first] = parsed.error.issues;
  return { path: String(first?.path[0] ?? ''), message: first?.message };
}

describe('FinanceTaxRegime', () => {
  it('Simples Nacional é o padrão; o imposto se chama DAS no Simples e "imposto" fora dele', () => {
    expect(FinanceTaxRegime.values).toEqual(['simples_nacional', 'outro']);
    expect(FinanceTaxRegime.default).toBe('simples_nacional');
    expect(FinanceTaxRegime.taxName('simples_nacional')).toBe('DAS');
    expect(FinanceTaxRegime.taxName('outro')).toBe('imposto');
    expect(FinanceTaxRegime.label('simples_nacional')).toBe('Simples Nacional');
    expect(FinanceTaxRegime.label('outro')).toBe('Outro regime');
    expect(taxNameTitle('simples_nacional')).toBe('DAS');
    expect(taxNameTitle('outro')).toBe('Imposto');
  });
});

describe('financeTaxSettingsSchema (Salvar imposto)', () => {
  it('alíquota em branco vira null ("não informada"), nunca zero', () => {
    for (const blank of [undefined, null, '', '   ', ' % ']) {
      expect(financeTaxSettingsSchema.parse({ effectiveRate: blank }).effectiveRate).toBeNull();
    }
  });

  it('"12,34" → 1234, "6" → 600, "0" é valor informado (0), "100" → 10000', () => {
    expect(financeTaxSettingsSchema.parse({ effectiveRate: '12,34' }).effectiveRate).toBe(1234);
    expect(financeTaxSettingsSchema.parse({ effectiveRate: '6' }).effectiveRate).toBe(600);
    expect(financeTaxSettingsSchema.parse({ effectiveRate: '0' }).effectiveRate).toBe(0);
    expect(financeTaxSettingsSchema.parse({ effectiveRate: '100' }).effectiveRate).toBe(10_000);
  });

  it('alíquota malformada: a mensagem diz o formato (exemplo neutro) e que pode ficar em branco', () => {
    for (const bad of ['6.5', '12,345', '101', '-1', 'seis', '6\u0000']) {
      expect(issue({ effectiveRate: bad })).toEqual({
        path: 'effectiveRate',
        message: FINANCE_MESSAGES.taxRateInvalid,
      });
    }
    expect(FINANCE_MESSAGES.taxRateInvalid).toContain('12,34');
    expect(FINANCE_MESSAGES.taxRateInvalid).toContain('deixe em branco');
    // Nenhuma alíquota de faixa do Simples como exemplo (D-D7): o "6,00" antigo saiu.
    expect(FINANCE_MESSAGES.taxRateInvalid).not.toContain('6,00');
  });

  it('regime: os dois da lista; ausente ou vazio vira null (o caso de uso mantém o salvo); forjado → erro', () => {
    expect(financeTaxSettingsSchema.parse({ regime: 'simples_nacional' }).regime).toBe(
      'simples_nacional',
    );
    expect(financeTaxSettingsSchema.parse({ regime: ' outro ' }).regime).toBe('outro');
    expect(financeTaxSettingsSchema.parse({}).regime).toBeNull();
    expect(financeTaxSettingsSchema.parse({ regime: '' }).regime).toBeNull();
    for (const forged of ['mei', 'lucro_presumido', 'SIMPLES_NACIONAL', 'outro\u0000']) {
      expect(issue({ regime: forged })).toEqual({
        path: 'regime',
        message: FINANCE_MESSAGES.invalidChoice,
      });
    }
  });

  it('dia do vencimento: padrão 20; fora de 1 a 31 → erro', () => {
    expect(financeTaxSettingsSchema.parse({}).dasDueDay).toBe(20);
    expect(financeTaxSettingsSchema.parse({ dasDueDay: '5' }).dasDueDay).toBe(5);
    expect(issue({ dasDueDay: '32' })?.message).toBe(FINANCE_MESSAGES.dayRange);
  });
});

describe('leitura do finance.tax gravado', () => {
  it('JSON antigo, sem regime: lê Simples Nacional e mantém a alíquota salva (storedRegime null)', () => {
    expect(parseStoredFinanceTax({ effectiveRateBps: 600, dasDueDay: 20 })).toEqual({
      tax: { regime: 'simples_nacional', effectiveRateBps: 600, dasDueDay: 20 },
      storedRegime: null,
    });
  });

  it('JSON com regime: lê o regime gravado; alíquota em branco continua null', () => {
    expect(
      parseStoredFinanceTax({ effectiveRateBps: null, dasDueDay: 10, regime: 'outro' }),
    ).toEqual({
      tax: { regime: 'outro', effectiveRateBps: null, dasDueDay: 10 },
      storedRegime: 'outro',
    });
  });

  it('sem valor → null; JSON quebrado (alíquota, dia ou regime fora) → null (quem chama usa o padrão)', () => {
    expect(parseStoredFinanceTax(null)).toBeNull();
    expect(parseStoredFinanceTax(undefined)).toBeNull();
    expect(parseStoredFinanceTax({ effectiveRateBps: 'muito', dasDueDay: 20 })).toBeNull();
    expect(parseStoredFinanceTax({ effectiveRateBps: 600, dasDueDay: 40 })).toBeNull();
    expect(
      parseStoredFinanceTax({ effectiveRateBps: 600, dasDueDay: 20, regime: 'mei' }),
    ).toBeNull();
    expect(parseStoredFinanceTax('600')).toBeNull();
  });

  it('o regime é opcional no parse estrito (sem .default(): o JSON antigo não vira "ilegível")', () => {
    expect(storedFinanceTaxSchema.safeParse({ effectiveRateBps: 600, dasDueDay: 20 }).success).toBe(
      true,
    );
    expect(
      storedFinanceTaxSchema.parse({ effectiveRateBps: 600, dasDueDay: 20 }),
    ).not.toHaveProperty('regime');
  });
});

describe('textos do imposto pelo regime', () => {
  it('rótulo do dia e dica da alíquota seguem o regime', () => {
    expect(taxDueDayField('simples_nacional')).toBe(T.dasDayField);
    expect(taxDueDayField('simples_nacional')).toBe('O DAS vence no dia');
    expect(taxDueDayField('outro')).toBe('O imposto vence no dia');
    expect(taxRateHint('simples_nacional')).toBe(FINANCE_MESSAGES.taxHelpSimples);
    expect(taxRateHint('simples_nacional')).toContain('Anexo III ou no V, conforme o Fator R');
    expect(taxRateHint('outro')).toBe(FINANCE_MESSAGES.taxHelp);
  });

  it('alíquota em branco: o que falta e o próximo passo (pedir ao contador)', () => {
    expect(taxRateMissingText('simples_nacional')).toBe(
      'Alíquota do DAS: não informada. Peça o número ao contador e preencha acima. Até lá, a provisão do DAS no fluxo de caixa fica indisponível.',
    );
    expect(taxRateMissingText('outro')).toBe(
      'Alíquota do imposto: não informada. Peça o número ao contador e preencha acima. Até lá, a provisão do imposto no fluxo de caixa fica indisponível.',
    );
  });

  it('resumo do Administrador (só leitura), com e sem alíquota', () => {
    expect(
      taxSummaryText({ regime: 'simples_nacional', effectiveRateBps: null, dasDueDay: 20 }),
    ).toBe(
      'Regime: Simples Nacional · Alíquota do DAS: não informada (a provisão fica indisponível) · DAS no dia 20.',
    );
    expect(
      taxSummaryText({ regime: 'simples_nacional', effectiveRateBps: 1234, dasDueDay: 20 }),
    ).toBe('Regime: Simples Nacional · Alíquota do DAS: 12,34% · DAS no dia 20.');
    expect(taxSummaryText({ regime: 'outro', effectiveRateBps: 0, dasDueDay: 15 })).toBe(
      'Regime: Outro regime · Alíquota do imposto: 0% · Imposto no dia 15.',
    );
  });

  it('fluxo sem alíquota: provisão indisponível e o saldo projetado não desconta o imposto', () => {
    expect(cashflowTaxUnavailable('simples_nacional')).toBe(
      'Provisão do DAS indisponível: falta a alíquota efetiva do Simples Nacional, que o contador informa. O saldo projetado abaixo não desconta o DAS.',
    );
    expect(cashflowTaxUnavailable('outro')).toBe(
      'Provisão de imposto indisponível: falta a alíquota efetiva que o contador usa. O saldo projetado abaixo não desconta o imposto.',
    );
    expect(T.informTaxRate).toBe('Informar a alíquota');
    expect(T.taxAskOwner).toBe(
      'Peça ao proprietário para informar a alíquota em Configurações › Financeiro.',
    );
  });

  it('linha da provisão: "DAS de jan/2027 em 20/02/2027" ou "Imposto de …"', () => {
    expect(taxProvisionLabel('simples_nacional', 'jan/2027', '2027-02-20')).toBe(
      'DAS de jan/2027 em 20/02/2027',
    );
    expect(taxProvisionLabel('outro', 'jan/2027', '2027-02-20')).toBe(
      'Imposto de jan/2027 em 20/02/2027',
    );
  });

  it('mensagem do Salvar imposto: em branco, diz que a provisão do DAS/imposto fica indisponível', () => {
    expect(FINANCE_CORE_MESSAGES.taxSaved).toBe(
      'Imposto salvo. A projeção do fluxo de caixa já usa estes dados.',
    );
    expect(FINANCE_CORE_MESSAGES.taxSavedWithoutRate('DAS')).toBe(
      'Imposto salvo. A projeção do fluxo de caixa já usa estes dados. A provisão do DAS fica indisponível até você informar a alíquota.',
    );
    expect(FINANCE_CORE_MESSAGES.taxSavedWithoutRate('imposto')).toContain(
      'A provisão do imposto fica indisponível',
    );
  });

  it('nenhum texto do imposto traz um número de alíquota (só o exemplo neutro 12,34)', () => {
    const texts = [
      FINANCE_MESSAGES.taxHelp,
      FINANCE_MESSAGES.taxHelpSimples,
      FINANCE_MESSAGES.taxRateInvalid,
      taxRateMissingText('simples_nacional'),
      taxRateMissingText('outro'),
      cashflowTaxUnavailable('simples_nacional'),
      cashflowTaxUnavailable('outro'),
      FINANCE_CORE_MESSAGES.taxSaved,
      FINANCE_CORE_MESSAGES.taxSavedWithoutRate('DAS'),
    ];
    for (const text of texts) {
      expect(text.replace('12,34', '').match(/\d+(?:,\d+)?\s*%/), text).toBeNull();
    }
  });
});

describe('primeira conta sugerida (Sicoob)', () => {
  it('"Sicoob PJ", "Conta bancária" e banco "Sicoob"; nada de agência nem número de conta', () => {
    expect(FIRST_ACCOUNT_SUGGESTION).toEqual({
      name: 'Sicoob PJ',
      kind: 'bank',
      bankName: 'Sicoob',
    });
    expect(Object.isFrozen(FIRST_ACCOUNT_SUGGESTION)).toBe(true);
    expect(T.firstAccountHint).toContain('Sicoob');
  });
});

describe('documento do tomador em "Dados para copiar" (D-D12)', () => {
  it('CNPJ e CPF válidos saem formatados, com o tipo da pessoa', () => {
    expect(invoiceTakerDocument('11222333000181')).toEqual({
      document: '11.222.333/0001-81',
      documentLabel: 'CNPJ',
      personLabel: 'Pessoa jurídica',
      documentInvalid: false,
    });
    expect(invoiceTakerDocument(' 529.982.247-25 ')).toEqual({
      document: '529.982.247-25',
      documentLabel: 'CPF',
      personLabel: 'Pessoa física',
      documentInvalid: false,
    });
    // CNPJ alfanumérico (IN RFB 2.229/2024), gravado em minúsculas por engano.
    expect(invoiceTakerDocument('12abc34501de35').document).toBe('12.ABC.345/01DE-35');
  });

  it('valor antigo que não fecha sai como está (aparado), marcado para a agência conferir', () => {
    expect(invoiceTakerDocument(' abc-123 ')).toEqual({
      document: 'abc-123',
      documentLabel: null,
      personLabel: null,
      documentInvalid: true,
    });
  });

  it('sem documento: null, sem aviso', () => {
    for (const empty of [null, undefined, '', '   ']) {
      expect(invoiceTakerDocument(empty)).toEqual({
        document: null,
        documentLabel: null,
        personLabel: null,
        documentInvalid: false,
      });
    }
  });
});
