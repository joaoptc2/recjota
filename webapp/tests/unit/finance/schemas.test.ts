import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { MONEY_MESSAGES } from '@/shared/rules/money';
import { PIX_DEFAULTS, PIX_MESSAGES } from '@/shared/rules/pix-brcode';
import {
  financeAccountCreateSchema,
  financeAccountUpdateSchema,
  financeClientProfileSchema,
  financeEntryCancelSchema,
  financeEntryCreateSchema,
  financeEntryUpdateSchema,
  financeExportQuerySchema,
  financeInvoiceSchema,
  financePauseRemindersSchema,
  financePayerNoticeSchema,
  financePaymentSchema,
  financePixKeySchema,
  financeRecurrenceAdjustSchema,
  financeRecurrenceCreateSchema,
  financeReminderSettingsSchema,
  financeTaxSettingsSchema,
} from '@/shared/schemas/finance';

/** Entradas do financeiro (ESPEC-FASES-2-4, H.2 e H.5), com as mensagens que dizem o que fazer. */

const ULID = '01J9Z7Q0K3M5N7P9R1S3T5V7X9';
const ULID2 = '01J9Z7Q0K3M5N7P9R1S3T5V7XA';

/** A primeira mensagem de erro (com o caminho, quando houver). */
function issue(schema: z.ZodType, input: unknown): { path: string; message: string } | null {
  const result = schema.safeParse(input);
  if (result.success) return null;
  const first = result.error.issues[0];
  return { path: (first?.path ?? []).join('.'), message: first?.message ?? '' };
}

describe('conta', () => {
  it('conta bancária com saldo e data; saldo negativo vale', () => {
    expect(
      financeAccountCreateSchema.parse({
        name: '  Itaú PJ ',
        kind: 'bank',
        isBusiness: 'on',
        openingBalance: 'R$ 1.234,56',
        openingBalanceOn: '2027-01-01',
        cardClosingDay: '3',
      }),
    ).toEqual({
      name: 'Itaú PJ',
      kind: 'bank',
      isBusiness: true,
      bankName: null,
      openingBalance: 123_456,
      openingBalanceOn: '2027-01-01',
      cardClosingDay: null,
      cardDueDay: null,
    });
    expect(
      financeAccountCreateSchema.parse({
        name: 'Caixa',
        kind: 'cash',
        openingBalance: '-350,00',
        openingBalanceOn: '2027-01-01',
      }).openingBalance,
    ).toBe(-35_000);
  });

  it('saldo sem data (ou data sem saldo) não vale', () => {
    expect(
      issue(financeAccountCreateSchema, { name: 'Itaú', kind: 'bank', openingBalance: '10,00' }),
    ).toEqual({ path: 'openingBalance', message: FINANCE_MESSAGES.openingBalancePair });
  });

  it('cartão: dias de fechamento e vencimento obrigatórios, sem saldo próprio', () => {
    expect(issue(financeAccountCreateSchema, { name: 'Nubank', kind: 'card' })).toEqual({
      path: 'cardClosingDay',
      message: FINANCE_MESSAGES.cardDaysRequired,
    });
    expect(
      financeAccountCreateSchema.parse({
        name: 'Nubank',
        kind: 'card',
        cardClosingDay: '3',
        cardDueDay: '10',
        openingBalance: '100,00',
        openingBalanceOn: '2027-01-01',
      }),
    ).toMatchObject({ cardClosingDay: 3, cardDueDay: 10, openingBalance: null });
    expect(
      issue(financeAccountCreateSchema, {
        name: 'Nubank',
        kind: 'card',
        cardClosingDay: '32',
        cardDueDay: '10',
      })?.message,
    ).toBe(FINANCE_MESSAGES.dayRange);
  });

  it('nome obrigatório (sem controles) e edição com versão', () => {
    expect(issue(financeAccountCreateSchema, { name: '\u0000 ', kind: 'bank' })?.message).toBe(
      FINANCE_MESSAGES.accountNameRequired,
    );
    expect(
      issue(financeAccountUpdateSchema, { accountUlid: ULID, name: 'Itaú', kind: 'bank' })?.message,
    ).toBe(FINANCE_MESSAGES.staleForm);
  });
});

