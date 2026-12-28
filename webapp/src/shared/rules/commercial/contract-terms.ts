import type { BillingKind } from '../../enums/billing-kind';
import type { BrDocumentKind } from '../../enums/br-document-kind';
import type { InstallmentKind } from '../../enums/installment-kind';
import type { ServiceUnit } from '../../enums/service-unit';
import { formatQuantityMilli } from '../money';
import { defaultLicenseTerms, type LicenseTerms } from './license';

/**
 * Termos do contrato montado por campos (ESPEC-FASES-2-4, G.2.4 item 2 e G.5.5). Os campos geram
 * as cláusulas (`contract-clauses.ts`); as regras legais ficam aqui, no servidor e no editor:
 *
 * - **Pessoa física:** consumidor por padrão; multa até 2% e juros pela taxa legal (CC, art. 406,
 *   com a Lei 14.905/2024), ajustados sozinhos com aviso; desmarcar "consumidor" exige
 *   justificativa (e owner/admin, conferido no caso de uso; C-D8/D9).
 * - **Cessão** só com o item "Licença de uso" precificado e prazo escrito (Lei 9.610, arts. 49 e
 *   50); o padrão é licença não exclusiva durante a vigência.
 * - **Portfólio com imagem de paciente** é bloqueado (LGPD, art. 11, §4º; C-D15).
 * - **Prazo** é obrigatório (para PF, CDC, art. 39, XII; a mensagem da PJ não cita o CDC,
 *   ESPEC-FASE-5, D-D5); pacote mensal exige as rodadas por peça.
 * - **Sinal** é confirmatório, penitencial ou nenhum: nunca "não reembolsável" (FIN-06).
 *
 * Código puro.
 */

export const DEPOSIT_KINDS = Object.freeze([
  'confirmatorias',
  'penitenciais',
  'sem_sinal',
] as const);
export type DepositKind = (typeof DEPOSIT_KINDS)[number];

export const DEPOSIT_KIND_LABELS: Readonly<Record<DepositKind, string>> = Object.freeze({
  confirmatorias: 'Arras confirmatórias (o sinal conta como parte do pagamento)',
  penitenciais: 'Arras penitenciais (o sinal é a indenização em caso de desistência)',
  sem_sinal: 'Sem sinal',
});

export const INTEREST_MODES = Object.freeze(['legal', 'fixed'] as const);
export type InterestMode = (typeof INTEREST_MODES)[number];

export const TERM_KINDS = Object.freeze(['projeto', 'meses'] as const);
export type TermKind = (typeof TERM_KINDS)[number];

export const PENALTY_KINDS = Object.freeze([
  'sem_multa',
  'mensalidades',
  'percentual_restante',
] as const);
export type PenaltyKind = (typeof PENALTY_KINDS)[number];

/**
 * O pacote de fotos do contrato (ESPEC-FASE-5, G5-D6): cópia do item "Pacote de fotos" do orçamento
 * aceito (nome, fotos incluídas e preço da extra), em qualquer contrato (de projeto ou mensal). A
 * Nova galeria lê daqui primeiro (`entitlementsFromTerms`). Contratos assinados antes não têm o
 * campo (o JSON congelado não muda).
 */
export interface ContractPhotoPackage {
  name: string;
  photosIncluded: number;
  extraPhotoCents: number | null;
}

export interface ContractTerms {
  scopeSummary: string;
  monthly: {
    piecesPerMonth: number | null;
    revisionRoundsPerPiece: number | null;
    extraPieceCents: number | null;
    extraRoundCents: number | null;
    /** Fotos incluídas e preço da extra: a Fase 2 pré-preenche a galeria com eles (C12). */
    photosIncluded: number | null;
    extraPhotoCents: number | null;
  } | null;
  deadlines: {
    startDate: string | null;
    deliveryBusinessDays: number | null;
    clientFeedbackBusinessDays: number;
  };
  license: LicenseTerms;
  lgpd: {
    incidentNoticeBusinessDays: number;
    retentionAfterEndDays: number;
    suboperators: string | null;
    patientImages: boolean;
  };
  payment: {
    lateFeeBps: number;
    interestMode: InterestMode;
    interestMonthlyBps: number | null;
    correctionIndex: string;
  };
  deposit: { kind: DepositKind };
  consumer: { isConsumer: boolean; withdrawalDays: number; uncheckedReason: string | null };
  term: {
    kind: TermKind;
    months: number | null;
    fidelityMonths: number | null;
    autoRenew: boolean;
  };
  termination: { noticeDays: number; penaltyKind: PenaltyKind; penaltyValue: number | null };
  /** Reter entregas por atraso: `false` por padrão; só por ação manual (CTR-05). */
  retainDeliverablesOnDefault: boolean;
  forum: { cityUf: string; consumerDomicileException: boolean };
  /** Pacote de fotos (G5-D6); ausente ou nulo sem o item "Pacote de fotos". */
  photoPackage?: ContractPhotoPackage | null;
}

