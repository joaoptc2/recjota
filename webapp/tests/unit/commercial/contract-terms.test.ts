import { describe, expect, it } from 'vitest';
import {
  type AcceptedItem,
  CONTRACT_TERMS_MESSAGES,
  type ContractDefaultsInput,
  defaultContractTerms,
  hasPricedLicenseItem,
  scopeSummaryFromItems,
  validateContractTerms,
} from '@/shared/rules/commercial/contract-terms';
import { defaultLicenseTerms } from '@/shared/rules/commercial/license';

/** Termos do contrato e as regras legais (ESPEC-FASES-2-4, G.5.5 e G.10). */

const settings: ContractDefaultsInput['settings'] = {
  lateFeeBpsPj: 200,
  interestMonthlyBpsPj: 100,
  correctionIndex: 'IPCA',
  incidentNoticeBusinessDays: 2,
  suboperators: null,
  forumCityUf: 'Recife/PE',
};

function item(overrides: Partial<AcceptedItem> = {}): AcceptedItem {
  return {
    name: 'Diária de foto',
    description: 'Até 8 horas, fotógrafo e assistente.',
    unit: 'diaria',
    quantityMilli: 2000,
    unitPriceCents: 250_000,
    lineTotalCents: 500_000,
    billing: 'once',
    months: null,
    includedRevisionRounds: 2,
    deliveryBusinessDays: 10,
    license: null,
    ...overrides,
  };
}

const monthlyPieces = item({
  name: 'Pacote mensal de social',
  description: '12 peças por mês.',
  unit: 'peca',
  quantityMilli: 12_000,
  unitPriceCents: 25_000,
  billing: 'monthly',
  includedRevisionRounds: 2,
  deliveryBusinessDays: 5,
});

describe('defaultContractTerms', () => {
  it('pessoa jurídica: multa e juros das configurações, licença padrão, projeto', () => {
    const terms = defaultContractTerms({
      contratanteKind: 'cnpj',
      items: [item()],
      installmentKinds: ['sinal', 'saldo'],
      settings,
    });
    expect(terms.payment).toEqual({
      lateFeeBps: 200,
      interestMode: 'fixed',
      interestMonthlyBps: 100,
      correctionIndex: 'IPCA',
    });
    expect(terms.consumer.isConsumer).toBe(false);
    expect(terms.license).toEqual(defaultLicenseTerms());
    expect(terms.deposit.kind).toBe('confirmatorias');
    expect(terms.term).toEqual({
      kind: 'projeto',
      months: null,
      fidelityMonths: null,
      autoRenew: false,
    });
    expect(terms.monthly).toBeNull();
    expect(terms.deadlines.deliveryBusinessDays).toBe(10);
    expect(terms.retainDeliverablesOnDefault).toBe(false);
    expect(terms.forum).toEqual({ cityUf: 'Recife/PE', consumerDomicileException: true });
  });

  it('pessoa física: consumidor, multa 2% e juros pela taxa legal', () => {
    const terms = defaultContractTerms({
      contratanteKind: 'cpf',
      items: [item()],
      installmentKinds: [],
      settings: { ...settings, lateFeeBpsPj: 500 },
    });
    expect(terms.payment).toEqual({
      lateFeeBps: 200,
      interestMode: 'legal',
      interestMonthlyBps: null,
      correctionIndex: 'IPCA',
    });
    expect(terms.consumer).toEqual({ isConsumer: true, withdrawalDays: 7, uncheckedReason: null });
    expect(terms.deposit.kind).toBe('sem_sinal');
  });

  it('pacote mensal: 12 meses, peças, rodadas e fotos incluídas (para a galeria)', () => {
    const photos = item({
      name: 'Foto tratada',
      unit: 'foto_tratada',
      quantityMilli: 25_000,
      unitPriceCents: 4000,
      billing: 'once',
    });
    const terms = defaultContractTerms({
      contratanteKind: 'cnpj',
      items: [monthlyPieces, photos],
      installmentKinds: [],
      settings,
    });
    expect(terms.term).toEqual({
      kind: 'meses',
      months: 12,
      fidelityMonths: null,
      autoRenew: false,
    });
    expect(terms.monthly).toEqual({
      piecesPerMonth: 12,
      revisionRoundsPerPiece: 2,
      extraPieceCents: 25_000,
      extraRoundCents: null,
      photosIncluded: 25,
      extraPhotoCents: 4000,
    });
  });

  it('a licença do item "Licença de uso" vai para os termos', () => {
    const license = { ...defaultLicenseTerms(), termMonths: 24, purposes: ['site' as const] };
    const terms = defaultContractTerms({
      contratanteKind: 'cnpj',
      items: [item(), item({ name: 'Licença de uso de imagem', unit: 'licenca_uso', license })],
      installmentKinds: [],
      settings,
    });
    expect(terms.license).toEqual(license);
    expect(terms.license).not.toBe(license);
  });

  it('escopo gerado dos itens', () => {
    expect(scopeSummaryFromItems([item(), monthlyPieces])).toBe(
      '- Diária de foto (2): Até 8 horas, fotógrafo e assistente.\n- Pacote mensal de social (12 por mês): 12 peças por mês.',
    );
  });
});