describe('Pix, imposto e régua (só owner)', () => {
  it('chave validada e normalizada, nome e cidade padrão da RecJota', () => {
    expect(
      financePixKeySchema.parse({ pixKey: '12.345.678/0001-95', password: 'senha secreta' }),
    ).toEqual({
      keyType: 'cnpj',
      key: '12345678000195',
      merchantName: PIX_DEFAULTS.merchantName,
      merchantCity: PIX_DEFAULTS.merchantCity,
      password: 'senha secreta',
    });
    expect(
      financePixKeySchema.parse({
        pixKey: 'financeiro@recjota.com.br',
        merchantName: 'Estúdio São João Ltda.',
        merchantCity: 'Jaboatão dos Guararapes',
        password: 'x',
      }),
    ).toMatchObject({ merchantName: 'ESTUDIO SAO JOAO LTDA', merchantCity: 'JABOATAO DOS GU' });
  });

  it('chave errada, nome vazio e senha ausente dizem o que fazer', () => {
    expect(issue(financePixKeySchema, { pixKey: '12345678000196', password: 'x' })).toEqual({
      path: 'pixKey',
      message: PIX_MESSAGES.cnpjInvalid,
    });
    expect(
      issue(financePixKeySchema, { pixKey: '12345678000195', merchantName: '!!!', password: 'x' }),
    ).toEqual({ path: 'merchantName', message: PIX_MESSAGES.merchantNameEmpty });
    expect(issue(financePixKeySchema, { pixKey: '12345678000195', password: '' })?.message).toBe(
      FINANCE_MESSAGES.passwordRequired,
    );
  });

  it('alíquota em % (vírgula, até 2 casas) e dia do DAS (padrão 20)', () => {
    expect(financeTaxSettingsSchema.parse({ effectiveRate: '6,00' })).toEqual({
      regime: null,
      effectiveRate: 600,
      dasDueDay: 20,
    });
    expect(financeTaxSettingsSchema.parse({ effectiveRate: '4,62%', dasDueDay: '15' })).toEqual({
      regime: null,
      effectiveRate: 462,
      dasDueDay: 15,
    });
    expect(issue(financeTaxSettingsSchema, { effectiveRate: '6.00' })?.message).toBe(
      FINANCE_MESSAGES.taxRateInvalid,
    );
    expect(issue(financeTaxSettingsSchema, { effectiveRate: '101' })?.message).toBe(
      FINANCE_MESSAGES.taxRateInvalid,
    );
    expect(issue(financeTaxSettingsSchema, { effectiveRate: '6', dasDueDay: '32' })?.message).toBe(
      FINANCE_MESSAGES.dayRange,
    );
  });

  it('régua: dias da lista, sem repetir e em ordem; ligada sem dia não vale', () => {
    expect(
      financeReminderSettingsSchema.parse({
        remindersEnabled: 'on',
        reminderOffsets: ['10', '-3', '-3', '0'],
      }),
    ).toEqual({ remindersEnabled: true, reminderOffsets: [-3, 0, 10] });
    expect(financeReminderSettingsSchema.parse({})).toEqual({
      remindersEnabled: false,
      reminderOffsets: [],
    });
    expect(issue(financeReminderSettingsSchema, { remindersEnabled: 'on' })).toEqual({
      path: 'reminderOffsets',
      message: FINANCE_MESSAGES.remindersNoneChosen,
    });
    expect(
      issue(financeReminderSettingsSchema, { remindersEnabled: 'on', reminderOffsets: '5' })
        ?.message,
    ).toBe(FINANCE_MESSAGES.invalidChoice);
  });
});

describe('contato de cobrança', () => {
  it('e-mail em minúsculas e telefone com DDI; vazio = sem', () => {
    expect(
      financeClientProfileSchema.parse({
        clientUlid: ULID,
        contactName: ' Ana ',
        contactEmail: ' Financeiro@Padaria.com.br ',
        contactPhone: '(81) 99412-3340',
        remindersEnabled: 'on',
      }),
    ).toEqual({
      clientUlid: ULID,
      contactName: 'Ana',
      contactEmail: 'financeiro@padaria.com.br',
      contactPhone: '5581994123340',
      remindersEnabled: true,
      receiptEmailEnabled: false,
    });
    expect(
      financeClientProfileSchema.parse({ clientUlid: ULID, contactEmail: '', contactPhone: '' }),
    ).toMatchObject({ contactEmail: null, contactPhone: null });
    expect(
      issue(financeClientProfileSchema, { clientUlid: ULID, contactEmail: 'sem-arroba' })?.path,
    ).toBe('contactEmail');
  });
});