export const CONTRACT_TERMS_LIMITS = Object.freeze({
  scopeSummaryMax: 6000,
  uncheckedReasonMax: 500,
  specialConditionsMax: 4000,
  /** Multa máxima da pessoa física: 2% (200 pontos-base). */
  consumerLateFeeMaxBps: 200,
  /** Acima de 10% de multa (PJ), o editor avisa. */
  businessLateFeeWarnBps: 1000,
  noticeDaysMax: 180,
  termMonthsMax: 60,
});

export const CONTRACT_TERMS_MESSAGES = Object.freeze({
  consumerAdjusted:
    'Contratante pessoa física: a multa por atraso fica em até 2% e os juros seguem a taxa legal (CC, art. 406). Já ajustamos.',
  cessionWithoutItem:
    "Cessão total dos direitos só com o item 'Licença de uso' com preço no orçamento e prazo escrito (Lei 9.610, arts. 49 e 50). O padrão recomendado é licença não exclusiva durante a vigência.",
  portfolioWithPatients:
    "Uso em portfólio com imagem de paciente exige base legal própria da agência (LGPD, art. 11, §4º). Escolha 'Não usar em portfólio'.",
  monthlyRounds:
    'Falta o número de rodadas de revisão por peça do pacote mensal. Diga quantas rodadas cada peça inclui.',
  /** Contratante pessoa física (consumidor): cita o CDC. */
  deadlineRequired:
    'Falta o prazo de entrega. Diga em quantos dias úteis as entregas saem (CDC, art. 39, XII).',
  /**
   * Contratante empresa (ESPEC-FASE-5, D-D5): o prazo continua obrigatório, mas o CDC não vale
   * entre empresas, e a mensagem não o cita.
   */
  deadlineRequiredBusiness:
    'Falta o prazo de entrega. Diga em quantos dias úteis as entregas saem.',
  consumerReasonRequired:
    "Para desmarcar 'consumidor' num contratante pessoa física, escreva a justificativa (até 500 caracteres).",
  fixedInterestRequired: 'Falta o percentual de juros ao mês. Escreva o valor ou use a taxa legal.',
  termMonthsRequired: 'Falta a vigência em meses. Diga por quantos meses o contrato vale.',
  businessLateFeeHigh:
    'Multa acima de 10% costuma ser contestada. Confira o valor com o advogado antes de enviar.',
});

/** Item do orçamento aceito, como os termos e as cláusulas o leem. */
export interface AcceptedItem {
  name: string;
  description: string;
  unit: ServiceUnit;
  quantityMilli: number;
  unitPriceCents: number;
  lineTotalCents: number;
  billing: BillingKind;
  months: number | null;
  includedRevisionRounds: number | null;
  deliveryBusinessDays: number | null;
  license: LicenseTerms | null;
  /** Só no item "Pacote de fotos" (G5-D6; `quote_items.photos_included`). */
  photosIncluded?: number | null;
  extraPhotoCents?: number | null;
}

/**
 * O pacote de fotos do contrato a partir do orçamento aceito (G5-D6): o primeiro item "Pacote de
 * fotos" com fotos incluídas; sem ele, `null` (o contrato não ganha o campo).
 */
export function contractPhotoPackage(items: readonly AcceptedItem[]): ContractPhotoPackage | null {
  const item = items.find(
    (candidate) =>
      candidate.unit === 'pacote_fotos' &&
      candidate.photosIncluded !== null &&
      candidate.photosIncluded !== undefined,
  );
  if (item === undefined || item.photosIncluded === null || item.photosIncluded === undefined) {
    return null;
  }
  return {
    name: item.name,
    photosIncluded: item.photosIncluded,
    extraPhotoCents: item.extraPhotoCents ?? null,
  };
}

