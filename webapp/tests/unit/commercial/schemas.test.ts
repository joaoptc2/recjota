import { describe, expect, it } from 'vitest';
import { BR_DOCUMENT_MESSAGES } from '@/shared/rules/br-document';
import {
  acceptanceCodeRequestSchema,
  COMMERCIAL_SCHEMA_MESSAGES,
  commercialSettingsSchema,
  contractSignerInputSchema,
  createQuoteSchema,
  defaultConditionsSchema,
  otpConfirmSchema,
  saveQuoteDraftSchema,
  sendContractSchema,
  sendQuoteSchema,
  verificationCodeSchema,
} from '@/shared/schemas/commercial';

/** Entradas do comercial (ESPEC-FASES-2-4, G.5): conversões e mensagens de G.2. */

const M = COMMERCIAL_SCHEMA_MESSAGES;

function messages(result: { success: boolean; error?: { issues: Array<{ message: string }> } }) {
  return result.success ? [] : (result.error?.issues ?? []).map((issue) => issue.message);
}

const SHA = 'a'.repeat(64);

function draft(overrides: Record<string, unknown> = {}) {
  return {
    quoteUlid: '01JZ0000000000000000000000',
    versionUlid: '01JZ0000000000000000000001',
    lockVersion: '3',
    title: '  Proposta de conteúdo mensal  ',
    subtitle: '',
    contratante: {
      kind: 'cnpj',
      name: 'Clínica Sorriso Ltda',
      document: '11.222.333/0001-81',
      email: ' ANA@Clinica.com.br ',
      phone: '(81) 99999-0000',
    },
    items: [
      {
        name: 'Diária de foto',
        description: 'Até 8 horas.',
        unit: 'diaria',
        quantity: '1,5',
        unitPrice: '2.500,00',
        billing: 'once',
        months: '',
        includedRevisionRounds: '2',
        deliveryBusinessDays: '10',
      },
    ],
    discount: { kind: 'percent', percent: '4,62' },
    installments: [
      {
        label: 'Sinal',
        kind: 'sinal',
        amount: '1.875,00',
        dueKind: 'on_acceptance',
        dueDays: '5',
        dueDate: '2026-12-30',
        milestoneLabel: 'entrega',
        methodHint: 'pix',
      },
      {
        label: 'Saldo',
        kind: 'saldo',
        amount: '1.875,00',
        dueKind: 'on_delivery',
        dueDays: '',
        dueDate: '',
        milestoneLabel: 'entrega final',
        methodHint: 'pix',
      },
    ],
    monthlyDueDay: '',
    conditions: [{ key: 'pagamento', title: 'Pagamento', body: 'Multa de 2% e juros de 1%.' }],
    validDays: '15',
    contractRequired: 'on',
    estimatedTaxesBps: '',
    ...overrides,
  };
}