describe('título e parcelas', () => {
  const receivable = {
    direction: 'receivable',
    clientUlid: ULID,
    categoryUlid: ULID2,
    description: 'Gestão de redes — jan/2027',
    amount: '1.500,00',
    competence: '2027-01',
    firstDueOn: '2027-01-10',
    clientVisible: 'on',
  };

  it('a receber de uma parcela: centavos, competência no dia 1, padrões', () => {
    expect(financeEntryCreateSchema.parse(receivable)).toMatchObject({
      amount: 150_000,
      competence: '2027-01-01',
      firstDueOn: '2027-01-10',
      installments: 1,
      downPaymentPercent: 0,
      interval: 'monthly',
      clientVisible: true,
      accountUlid: null,
      boletoUrl: null,
      boletoLine: null,
      paymentMethod: null,
    });
  });

  it('a receber sem cliente não vale; a pagar sem cliente vale e nunca vai ao portal', () => {
    expect(issue(financeEntryCreateSchema, { ...receivable, clientUlid: '' })).toEqual({
      path: 'clientUlid',
      message: FINANCE_MESSAGES.clientRequired,
    });
    expect(
      financeEntryCreateSchema.parse({ ...receivable, direction: 'payable', clientUlid: '' }),
    ).toMatchObject({ clientUlid: null, clientVisible: false });
  });

  it('valor e competência inválidos dizem como digitar', () => {
    expect(issue(financeEntryCreateSchema, { ...receivable, amount: '12.5' })?.message).toBe(
      MONEY_MESSAGES.invalid('12.5'),
    );
    expect(issue(financeEntryCreateSchema, { ...receivable, amount: '0' })?.message).toBe(
      FINANCE_MESSAGES.amountZero,
    );
    expect(
      issue(financeEntryCreateSchema, { ...receivable, amount: '10.000.000,00' })?.message,
    ).toBe(FINANCE_MESSAGES.amountTooHigh);
    expect(issue(financeEntryCreateSchema, { ...receivable, competence: '2027-1' })?.message).toBe(
      FINANCE_MESSAGES.invalidMonth,
    );
    expect(
      issue(financeEntryCreateSchema, { ...receivable, description: 'x'.repeat(141) })?.message,
    ).toBe(FINANCE_MESSAGES.descriptionTooLong);
  });

  it('parcelas: de 1 a 36, sinal de 100% só com uma, boleto só depois', () => {
    expect(
      financeEntryCreateSchema.parse({
        ...receivable,
        installments: '3',
        downPaymentPercent: '30',
        interval: 'every_15_days',
      }),
    ).toMatchObject({ installments: 3, downPaymentPercent: 3000, interval: 'every_15_days' });
    expect(issue(financeEntryCreateSchema, { ...receivable, installments: '37' })?.message).toBe(
      FINANCE_MESSAGES.installmentsRange,
    );
    expect(
      issue(financeEntryCreateSchema, {
        ...receivable,
        installments: '3',
        downPaymentPercent: '100',
      }),
    ).toEqual({ path: 'installments', message: FINANCE_MESSAGES.downPaymentFull });
    expect(
      issue(financeEntryCreateSchema, {
        ...receivable,
        installments: '2',
        boletoUrl: 'https://www.bb.com.br/x',
      }),
    ).toEqual({ path: 'boletoUrl', message: FINANCE_MESSAGES.boletoWithInstallments });
  });

  it('boleto: só https e linha com 47 ou 48 números', () => {
    expect(
      issue(financeEntryCreateSchema, { ...receivable, boletoUrl: 'http://bb.com.br/x' })?.message,
    ).toBe(FINANCE_MESSAGES.boletoUrlInvalid);
    expect(
      financeEntryCreateSchema.parse({
        ...receivable,
        boletoLine: '23793.38128 60000.000003 00000.000400 1 84340000012345',
      }).boletoLine,
    ).toBe('23793381286000000000300000000400184340000012345');
    expect(issue(financeEntryCreateSchema, { ...receivable, boletoLine: '123' })?.message).toBe(
      FINANCE_MESSAGES.boletoLineInvalid,
    );
  });

  it('editar exige a versão; cancelar exige motivo', () => {
    expect(
      issue(financeEntryUpdateSchema, {
        entryUlid: ULID,
        categoryUlid: ULID2,
        description: 'x',
        amount: '1,00',
        competence: '2027-01',
        dueOn: '2027-01-10',
      })?.message,
    ).toBe(FINANCE_MESSAGES.staleForm);
    expect(
      issue(financeEntryCancelSchema, { entryUlid: ULID, lockVersion: '0', reason: 'ab' })?.message,
    ).toBe(FINANCE_MESSAGES.reasonRequired);
    expect(
      financeEntryCancelSchema.parse({ entryUlid: ULID, lockVersion: '2', reason: ' Erro ' }),
    ).toEqual({ entryUlid: ULID, lockVersion: 2, reason: 'Erro' });
  });
});