export interface ContractDefaultsInput {
  contratanteKind: BrDocumentKind;
  items: readonly AcceptedItem[];
  installmentKinds: readonly InstallmentKind[];
  settings: {
    lateFeeBpsPj: number;
    interestMonthlyBpsPj: number;
    correctionIndex: string;
    incidentNoticeBusinessDays: number;
    suboperators: string | null;
    forumCityUf: string;
  };
}

const PIECE_UNITS: readonly ServiceUnit[] = ['peca', 'video_editado', 'foto_tratada'];

function wholeUnits(milli: number): number {
  return Math.round(milli / 1000);
}

/** "Diária de foto (2 diárias): até 8 horas, fotógrafo e assistente." — uma linha por item. */
export function scopeSummaryFromItems(items: readonly AcceptedItem[]): string {
  return items
    .map((item) => {
      const quantity = formatQuantityMilli(item.quantityMilli);
      const head = `${item.name} (${quantity}${item.billing === 'monthly' ? ' por mês' : ''})`;
      const description = item.description.trim();
      return description === '' ? `- ${head}.` : `- ${head}: ${description}`;
    })
    .join('\n');
}

/** Termos iniciais do contrato a partir do orçamento aceito e das configurações. */
export function defaultContractTerms(input: ContractDefaultsInput): ContractTerms {
  const isPf = input.contratanteKind === 'cpf';
  const monthlyItems = input.items.filter((item) => item.billing === 'monthly');
  const pieces = monthlyItems.filter((item) => PIECE_UNITS.includes(item.unit));
  const photoItem = input.items.find((item) => item.unit === 'foto_tratada');
  const rounds = monthlyItems
    .map((item) => item.includedRevisionRounds)
    .filter((value): value is number => value !== null);
  const deliveryDays = input.items
    .map((item) => item.deliveryBusinessDays)
    .filter((value): value is number => value !== null);
  const licenseItem = input.items.find((item) => item.unit === 'licenca_uso' && item.license);
  const photoPackage = contractPhotoPackage(input.items);
  return {
    scopeSummary: scopeSummaryFromItems(input.items),
    monthly:
      monthlyItems.length === 0
        ? null
        : {
            piecesPerMonth:
              pieces.length === 0
                ? null
                : pieces.reduce((sum, item) => sum + wholeUnits(item.quantityMilli), 0),
            revisionRoundsPerPiece: rounds.length === 0 ? null : Math.min(...rounds),
            extraPieceCents: pieces[0]?.unitPriceCents ?? null,
            extraRoundCents: null,
            photosIncluded: photoItem ? wholeUnits(photoItem.quantityMilli) : null,
            extraPhotoCents: photoItem?.unitPriceCents ?? null,
          },
    deadlines: {
      startDate: null,
      deliveryBusinessDays: deliveryDays.length === 0 ? null : Math.max(...deliveryDays),
      clientFeedbackBusinessDays: 3,
    },
    license: licenseItem?.license ? { ...licenseItem.license } : defaultLicenseTerms(),
    lgpd: {
      incidentNoticeBusinessDays: input.settings.incidentNoticeBusinessDays,
      retentionAfterEndDays: 90,
      suboperators: input.settings.suboperators,
      patientImages: false,
    },
    payment: isPf
      ? {
          lateFeeBps: CONTRACT_TERMS_LIMITS.consumerLateFeeMaxBps,
          interestMode: 'legal',
          interestMonthlyBps: null,
          correctionIndex: input.settings.correctionIndex,
        }
      : {
          lateFeeBps: input.settings.lateFeeBpsPj,
          interestMode: 'fixed',
          interestMonthlyBps: input.settings.interestMonthlyBpsPj,
          correctionIndex: input.settings.correctionIndex,
        },
    deposit: { kind: input.installmentKinds.includes('sinal') ? 'confirmatorias' : 'sem_sinal' },
    consumer: { isConsumer: isPf, withdrawalDays: 7, uncheckedReason: null },
    term:
      monthlyItems.length > 0
        ? { kind: 'meses', months: 12, fidelityMonths: null, autoRenew: false }
        : { kind: 'projeto', months: null, fidelityMonths: null, autoRenew: false },
    termination: { noticeDays: 30, penaltyKind: 'sem_multa', penaltyValue: null },
    retainDeliverablesOnDefault: false,
    forum: { cityUf: input.settings.forumCityUf, consumerDomicileException: true },
    // Só com o item "Pacote de fotos": sem ele o JSON fica como antes (mesmos bytes nas cláusulas).
    ...(photoPackage === null ? {} : { photoPackage }),
  };
}