describe('validateContractTerms', () => {
  const base = () =>
    defaultContractTerms({
      contratanteKind: 'cnpj',
      items: [item()],
      installmentKinds: [],
      settings,
    });

  it('termos padrão de PJ passam sem aviso', () => {
    expect(validateContractTerms(base(), 'cnpj', { items: [item()] })).toMatchObject({
      adjustments: [],
      warnings: [],
      blockers: [],
    });
  });

  it('PF: multa acima de 2% e juros fixos são ajustados com o aviso exato (sem mudar a entrada)', () => {
    const input = base();
    input.payment = {
      lateFeeBps: 1000,
      interestMode: 'fixed',
      interestMonthlyBps: 300,
      correctionIndex: 'IPCA',
    };
    input.consumer.isConsumer = true;
    const result = validateContractTerms(input, 'cpf', { items: [item()] });
    expect(result.terms.payment).toEqual({
      lateFeeBps: 200,
      interestMode: 'legal',
      interestMonthlyBps: null,
      correctionIndex: 'IPCA',
    });
    expect(result.adjustments).toEqual([
      'Contratante pessoa física: a multa por atraso fica em até 2% e os juros seguem a taxa legal (CC, art. 406). Já ajustamos.',
    ]);
    expect(input.payment.lateFeeBps).toBe(1000);
  });

  it('PF: desmarcar consumidor exige justificativa', () => {
    const input = base();
    input.payment = {
      lateFeeBps: 200,
      interestMode: 'legal',
      interestMonthlyBps: null,
      correctionIndex: 'IPCA',
    };
    input.consumer = { isConsumer: false, withdrawalDays: 7, uncheckedReason: null };
    expect(validateContractTerms(input, 'cpf', { items: [item()] }).blockers).toEqual([
      {
        field: 'consumer.uncheckedReason',
        message: CONTRACT_TERMS_MESSAGES.consumerReasonRequired,
      },
    ]);
    input.consumer.uncheckedReason = 'Contrata para a clínica, atividade profissional.';
    expect(validateContractTerms(input, 'cpf', { items: [item()] }).blockers).toEqual([]);
  });

  it('cessão sem item "Licença de uso" precificado ou sem prazo é bloqueada', () => {
    const input = base();
    input.license = { ...input.license, kind: 'cessao', termMonths: 12 };
    expect(validateContractTerms(input, 'cnpj', { items: [item()] }).blockers).toEqual([
      { field: 'license.kind', message: CONTRACT_TERMS_MESSAGES.cessionWithoutItem },
    ]);
    const licenseItem = item({ unit: 'licenca_uso', unitPriceCents: 150_000 });
    expect(hasPricedLicenseItem([licenseItem])).toBe(true);
    expect(validateContractTerms(input, 'cnpj', { items: [item(), licenseItem] }).blockers).toEqual(
      [],
    );
    input.license.termMonths = null;
    expect(validateContractTerms(input, 'cnpj', { items: [licenseItem] }).blockers).toHaveLength(1);
    expect(hasPricedLicenseItem([item({ unit: 'licenca_uso', unitPriceCents: 0 })])).toBe(false);
  });

  it('portfólio com imagem de paciente é bloqueado', () => {
    const input = base();
    input.license.portfolioUse = true;
    input.lgpd.patientImages = true;
    expect(validateContractTerms(input, 'cnpj', { items: [item()] }).blockers).toEqual([
      { field: 'license.portfolioUse', message: CONTRACT_TERMS_MESSAGES.portfolioWithPatients },
    ]);
  });

  it('pacote mensal sem rodadas, sem prazo, juros fixos sem valor e vigência sem meses', () => {
    const input = base();
    input.monthly = null;
    input.deadlines.deliveryBusinessDays = null;
    input.payment.interestMonthlyBps = null;
    input.term = { kind: 'meses', months: null, fidelityMonths: null, autoRenew: false };
    expect(
      validateContractTerms(input, 'cnpj', { items: [monthlyPieces] }).blockers.map((b) => b.field),
    ).toEqual([
      'payment.interestMonthlyBps',
      'monthly.revisionRoundsPerPiece',
      'deadlines.deliveryBusinessDays',
      'term.months',
    ]);
  });

  it('PJ com multa acima de 10% só avisa', () => {
    const input = base();
    input.payment.lateFeeBps = 1500;
    const result = validateContractTerms(input, 'cnpj', { items: [item()] });
    expect(result.warnings).toEqual([CONTRACT_TERMS_MESSAGES.businessLateFeeHigh]);
    expect(result.blockers).toEqual([]);
  });
});

describe('mensagem do prazo por tipo de contratante (ESPEC-FASE-5, D-D5)', () => {
  function withoutDeadline(kind: 'cpf' | 'cnpj') {
    const input = defaultContractTerms({
      contratanteKind: kind,
      items: [item()],
      installmentKinds: [],
      settings,
    });
    input.deadlines.deliveryBusinessDays = null;
    return validateContractTerms(input, kind, { items: [item()] }).blockers.find(
      (blocker) => blocker.field === 'deadlines.deliveryBusinessDays',
    );
  }

  it('pessoa física: o prazo é obrigatório e a mensagem cita o CDC', () => {
    expect(withoutDeadline('cpf')?.message).toBe(CONTRACT_TERMS_MESSAGES.deadlineRequired);
    expect(CONTRACT_TERMS_MESSAGES.deadlineRequired).toContain('CDC, art. 39, XII');
  });

  it('empresa: o prazo continua obrigatório, mas a mensagem não cita o CDC', () => {
    expect(withoutDeadline('cnpj')?.message).toBe(CONTRACT_TERMS_MESSAGES.deadlineRequiredBusiness);
    expect(CONTRACT_TERMS_MESSAGES.deadlineRequiredBusiness).not.toContain('CDC');
    expect(CONTRACT_TERMS_MESSAGES.deadlineRequiredBusiness).toContain(
      'Diga em quantos dias úteis as entregas saem',
    );
  });
});