describe('recebimento', () => {
  const payment = {
    entryUlid: ULID,
    idempotencyKey: '3F2B8C1E-7A4D-4E6B-9C0D-1A2B3C4D5E6F',
    expectedPaidCents: '0',
    cash: '1.000,00',
    paidOn: '2027-01-10',
    accountUlid: ULID2,
    method: 'pix',
  };

  it('chave de idempotência em minúsculas; juros e desconto vazios = 0', () => {
    expect(financePaymentSchema.parse(payment)).toEqual({
      entryUlid: ULID,
      idempotencyKey: '3f2b8c1e-7a4d-4e6b-9c0d-1a2b3c4d5e6f',
      expectedPaidCents: 0,
      cash: 100_000,
      charges: 0,
      discount: 0,
      paidOn: '2027-01-10',
      accountUlid: ULID2,
      method: 'pix',
      note: null,
    });
    expect(financePaymentSchema.parse({ ...payment, charges: '15,00' }).charges).toBe(1500);
  });

  it('chave torta, forma desconhecida e conta ausente são recusadas', () => {
    expect(issue(financePaymentSchema, { ...payment, idempotencyKey: 'abc' })?.message).toBe(
      FINANCE_MESSAGES.staleForm,
    );
    expect(issue(financePaymentSchema, { ...payment, method: 'cheque' })?.message).toBe(
      FINANCE_MESSAGES.invalidChoice,
    );
    expect(issue(financePaymentSchema, { ...payment, accountUlid: '' })?.message).toBe(
      FINANCE_MESSAGES.accountRequired,
    );
  });
});

describe('nota fiscal', () => {
  it('títulos sem repetir e em maiúsculas; pelo menos um', () => {
    expect(
      financeInvoiceSchema.parse({
        clientUlid: ULID,
        number: ' 123 ',
        issuedOn: '2027-01-15',
        amount: '1.500,00',
        accessKey: ' 2611 0012 ab ',
        entryUlids: [ULID.toLowerCase(), ULID, ULID2],
        visibleToClient: 'on',
      }),
    ).toMatchObject({
      number: '123',
      amount: 150_000,
      accessKey: '26110012AB',
      entryUlids: [ULID, ULID2],
      visibleToClient: true,
      verificationUrl: null,
    });
    expect(
      issue(financeInvoiceSchema, {
        clientUlid: ULID,
        number: '1',
        issuedOn: '2027-01-15',
        amount: '1,00',
      })?.message,
    ).toBe(FINANCE_MESSAGES.invoiceEntriesRequired);
  });
});