describe('saveQuoteDraftSchema', () => {
  it('converte dinheiro, quantidade, percentual e documento; limpa o que não é do vencimento', () => {
    const result = saveQuoteDraftSchema.safeParse(draft());
    expect(result.success).toBe(true);
    if (!result.success) return;
    const data = result.data;
    expect(data.lockVersion).toBe(3);
    expect(data.title).toBe('Proposta de conteúdo mensal');
    expect(data.subtitle).toBeNull();
    expect(data.contratante.document).toBe('11222333000181');
    expect(data.contratante.email).toBe('ana@clinica.com.br');
    expect(data.contratante.phone).toBe('81999990000');
    expect(data.items[0]?.quantity).toBe(1500);
    expect(data.items[0]?.unitPrice).toBe(250_000);
    expect(data.items[0]?.months).toBeNull();
    expect(data.items[0]?.includedRevisionRounds).toBe(2);
    expect(data.discount).toEqual({ kind: 'percent', percent: 462 });
    // "No aceite": dias, data e entrega somem (o CHECK do banco exige só o campo do tipo).
    expect(data.installments[0]).toMatchObject({
      amount: 187_500,
      dueKind: 'on_acceptance',
      dueDays: null,
      dueDate: null,
      milestoneLabel: null,
    });
    expect(data.installments[1]?.milestoneLabel).toBe('entrega final');
    expect(data.contractRequired).toBe(true);
    expect(data.validDays).toBe(15);
    expect(data.estimatedTaxesBps).toBeNull();
  });

  it('quantidade vinda de JSON como número também vale', () => {
    const base = draft();
    const result = saveQuoteDraftSchema.safeParse({
      ...base,
      items: [{ ...base.items[0], quantity: 2.5 }],
    });
    expect(result.success && result.data.items[0]?.quantity).toBe(2500);
  });

  it('parcela: valor zero, dias, data e entrega faltando dão a mensagem certa', () => {
    const base = draft();
    const installment = base.installments[1] as Record<string, unknown>;
    const result = saveQuoteDraftSchema.safeParse({
      ...base,
      installments: [
        { ...installment, amount: '0,00', dueKind: 'days_after_acceptance', dueDays: '' },
        { ...installment, dueKind: 'fixed_date', dueDate: '' },
        { ...installment, dueKind: 'on_delivery', milestoneLabel: '' },
      ],
    });
    expect(messages(result)).toEqual([
      M.installmentAmountZero,
      M.dueDaysRequired,
      M.dueDateRequired,
      M.milestoneRequired,
    ]);
  });

  it('percentual com ponto é recusado; dia do fee fora de 1–28 é recusado', () => {
    expect(
      saveQuoteDraftSchema.safeParse(draft({ discount: { kind: 'percent', percent: '4.62' } }))
        .success,
    ).toBe(false);
    expect(messages(saveQuoteDraftSchema.safeParse(draft({ monthlyDueDay: '29' })))).toEqual([
      'Escolha o dia do mês do fee (1 a 28).',
    ]);
  });

  it('trava otimista ausente ou torta diz que a página ficou velha', () => {
    expect(messages(saveQuoteDraftSchema.safeParse(draft({ lockVersion: 'x' })))).toContain(
      M.stale,
    );
  });

  it('blocos de condições repetidos são recusados', () => {
    const condition = { key: 'pagamento', title: 'Pagamento', body: 'x' };
    expect(
      messages(
        defaultConditionsSchema.safeParse({ conditions: [condition, condition], lockVersion: 0 }),
      ),
    ).toEqual(['Cada bloco de condições aparece uma vez só.']);
  });
});

describe('createQuoteSchema', () => {
  it('exige um cliente ou um contato, não os dois', () => {
    expect(messages(createQuoteSchema.safeParse({ title: 'Proposta' }))).toEqual([M.partyRequired]);
    expect(
      messages(createQuoteSchema.safeParse({ title: 'Proposta', clientUlid: 'a', leadUlid: 'b' })),
    ).toEqual([M.partyBoth]);
    expect(createQuoteSchema.safeParse({ title: 'Proposta', leadUlid: 'b' }).success).toBe(true);
  });
});

describe('sendQuoteSchema', () => {
  const base = { quoteUlid: 'q', versionUlid: 'v', lockVersion: 0 };
  it('1 a 3 destinatários, sem e-mail repetido (comparado em minúsculas)', () => {
    expect(messages(sendQuoteSchema.safeParse({ ...base, recipients: [] }))).toEqual([
      M.recipientsRange,
    ]);
    const ana = { name: 'Ana Souza', email: 'ana@clinica.com.br' };
    expect(
      messages(
        sendQuoteSchema.safeParse({
          ...base,
          recipients: [ana, { ...ana, email: 'ANA@clinica.com.br' }],
        }),
      ),
    ).toEqual(['Cada pessoa aparece uma vez só na lista de envio.']);
    expect(
      sendQuoteSchema.safeParse({
        ...base,
        recipients: [ana, ana, ana, ana].map((r, i) => ({ ...r, email: `p${i}@x.com.br` })),
      }).success,
    ).toBe(false);
  });
});

describe('acceptanceCodeRequestSchema e otpConfirmSchema', () => {
  const valid = {
    name: 'Ana Souza',
    document: '529.982.247-25',
    email: 'ana@clinica.com.br',
    readConfirmed: true,
    esignConfirmed: true,
    contentSha256: SHA,
  };

  it('aceita CPF ou CNPJ válidos e normaliza', () => {
    const result = acceptanceCodeRequestSchema.safeParse(valid);
    expect(result.success && result.data.document).toBe('52998224725');
    expect(
      acceptanceCodeRequestSchema.safeParse({ ...valid, document: '12.ABC.345/01DE-35' }).success,
    ).toBe(true);
  });

  it('as duas caixas são obrigatórias e o hash tem de ser o do documento', () => {
    expect(
      messages(
        acceptanceCodeRequestSchema.safeParse({
          ...valid,
          readConfirmed: false,
          esignConfirmed: undefined,
          contentSha256: 'abc',
        }),
      ),
    ).toEqual([M.readRequired, M.esignRequired, M.hashFormat]);
    expect(
      messages(acceptanceCodeRequestSchema.safeParse({ ...valid, document: '111.111.111-11' })),
    ).toEqual(['Este CPF ou CNPJ não é válido. Confira os números e tente de novo.']);
  });

  it('código de 6 números e desafio em ULID', () => {
    expect(
      otpConfirmSchema.safeParse({ challengeUlid: '01JZ0000000000000000000000', code: ' 123456 ' })
        .success,
    ).toBe(true);
    expect(
      messages(
        otpConfirmSchema.safeParse({ challengeUlid: '01JZ0000000000000000000000', code: '12345' }),
      ),
    ).toEqual([M.codeFormat]);
    expect(otpConfirmSchema.safeParse({ challengeUlid: 'x', code: '123456' }).success).toBe(false);
  });
});

