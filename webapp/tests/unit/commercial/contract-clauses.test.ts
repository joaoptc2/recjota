import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildContractClauses,
  CONTRACT_TEMPLATE_VERSION,
  type ContractClauseContext,
  ESIGN_CLAUSE_NUMBER,
} from '@/shared/rules/commercial/contract-clauses';
import {
  type AcceptedItem,
  type ContractDefaultsInput,
  type ContractTerms,
  defaultContractTerms,
} from '@/shared/rules/commercial/contract-terms';
import { emptyParty } from '@/shared/rules/commercial/party';

/** Cláusulas do `contrato-v1` (ESPEC-FASES-2-4, G.5.5 e G.10): ordem fixa e textos proibidos. */

const settings: ContractDefaultsInput['settings'] = {
  lateFeeBpsPj: 200,
  interestMonthlyBpsPj: 100,
  correctionIndex: 'IPCA',
  incidentNoticeBusinessDays: 2,
  suboperators: null,
  forumCityUf: 'Recife/PE',
};

const projectItem: AcceptedItem = {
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
};

const monthlyItem: AcceptedItem = {
  name: 'Pacote mensal de social',
  description: '12 peças por mês.',
  unit: 'peca',
  quantityMilli: 12_000,
  unitPriceCents: 25_000,
  lineTotalCents: 300_000,
  billing: 'monthly',
  months: 6,
  includedRevisionRounds: 2,
  deliveryBusinessDays: 5,
  license: null,
};

function context(overrides: Partial<ContractClauseContext> = {}): ContractClauseContext {
  return {
    contratante: {
      ...emptyParty('cnpj'),
      name: 'Clínica Sorriso Ltda',
      tradeName: 'Clínica Sorriso',
      document: '11222333000181',
      cityUf: 'Recife/PE',
      address: 'Rua da Aurora, 100',
      email: 'ana@clinica.com.br',
      representativeName: 'Ana Souza',
      representativeRole: 'sócia',
    },
    contratada: {
      legalName: 'RecJota Produções Ltda',
      tradeName: 'RecJota',
      document: '12345678000195',
      address: 'Av. Boa Viagem, 1000',
      cityUf: 'Recife/PE',
      email: 'contato@recjota.com.br',
      phone: null,
      website: null,
      signerName: 'João Silva',
      signerTitle: 'sócio-administrador',
    },
    quoteNumber: '2026/113',
    quoteVersion: 2,
    totalOnceCents: 500_000,
    totalMonthlyCents: 0,
    monthlyDueDay: null,
    installments: [
      {
        label: 'Sinal',
        amountCents: 250_000,
        dueKind: 'on_acceptance',
        dueDays: null,
        dueDate: null,
        milestoneLabel: null,
        methodHint: 'pix',
      },
      {
        label: 'Saldo',
        amountCents: 250_000,
        dueKind: 'on_delivery',
        dueDays: null,
        dueDate: null,
        milestoneLabel: 'entrega final',
        methodHint: 'pix',
      },
    ],
    specialConditions: null,
    ...overrides,
  };
}

function pjTerms(items: readonly AcceptedItem[] = [projectItem]): ContractTerms {
  return defaultContractTerms({
    contratanteKind: 'cnpj',
    items,
    installmentKinds: ['sinal', 'saldo'],
    settings,
  });
}

function pfTerms(items: readonly AcceptedItem[] = [projectItem]): ContractTerms {
  return defaultContractTerms({
    contratanteKind: 'cpf',
    items,
    installmentKinds: ['sinal', 'saldo'],
    settings,
  });
}

function pfContext(): ContractClauseContext {
  return context({
    contratante: {
      ...emptyParty('cpf'),
      name: 'Maria Lima',
      document: '52998224725',
      cityUf: 'Olinda/PE',
    },
  });
}

