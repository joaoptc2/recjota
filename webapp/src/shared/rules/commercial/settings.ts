import { SITE } from '../../site';
import { type QuoteCondition, suggestedConditions } from './conditions';

/**
 * Padrões das Configurações → Comercial (ESPEC-FASES-2-4, G.2.1 e G.3.2, `commercial_settings`).
 * A linha única é criada sob demanda (`ensureCommercialSettings`, passo C2) com estes valores,
 * preenchidos com os dados públicos da RecJota (`SITE`), **menos o CNPJ**: ele nasce em branco e o
 * dono cadastra o número real na tela (decisão de 2026-12-23, Parte E). Sem CNPJ válido, orçamento
 * e contrato não saem (`contratadaBlocker`). Sem coluna de fuso: vale `AGENCY_TIMEZONE` (A.8).
 * Código puro.
 */

export const COMMERCIAL_SETTINGS_LIMITS = Object.freeze({
  quoteValidityDaysMin: 1,
  quoteValidityDaysMax: 90,
  signatureDeadlineDaysMin: 1,
  signatureDeadlineDaysMax: 90,
  /** Multa PJ até 10% e juros PJ até 10% ao mês (acima disso o contrato avisa). */
  lateFeeBpsMax: 1000,
  interestMonthlyBpsMax: 1000,
  incidentNoticeBusinessDaysMax: 30,
});

export interface CommercialSettingsDefaults {
  contractorLegalName: string;
  contractorTradeName: string | null;
  /** CNPJ normalizado (14 posições) ou `''` enquanto o dono não cadastra. */
  contractorDocument: string;
  contractorAddress: string | null;
  contractorCityUf: string | null;
  contractorEmail: string | null;
  contractorPhone: string | null;
  contractorWebsite: string | null;
  signerTitle: string | null;
  forumCityUf: string;
  quoteValidityDays: number;
  signatureDeadlineDays: number;
  defaultConditions: QuoteCondition[];
  lateFeeBpsPj: number;
  interestMonthlyBpsPj: number;
  correctionIndex: string;
  incidentNoticeBusinessDays: number;
  suboperators: string | null;
}

/** "Recife, PE" → "Recife/PE" (a forma do foro e da cidade no documento). */
export function toCityUf(text: string): string {
  return text.replace(/\s*,\s*/, '/');
}

/** Os valores com que a linha das configurações nasce. */
export function commercialSettingsDefaults(): CommercialSettingsDefaults {
  return {
    contractorLegalName: SITE.legalName,
    contractorTradeName: 'RecJota',
    // Em branco: o número do material da marca não fecha o dígito; o dono informa o real.
    contractorDocument: '',
    contractorAddress: null,
    contractorCityUf: toCityUf(SITE.city),
    contractorEmail: SITE.email,
    contractorPhone: SITE.phoneDisplay,
    contractorWebsite: SITE.url.replace(/^https?:\/\//, ''),
    signerTitle: null,
    forumCityUf: 'Recife/PE',
    quoteValidityDays: 15,
    signatureDeadlineDays: 30,
    defaultConditions: suggestedConditions(),
    lateFeeBpsPj: 200,
    interestMonthlyBpsPj: 100,
    correctionIndex: 'IPCA',
    incidentNoticeBusinessDays: 2,
    suboperators: null,
  };
}