describe('contrato', () => {
  it('signatário assina com CPF; CNPJ é recusado', () => {
    const signer = { name: 'Ana Souza', document: '529.982.247-25', email: 'ana@x.com.br' };
    expect(contractSignerInputSchema.safeParse(signer).success).toBe(true);
    expect(
      contractSignerInputSchema.safeParse({ ...signer, document: '11.222.333/0001-81' }).success,
    ).toBe(false);
  });

  it('envio exige a confirmação da cessão dos autores', () => {
    expect(
      sendContractSchema.safeParse({ contractUlid: 'c', versionUlid: 'v', lockVersion: 1 }).success,
    ).toBe(false);
    expect(
      sendContractSchema.safeParse({
        contractUlid: 'c',
        versionUlid: 'v',
        lockVersion: 1,
        authorRightsAttested: true,
      }).success,
    ).toBe(true);
  });

  it('código de verificação: 16 caracteres Crockford, com ou sem hífens (I/L → 1, O → 0)', () => {
    expect(verificationCodeSchema.parse(' 7k2m-9pqr-x4ta-bc3d ')).toBe('7K2M9PQRX4TABC3D');
    expect(verificationCodeSchema.parse('7K2M-9PQR-X4TA-BC3I')).toBe('7K2M9PQRX4TABC31');
    expect(verificationCodeSchema.parse('OK2M-9PQR-X4TA-BC3L')).toBe('0K2M9PQRX4TABC31');
    expect(verificationCodeSchema.safeParse('7K2M-9PQR-X4TA-BC3U').success).toBe(false);
    expect(verificationCodeSchema.safeParse('7K2M').success).toBe(false);
  });
});

describe('commercialSettingsSchema', () => {
  const settings = {
    legalName: 'RecJota Produções Ltda',
    document: '12.345.678/0001-95',
    forumCityUf: 'Recife/PE',
    quoteValidityDays: '15',
    signatureDeadlineDays: '30',
    lateFeeBpsPj: '2',
    interestMonthlyBpsPj: '1',
    correctionIndex: 'IPCA',
    incidentNoticeBusinessDays: '2',
    signerUserUlid: '',
    lockVersion: '0',
  };

  it('CNPJ da contratada válido sai normalizado; percentuais em pontos-base', () => {
    const result = commercialSettingsSchema.safeParse(settings);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.document).toBe('12345678000195');
      expect(result.data.lateFeeBpsPj).toBe(200);
      expect(result.data.interestMonthlyBpsPj).toBe(100);
      expect(result.data.signerUserUlid).toBeNull();
    }
  });

  it('CNPJ em branco é aceito e grava vazio (o dono cadastra depois; sem ele nada é enviado)', () => {
    for (const blank of ['', '   ', ' ./- ', null, undefined]) {
      const result = commercialSettingsSchema.safeParse({ ...settings, document: blank });
      expect(result.success, String(blank)).toBe(true);
      if (result.success) {
        expect(result.data.document).toBe('');
      }
    }
    const { document: _omitted, ...withoutDocument } = settings;
    const omitted = commercialSettingsSchema.safeParse(withoutDocument);
    expect(omitted.success).toBe(true);
    if (omitted.success) {
      expect(omitted.data.document).toBe('');
    }
  });

  it('preenchido, tem de ser CNPJ válido: o do material da marca (dígito errado) e CPF são recusados com a mensagem do campo', () => {
    for (const document of ['41.882.106/0001-47', '41882106000147', '529.982.247-25', '1234']) {
      const result = commercialSettingsSchema.safeParse({ ...settings, document });
      expect(result.success, document).toBe(false);
      expect(messages(result), document).toEqual([BR_DOCUMENT_MESSAGES.invalidCnpj]);
    }
  });
});