/** `formatBrl` usa espaço sem quebra entre "R$" e o valor. */
function plain(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

const EXPECTED_TITLES = [
  'Partes e objeto',
  'Escopo dos serviços',
  'Prazos',
  'Revisões e aprovação das peças',
  'Publicidade médica',
  'Direitos de uso das obras',
  'Proteção de dados pessoais',
  'Preço e pagamento',
  'Atraso no pagamento',
  'Sinal',
  'Direito de arrependimento',
  'Vigência e renovação',
  'Encerramento',
  'Condições especiais',
  'Assinatura eletrônica',
  'Foro',
];

/** Combinações que o editor pode produzir: PF/PJ, licença/cessão, mensal/projeto, sinais. */
function combinations(): Array<{
  name: string;
  terms: ContractTerms;
  context: ContractClauseContext;
}> {
  const out: Array<{ name: string; terms: ContractTerms; context: ContractClauseContext }> = [];
  for (const kind of ['cnpj', 'cpf'] as const) {
    for (const items of [[projectItem], [monthlyItem], [projectItem, monthlyItem]]) {
      for (const licenseKind of ['licenca', 'cessao'] as const) {
        for (const deposit of ['confirmatorias', 'penitenciais', 'sem_sinal'] as const) {
          const terms = kind === 'cnpj' ? pjTerms(items) : pfTerms(items);
          terms.license.kind = licenseKind;
          terms.deposit.kind = deposit;
          if (items.some((item) => item.billing === 'monthly')) {
            terms.term = { kind: 'meses', months: 6, fidelityMonths: 3, autoRenew: true };
            terms.termination = { noticeDays: 30, penaltyKind: 'mensalidades', penaltyValue: 1 };
          }
          out.push({
            name: `${kind}/${items.length}/${licenseKind}/${deposit}`,
            terms,
            context: kind === 'cnpj' ? context() : pfContext(),
          });
        }
      }
    }
  }
  return out;
}

describe('buildContractClauses', () => {
  it('modelo contrato-v1: 16 cláusulas numeradas, na ordem fixa, em todas as combinações', () => {
    expect(CONTRACT_TEMPLATE_VERSION).toBe('contrato-v1');
    for (const combo of combinations()) {
      const clauses = buildContractClauses(combo.terms, combo.context);
      expect(
        clauses.map((clause) => clause.n),
        combo.name,
      ).toEqual(Array.from({ length: 16 }, (_, index) => index + 1));
      expect(
        clauses.map((clause) => clause.title),
        combo.name,
      ).toEqual(EXPECTED_TITLES);
      for (const clause of clauses) {
        expect(clause.text.trim().length, `${combo.name} ${clause.n}`).toBeGreaterThan(20);
      }
    }
  });

  it('a cláusula 15 é a do meio eletrônico e cita a MP 2.200-2/2001, art. 10, §2º', () => {
    const clauses = buildContractClauses(pjTerms(), context());
    const esign = clauses[ESIGN_CLAUSE_NUMBER - 1];
    expect(ESIGN_CLAUSE_NUMBER).toBe(15);
    expect(esign?.n).toBe(15);
    expect(esign?.title).toBe('Assinatura eletrônica');
    expect(esign?.text).toContain('art. 10, §2º, da Medida Provisória nº 2.200-2/2001');
    expect(esign?.text).toContain('código enviado ao seu e-mail');
  });

  it('nenhuma combinação promete cartório, título executivo, Lei 14.063 nem textos abusivos', () => {
    const forbidden = [
      /cart[óo]rio/i,
      /14\.063/,
      /t[íi]tulo executivo/i,
      /imposs[íi]vel de contestar/i,
      /n[ãa]o reembols[áa]vel/i,
      /todos os direitos para sempre/i,
      /irrevog[áa]vel e irretrat[áa]vel/i,
    ];
    for (const combo of combinations()) {
      const text = buildContractClauses(combo.terms, combo.context)
        .map((clause) => `${clause.title}\n${clause.text}`)
        .join('\n');
      for (const pattern of forbidden) {
        expect(text, `${combo.name} ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it('é determinístico: os mesmos termos dão o mesmo texto', () => {
    const a = JSON.stringify(buildContractClauses(pjTerms(), context()));
    const b = JSON.stringify(buildContractClauses(pjTerms(), context()));
    expect(a).toBe(b);
  });

  it('partes: contratada sem CNPJ (não chega a sair, o envio bloqueia) não imprime "CNPJ " vazio', () => {
    const base = context();
    const [parties] = buildContractClauses(pjTerms(), {
      ...base,
      contratada: { ...base.contratada, document: '' },
    });
    expect(parties?.text).toContain('CONTRATADA: RecJota Produções Ltda, com sede em');
    expect(parties?.text?.split('\n')[0]).not.toContain('CNPJ');
  });

  it('partes: contratada com CNPJ e representante; contratante PJ com representante', () => {
    const [parties] = buildContractClauses(pjTerms(), context());
    expect(parties?.text).toContain('CONTRATADA: RecJota Produções Ltda, CNPJ 12.345.678/0001-95');
    expect(parties?.text).toContain('neste ato representada por João Silva, sócio-administrador');
    expect(parties?.text).toContain('CONTRATANTE: Clínica Sorriso Ltda, CNPJ 11.222.333/0001-81');
    expect(parties?.text).toContain('representada por Ana Souza, sócia');
    expect(parties?.text).toContain('orçamento 2026/113, versão 2');
  });

  it('pessoa física: arrependimento de 7 dias (CDC 49) e foro do domicílio (CDC 101, I)', () => {
    const clauses = buildContractClauses(pfTerms(), pfContext());
    expect(clauses[0]?.text).toContain('CONTRATANTE: Maria Lima, CPF 529.982.247-25');
    expect(clauses[10]?.text).toContain('7 dias');
    expect(clauses[10]?.text).toContain('art. 49');
    expect(clauses[15]?.text).toContain('art. 101, I');
    expect(clauses[8]?.text).toContain('multa de 2%');
    expect(clauses[8]?.text).toContain('taxa legal');
  });

  it('pessoa jurídica: sem arrependimento e sem a ressalva do foro do consumidor', () => {
    const clauses = buildContractClauses(pjTerms(), context());
    expect(clauses[10]?.text).toContain('não se aplica o direito de arrependimento');
    expect(clauses[15]?.text).toBe(
      'Fica eleito o foro da comarca de Recife/PE para resolver questões deste contrato.',
    );
    expect(clauses[8]?.text).toContain('juros de 1% ao mês');
  });

  it('atraso: nunca autoriza bloquear contas; retenção de entregas só se marcada', () => {
    const terms = pjTerms();
    expect(buildContractClauses(terms, context())[8]?.text).toContain(
      'não autoriza a contratada a bloquear o acesso',
    );
    expect(buildContractClauses(terms, context())[8]?.text).not.toContain(
      'suspender novas entregas',
    );
    terms.retainDeliverablesOnDefault = true;
    expect(buildContractClauses(terms, context())[8]?.text).toContain('suspender novas entregas');
  });

  it('direitos: cessão limita-se aos usos descritos (Lei 9.610, arts. 49 e 50)', () => {
    const licence = buildContractClauses(pjTerms(), context())[5]?.text ?? '';
    expect(licence).toContain('Licença de uso não exclusiva');
    expect(licence).not.toContain('arts. 49 e 50');
    const terms = pjTerms();
    terms.license.kind = 'cessao';
    const cession = buildContractClauses(terms, context())[5]?.text ?? '';
    expect(cession).toContain('Cessão não exclusiva dos direitos patrimoniais');
    expect(cession).toContain('arts. 49 e 50');
  });

  it('sinal: confirmatórias, penitenciais ou sem sinal', () => {
    const terms = pjTerms();
    expect(buildContractClauses(terms, context())[9]?.text).toContain('arras confirmatórias');
    terms.deposit.kind = 'penitenciais';
    expect(buildContractClauses(terms, context())[9]?.text).toContain('arras penitenciais');
    terms.deposit.kind = 'sem_sinal';
    expect(buildContractClauses(terms, context())[9]?.text).toBe('Não há sinal neste contrato.');
  });

  it('preço e plano: parcelas com vencimento e forma; fee mensal com dia', () => {
    const price = plain(buildContractClauses(pjTerms(), context())[7]?.text ?? '');
    expect(price).toContain('o contratante paga R$ 5.000,00');
    expect(price).toContain('- Sinal: R$ 2.500,00, no aceite, por Pix.');
    expect(price).toContain('- Saldo: R$ 2.500,00, na entrega final, por Pix.');
    const monthly = plain(
      buildContractClauses(
        pjTerms([monthlyItem]),
        context({
          totalOnceCents: 0,
          totalMonthlyCents: 300_000,
          monthlyDueDay: 10,
          installments: [],
        }),
      )[7]?.text ?? '',
    );
    expect(monthly).toContain('R$ 3.000,00 por mês (fee mensal), com vencimento todo dia 10');
  });

  it('vigência: projeto ou meses com fidelidade e renovação', () => {
    expect(buildContractClauses(pjTerms(), context())[11]?.text).toBe(
      'Este contrato vale da assinatura até a conclusão das entregas e dos pagamentos.',
    );
    const terms = pjTerms([monthlyItem]);
    terms.term = { kind: 'meses', months: 6, fidelityMonths: 3, autoRenew: true };
    const text = buildContractClauses(terms, context())[11]?.text ?? '';
    expect(text).toContain('vale por 6 meses');
    expect(text).toContain('fidelidade de 3 meses');
    expect(text).toContain('Renova-se automaticamente');
  });

  it('condições especiais: texto livre ou a frase padrão', () => {
    expect(buildContractClauses(pjTerms(), context())[13]?.text).toBe(
      'Não há condições especiais além das previstas neste contrato.',
    );
    expect(
      buildContractClauses(
        pjTerms(),
        context({ specialConditions: '  Captação aos sábados.  ' }),
      )[13]?.text,
    ).toBe('Captação aos sábados.');
  });
});

describe('pacote de fotos no contrato (ESPEC-FASE-5, G5-D6; trilha G1)', () => {
  const photoPackageItem: AcceptedItem = {
    ...projectItem,
    name: 'Pacote Essencial',
    unit: 'pacote_fotos',
    billing: 'once',
    photosIncluded: 25,
    extraPhotoCents: 6_000,
  };

  it('sem item "Pacote de fotos" os termos não ganham `photoPackage` e as cláusulas não mudam', () => {
    const terms = pjTerms();
    expect(terms).not.toHaveProperty('photoPackage');
    const text = buildContractClauses(terms, context())
      .map((clause) => clause.text)
      .join('\n');
    expect(text).not.toContain('pacote de fotos');
  });

  it('com o item, `photoPackage` copia nome, fotos e extra, e o escopo cita o pacote', () => {
    const terms = pjTerms([projectItem, photoPackageItem]);
    expect(terms.photoPackage).toEqual({
      name: 'Pacote Essencial',
      photosIncluded: 25,
      extraPhotoCents: 6_000,
    });
    const scope = buildContractClauses(terms, context()).find(
      (clause) => clause.title === 'Escopo dos serviços',
    );
    expect(scope?.text.replaceAll('\u00a0', ' ')).toContain(
      'O pacote de fotos "Pacote Essencial" inclui 25 fotos tratadas; cada foto extra custa R$ 60,00.',
    );
    const noExtra = pjTerms([{ ...photoPackageItem, extraPhotoCents: null }]);
    expect(noExtra.photoPackage?.extraPhotoCents).toBeNull();
  });
});

describe('o texto do contrato não muda com o CNPJ como padrão (ESPEC-FASE-5, D-D5; regressão)', () => {
  /** sha256 do JSON das cláusulas de um caso fixo, medido antes da trilha D2 (27/12/2026). */
  const PJ_CLAUSES_SHA256 = '2e71eff69e7bb286bb3ead764f96d7100483e2b5c418b4ef2d39036e3d52cda4';
  const PF_CLAUSES_SHA256 = '1559ee7826e64c67ceb88860c3e9253455995f1692be844af7bb582b940361c4';

  function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
  }

  it('o modelo continua contrato-v1', () => {
    expect(CONTRACT_TEMPLATE_VERSION).toBe('contrato-v1');
  });

  it('as cláusulas PJ e PF de um caso fixo saem iguais às de antes (mesmo hash)', () => {
    expect(sha256(JSON.stringify(buildContractClauses(pjTerms(), context())))).toBe(
      PJ_CLAUSES_SHA256,
    );
    expect(sha256(JSON.stringify(buildContractClauses(pfTerms(), pfContext())))).toBe(
      PF_CLAUSES_SHA256,
    );
  });
});
