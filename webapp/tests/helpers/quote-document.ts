import {
  QUOTE_TEMPLATE_VERSION,
  type QuoteDocumentSnapshot,
} from '@/server/modules/commercial/documents/quote-html';
import { SITE } from '@/shared/site';

/**
 * CNPJ fictício (válido) da contratada nos testes, o mesmo dos exemplos da ESPEC. As configurações
 * nascem sem CNPJ e o dono cadastra o real; nos testes, nunca o número do material da marca (que
 * não fecha o dígito verificador).
 */
export const TEST_CONTRACTOR_CNPJ = '12345678000195';

/**
 * Retrato de orçamento para os testes do documento (C3): o "ORÇAMENTO 2026/112" do wireframe, com
 * um grupo de itens únicos, um item mensal, desconto percentual, duas parcelas e as condições.
 * Puro: não toca banco nem relógio (serve ao teste de unidade e ao do Chromium).
 */
export function quoteDocumentSnapshot(
  overrides: Partial<QuoteDocumentSnapshot> = {},
): QuoteDocumentSnapshot {
  return {
    templateVersion: QUOTE_TEMPLATE_VERSION,
    number: '2026/112',
    version: 1,
    issuedOn: '2026-09-14',
    validUntil: '2026-09-29',
    validDays: 15,
    title: 'Ensaio de lançamento e gestão de Instagram',
    subtitle: 'Clínica Sol · setembro de 2026',
    contratante: {
      kind: 'cnpj',
      name: 'Clínica Sol Ltda.',
      tradeName: 'Clínica Sol',
      document: '11222333000181',
      cityUf: 'Recife/PE',
      address: 'Rua da Aurora, 100',
      email: 'ana@clinica.test',
      phone: null,
      representativeName: 'Ana Souza',
      representativeRole: 'Sócia-administradora',
    },
    contratada: {
      legalName: SITE.legalName,
      tradeName: 'RecJota',
      document: TEST_CONTRACTOR_CNPJ,
      address: null,
      cityUf: 'Recife/PE',
      email: SITE.email,
      phone: SITE.phoneDisplay,
      website: 'recjota.com.br',
      signerName: 'Rafael J.',
      signerTitle: 'Sócio-administrador',
    },
    items: [
      {
        groupLabel: 'Produção',
        name: 'Diária de foto',
        description: 'Até 8 horas, fotógrafo e assistente.\nInclui deslocamento em Recife.',
        unit: 'diaria',
        unitLabel: null,
        quantityMilli: 2000,
        unitPriceCents: 250_000,
        lineTotalCents: 500_000,
        billing: 'once',
        months: null,
      },
      {
        groupLabel: 'Produção',
        name: 'Fotos tratadas',
        description: 'Tratamento de cor e pele.',
        unit: 'foto_tratada',
        unitLabel: null,
        quantityMilli: 40_000,
        unitPriceCents: 3_000,
        lineTotalCents: 120_000,
        billing: 'once',
        months: null,
      },
      {
        groupLabel: 'Gestão',
        name: 'Gestão de Instagram',
        description: '12 posts e 8 stories por mês.',
        unit: 'pacote_mensal',
        unitLabel: null,
        quantityMilli: 1000,
        unitPriceCents: 180_000,
        lineTotalCents: 180_000,
        billing: 'monthly',
        months: 6,
      },
    ],
    discount: { kind: 'percent', bps: 1000, cents: 0 },
    totals: {
      subtotalCents: 620_000,
      discountTotalCents: 62_000,
      totalOnceCents: 558_000,
      totalMonthlyCents: 180_000,
    },
    monthlyDueDay: 10,
    estimatedTaxesBps: 600,
    installments: [
      {
        label: 'Entrada',
        amountCents: 279_000,
        dueKind: 'on_acceptance',
        dueDays: null,
        dueDate: null,
        milestoneLabel: null,
        methodHint: 'pix',
      },
      {
        label: 'Saldo',
        amountCents: 279_000,
        dueKind: 'on_delivery',
        dueDays: null,
        dueDate: null,
        milestoneLabel: 'entrega das fotos',
        methodHint: 'boleto',
      },
    ],
    conditions: [
      {
        key: 'pagamento',
        title: 'Pagamento',
        body: 'Entrada no aceite e saldo na entrega das fotos.',
      },
      {
        key: 'prazos',
        title: 'Cancelamento',
        body: 'Cancelamento com menos de 48 horas da diária: a entrada não é devolvida.',
      },
    ],
    ...overrides,
  };
}