export interface ContractTermsIssue {
  field: string;
  message: string;
}

export interface ContractTermsValidation {
  /** Os termos depois dos ajustes automáticos (PF). */
  terms: ContractTerms;
  /** Ajustes feitos sozinhos (aviso informativo na tela). */
  adjustments: string[];
  /** Avisos que não impedem o envio. */
  warnings: string[];
  /** Pendências que impedem o envio para assinatura. */
  blockers: ContractTermsIssue[];
}

/** O orçamento aceito tem o item "Licença de uso" com preço maior que zero? */
export function hasPricedLicenseItem(
  items: readonly Pick<AcceptedItem, 'unit' | 'unitPriceCents'>[],
): boolean {
  return items.some((item) => item.unit === 'licenca_uso' && item.unitPriceCents > 0);
}

/** Aplica as regras legais e devolve os termos ajustados, os avisos e os bloqueios. */
export function validateContractTerms(
  input: ContractTerms,
  contratanteKind: BrDocumentKind,
  accepted: { items: readonly Pick<AcceptedItem, 'unit' | 'unitPriceCents' | 'billing'>[] },
): ContractTermsValidation {
  const terms: ContractTerms = structuredClone(input);
  const adjustments: string[] = [];
  const warnings: string[] = [];
  const blockers: ContractTermsIssue[] = [];
  const isPf = contratanteKind === 'cpf';

  if (isPf) {
    if (
      terms.payment.lateFeeBps > CONTRACT_TERMS_LIMITS.consumerLateFeeMaxBps ||
      terms.payment.interestMode !== 'legal' ||
      terms.payment.interestMonthlyBps !== null
    ) {
      terms.payment.lateFeeBps = Math.min(
        terms.payment.lateFeeBps,
        CONTRACT_TERMS_LIMITS.consumerLateFeeMaxBps,
      );
      terms.payment.interestMode = 'legal';
      terms.payment.interestMonthlyBps = null;
      adjustments.push(CONTRACT_TERMS_MESSAGES.consumerAdjusted);
    }
    if (!terms.consumer.isConsumer && (terms.consumer.uncheckedReason ?? '').trim() === '') {
      blockers.push({
        field: 'consumer.uncheckedReason',
        message: CONTRACT_TERMS_MESSAGES.consumerReasonRequired,
      });
    }
  } else {
    if (terms.payment.interestMode === 'fixed' && terms.payment.interestMonthlyBps === null) {
      blockers.push({
        field: 'payment.interestMonthlyBps',
        message: CONTRACT_TERMS_MESSAGES.fixedInterestRequired,
      });
    }
    if (terms.payment.lateFeeBps > CONTRACT_TERMS_LIMITS.businessLateFeeWarnBps) {
      warnings.push(CONTRACT_TERMS_MESSAGES.businessLateFeeHigh);
    }
  }

  if (
    terms.license.kind === 'cessao' &&
    (!hasPricedLicenseItem(accepted.items) || terms.license.termMonths === null)
  ) {
    blockers.push({ field: 'license.kind', message: CONTRACT_TERMS_MESSAGES.cessionWithoutItem });
  }

  if (terms.license.portfolioUse && terms.lgpd.patientImages) {
    blockers.push({
      field: 'license.portfolioUse',
      message: CONTRACT_TERMS_MESSAGES.portfolioWithPatients,
    });
  }

  if (
    accepted.items.some((item) => item.billing === 'monthly') &&
    (terms.monthly === null || terms.monthly.revisionRoundsPerPiece === null)
  ) {
    blockers.push({
      field: 'monthly.revisionRoundsPerPiece',
      message: CONTRACT_TERMS_MESSAGES.monthlyRounds,
    });
  }

  if (terms.deadlines.deliveryBusinessDays === null) {
    blockers.push({
      field: 'deadlines.deliveryBusinessDays',
      message: isPf
        ? CONTRACT_TERMS_MESSAGES.deadlineRequired
        : CONTRACT_TERMS_MESSAGES.deadlineRequiredBusiness,
    });
  }

  if (terms.term.kind === 'meses' && terms.term.months === null) {
    blockers.push({ field: 'term.months', message: CONTRACT_TERMS_MESSAGES.termMonthsRequired });
  }

  return { terms, adjustments, warnings, blockers };
}