describe('fee mensal', () => {
  const fee = {
    clientUlid: ULID,
    description: 'Gestão de redes',
    amount: '3.000,00',
    categoryUlid: ULID2,
    dueDay: '10',
    dueMonthOffset: '0',
    startsOn: '2027-01',
  };

  it('padrões: sem reajuste, Pix, 2 meses à frente', () => {
    expect(financeRecurrenceCreateSchema.parse(fee)).toMatchObject({
      amount: 300_000,
      dueDay: 10,
      dueMonthOffset: 0,
      startsOn: '2027-01-01',
      endsOn: null,
      adjustmentIndex: 'none',
      adjustmentMonth: null,
      paymentMethod: 'pix',
      monthsAhead: 2,
    });
  });

  it('último mês antes do primeiro, índice sem mês e faixas erradas são recusados', () => {
    expect(issue(financeRecurrenceCreateSchema, { ...fee, endsOn: '2026-12' })).toEqual({
      path: 'endsOn',
      message: FINANCE_MESSAGES.recurrenceEndBeforeStart,
    });
    expect(issue(financeRecurrenceCreateSchema, { ...fee, adjustmentIndex: 'ipca' })).toEqual({
      path: 'adjustmentMonth',
      message: FINANCE_MESSAGES.adjustmentMonthRequired,
    });
    expect(
      financeRecurrenceCreateSchema.parse({ ...fee, adjustmentIndex: 'none', adjustmentMonth: '3' })
        .adjustmentMonth,
    ).toBeNull();
    expect(issue(financeRecurrenceCreateSchema, { ...fee, monthsAhead: '7' })?.path).toBe(
      'monthsAhead',
    );
    expect(issue(financeRecurrenceCreateSchema, { ...fee, dueDay: '0' })?.message).toBe(
      FINANCE_MESSAGES.dayRange,
    );
    expect(financeRecurrenceCreateSchema.parse({ ...fee, dueDay: '31' }).dueDay).toBe(31);
  });

  it('reajuste por percentual ou por valor novo', () => {
    const base = { recurrenceUlid: ULID, lockVersion: '1', validFrom: '2027-03' };
    expect(financeRecurrenceAdjustSchema.parse({ ...base, percent: '4,62' })).toEqual({
      recurrenceUlid: ULID,
      lockVersion: 1,
      mode: 'percent',
      percentBps: 462,
      newAmountCents: null,
      validFrom: '2027-03-01',
    });
    expect(
      financeRecurrenceAdjustSchema.parse({
        ...base,
        adjustmentMode: 'amount',
        newAmount: '3.200,00',
      }),
    ).toMatchObject({ mode: 'amount', percentBps: null, newAmountCents: 320_000 });
    expect(issue(financeRecurrenceAdjustSchema, base)).toEqual({
      path: 'percent',
      message: FINANCE_MESSAGES.adjustmentRequired,
    });
    expect(
      issue(financeRecurrenceAdjustSchema, {
        ...base,
        adjustmentMode: 'amount',
        newAmount: '12.5',
      }),
    ).toEqual({ path: 'newAmount', message: MONEY_MESSAGES.invalid('12.5') });
  });
});

describe('cobrança e exportação', () => {
  it('pausa sem prazo e recado opcional do "Já paguei"', () => {
    expect(financePauseRemindersSchema.parse({ entryUlid: ULID, until: '' })).toEqual({
      entryUlid: ULID,
      until: null,
    });
    expect(financePayerNoticeSchema.parse({})).toEqual({ message: null });
    expect(issue(financePayerNoticeSchema, { message: 'x'.repeat(501) })?.path).toBe('message');
  });

  it('exportação: período de até 5 anos, início antes do fim, tipo conhecido', () => {
    expect(
      financeExportQuerySchema.parse({ de: '2027-01-01', ate: '2027-12-31', tipo: 'movimentos' }),
    ).toEqual({ de: '2027-01-01', ate: '2027-12-31', tipo: 'movimentos' });
    expect(
      issue(financeExportQuerySchema, { de: '2027-02-01', ate: '2027-01-01', tipo: 'titulos' })
        ?.message,
    ).toBe(FINANCE_MESSAGES.exportRange);
    expect(
      issue(financeExportQuerySchema, { de: '2020-01-01', ate: '2027-01-01', tipo: 'titulos' })
        ?.message,
    ).toBe(FINANCE_MESSAGES.exportRange);
    expect(
      issue(financeExportQuerySchema, { de: '2027-01-01', ate: '2027-01-02', tipo: 'xlsx' })?.path,
    ).toBe('tipo');
  });
});
