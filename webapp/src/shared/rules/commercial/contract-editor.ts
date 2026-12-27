import { formatBrDocument } from '../br-document';
import { bpsToInput, centsToInput } from '../money';
import type {
  ContractPhotoPackage,
  ContractTerms,
  DepositKind,
  InterestMode,
  PenaltyKind,
  TermKind,
} from './contract-terms';
import type { LicenseKind, LicenseMedium, LicensePurpose } from './license';

/**
 * O formulário do contrato por campos (ESPEC-FASES-2-4, G.2.4 item 2 e G.5.5; passo C10b): os
 * termos gravados (`ContractTerms`, em centavos, pontos-base e inteiros) viram texto de campo
 * ("2", "1,5", "40,00") e voltam no formato que o `saveContractDraftSchema` lê (o servidor confere
 * e converte de novo, e as regras legais rodam em `validateContractTerms`). Código puro: a tela e
 * os testes usam o mesmo.
 */

export interface ContractTermsForm {
  scopeSummary: string;
  hasMonthly: boolean;
  monthly: {
    piecesPerMonth: string;
    revisionRoundsPerPiece: string;
    extraPieceCents: string;
    extraRoundCents: string;
    photosIncluded: string;
    extraPhotoCents: string;
  };
  deadlines: {
    startDate: string;
    deliveryBusinessDays: string;
    clientFeedbackBusinessDays: string;
  };
  license: {
    kind: LicenseKind;
    exclusive: boolean;
    purposes: LicensePurpose[];
    media: LicenseMedium[];
    termMonths: string;
    territory: string;
    creditRequired: boolean;
    editsAllowed: boolean;
    portfolioUse: boolean;
  };
  lgpd: {
    incidentNoticeBusinessDays: string;
    retentionAfterEndDays: string;
    suboperators: string;
    patientImages: boolean;
  };
  payment: {
    lateFeeBps: string;
    interestMode: InterestMode;
    interestMonthlyBps: string;
    correctionIndex: string;
  };
  deposit: { kind: DepositKind };
  consumer: { isConsumer: boolean; withdrawalDays: string; uncheckedReason: string };
  term: { kind: TermKind; months: string; fidelityMonths: string; autoRenew: boolean };
  termination: { noticeDays: string; penaltyKind: PenaltyKind; penaltyValue: string };
  retainDeliverablesOnDefault: boolean;
  forum: { cityUf: string; consumerDomicileException: boolean };
  /**
   * Pacote de fotos copiado do orçamento aceito (ESPEC-FASE-5, G5-D6): não se edita no formulário,
   * só passa adiante (o rascunho salvo não o perde).
   */
  photoPackage: ContractPhotoPackage | null;
}

export interface ContractSignerForm {
  name: string;
  document: string;
  roleTitle: string;
  email: string;
}

function text(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

function money(value: number | null): string {
  return value === null ? '' : centsToInput(value);
}

/** Os termos gravados → os campos da tela. */
export function contractTermsFormOf(terms: ContractTerms): ContractTermsForm {
  const monthly = terms.monthly;
  return {
    scopeSummary: terms.scopeSummary,
    hasMonthly: monthly !== null,
    monthly: {
      piecesPerMonth: text(monthly?.piecesPerMonth),
      revisionRoundsPerPiece: text(monthly?.revisionRoundsPerPiece),
      extraPieceCents: money(monthly?.extraPieceCents ?? null),
      extraRoundCents: money(monthly?.extraRoundCents ?? null),
      photosIncluded: text(monthly?.photosIncluded),
      extraPhotoCents: money(monthly?.extraPhotoCents ?? null),
    },
    deadlines: {
      startDate: terms.deadlines.startDate ?? '',
      deliveryBusinessDays: text(terms.deadlines.deliveryBusinessDays),
      clientFeedbackBusinessDays: String(terms.deadlines.clientFeedbackBusinessDays),
    },
    license: {
      kind: terms.license.kind,
      exclusive: terms.license.exclusive,
      purposes: [...terms.license.purposes],
      media: [...terms.license.media],
      termMonths: text(terms.license.termMonths),
      territory: terms.license.territory,
      creditRequired: terms.license.creditRequired,
      editsAllowed: terms.license.editsAllowed,
      portfolioUse: terms.license.portfolioUse,
    },
    lgpd: {
      incidentNoticeBusinessDays: String(terms.lgpd.incidentNoticeBusinessDays),
      retentionAfterEndDays: String(terms.lgpd.retentionAfterEndDays),
      suboperators: terms.lgpd.suboperators ?? '',
      patientImages: terms.lgpd.patientImages,
    },
    payment: {
      lateFeeBps: bpsToInput(terms.payment.lateFeeBps),
      interestMode: terms.payment.interestMode,
      interestMonthlyBps:
        terms.payment.interestMonthlyBps === null
          ? ''
          : bpsToInput(terms.payment.interestMonthlyBps),
      correctionIndex: terms.payment.correctionIndex,
    },
    deposit: { kind: terms.deposit.kind },
    consumer: {
      isConsumer: terms.consumer.isConsumer,
      withdrawalDays: String(terms.consumer.withdrawalDays),
      uncheckedReason: terms.consumer.uncheckedReason ?? '',
    },
    term: {
      kind: terms.term.kind,
      months: text(terms.term.months),
      fidelityMonths: text(terms.term.fidelityMonths),
      autoRenew: terms.term.autoRenew,
    },
    termination: {
      noticeDays: String(terms.termination.noticeDays),
      penaltyKind: terms.termination.penaltyKind,
      penaltyValue: text(terms.termination.penaltyValue),
    },
    retainDeliverablesOnDefault: terms.retainDeliverablesOnDefault,
    forum: {
      cityUf: terms.forum.cityUf,
      consumerDomicileException: terms.forum.consumerDomicileException,
    },
    photoPackage: terms.photoPackage ?? null,
  };
}

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Os campos da tela → os termos como o `contractTermsSchema` lê (texto onde ele converte). */
export function contractTermsPayload(form: ContractTermsForm): Record<string, unknown> {
  return {
    scopeSummary: form.scopeSummary,
    monthly: form.hasMonthly
      ? {
          piecesPerMonth: nullable(form.monthly.piecesPerMonth),
          revisionRoundsPerPiece: nullable(form.monthly.revisionRoundsPerPiece),
          extraPieceCents: nullable(form.monthly.extraPieceCents),
          extraRoundCents: nullable(form.monthly.extraRoundCents),
          photosIncluded: nullable(form.monthly.photosIncluded),
          extraPhotoCents: nullable(form.monthly.extraPhotoCents),
        }
      : null,
    deadlines: {
      startDate: nullable(form.deadlines.startDate),
      deliveryBusinessDays: nullable(form.deadlines.deliveryBusinessDays),
      clientFeedbackBusinessDays: form.deadlines.clientFeedbackBusinessDays,
    },
    license: {
      kind: form.license.kind,
      exclusive: form.license.exclusive,
      purposes: form.license.purposes,
      media: form.license.media,
      termMonths: nullable(form.license.termMonths),
      territory: form.license.territory,
      creditRequired: form.license.creditRequired,
      editsAllowed: form.license.editsAllowed,
      portfolioUse: form.license.portfolioUse,
    },
    lgpd: {
      incidentNoticeBusinessDays: form.lgpd.incidentNoticeBusinessDays,
      retentionAfterEndDays: form.lgpd.retentionAfterEndDays,
      suboperators: nullable(form.lgpd.suboperators),
      patientImages: form.lgpd.patientImages,
    },
    payment: {
      lateFeeBps: form.payment.lateFeeBps,
      interestMode: form.payment.interestMode,
      interestMonthlyBps:
        form.payment.interestMode === 'fixed' ? nullable(form.payment.interestMonthlyBps) : null,
      correctionIndex: form.payment.correctionIndex,
    },
    deposit: { kind: form.deposit.kind },
    consumer: {
      isConsumer: form.consumer.isConsumer,
      withdrawalDays: form.consumer.withdrawalDays,
      uncheckedReason: form.consumer.isConsumer ? null : nullable(form.consumer.uncheckedReason),
    },
    term: {
      kind: form.term.kind,
      months: form.term.kind === 'meses' ? nullable(form.term.months) : null,
      fidelityMonths: nullable(form.term.fidelityMonths),
      autoRenew: form.term.autoRenew,
    },
    termination: {
      noticeDays: form.termination.noticeDays,
      penaltyKind: form.termination.penaltyKind,
      penaltyValue:
        form.termination.penaltyKind === 'sem_multa'
          ? null
          : nullable(form.termination.penaltyValue),
    },
    retainDeliverablesOnDefault: form.retainDeliverablesOnDefault,
    forum: {
      cityUf: form.forum.cityUf,
      consumerDomicileException: form.forum.consumerDomicileException,
    },
    // Sem o pacote, o campo não vai (o JSON do contrato fica como antes da Fase 5).
    ...(form.photoPackage === null ? {} : { photoPackage: form.photoPackage }),
  };
}

/** O signatário do contratante gravado → os campos (CPF formatado). */
export function contractSignerFormOf(
  signer: {
    name: string;
    document: string;
    roleTitle: string | null;
    email: string;
  } | null,
): ContractSignerForm {
  if (signer === null) {
    return { name: '', document: '', roleTitle: '', email: '' };
  }
  return {
    name: signer.name,
    document: signer.document === '' ? '' : formatBrDocument(signer.document),
    roleTitle: signer.roleTitle ?? '',
    email: signer.email,
  };
}

/** O objeto inteiro do `saveContractDraftSchema`. */
export function contractDraftPayload(input: {
  contractUlid: string;
  versionUlid: string;
  lockVersion: number;
  terms: ContractTermsForm;
  specialConditions: string;
  signer: ContractSignerForm;
}): Record<string, unknown> {
  return {
    contractUlid: input.contractUlid,
    versionUlid: input.versionUlid,
    lockVersion: input.lockVersion,
    terms: contractTermsPayload(input.terms),
    specialConditions: nullable(input.specialConditions),
    signers: {
      contratante: {
        name: input.signer.name,
        document: input.signer.document,
        roleTitle: nullable(input.signer.roleTitle),
        email: input.signer.email,
      },
    },
  };
}

/**
 * Corpo do envio do contrato (`sendContractSchema` sem o `contractUlid`, que a
 * Server Action amarrada já leva). O `lockVersion` é o que o salvamento logo
 * antes devolveu: o estado do componente só muda no próximo render, e mandar o
 * valor da tela dava 409 ("Outra pessoa salvou este contrato…") em todo envio
 * (achado do e2e do C13).
 */
export function contractSendPayload(refs: {
  versionUlid: string;
  savedLockVersion: number;
}): Record<string, unknown> {
  return {
    versionUlid: refs.versionUlid,
    lockVersion: refs.savedLockVersion,
    authorRightsAttested: true,
  };
}

/**
 * Salva e, se deu certo, envia com o `lockVersion` que o salvamento devolveu.
 * `save` devolve `null` quando falhou (o erro já foi mostrado); aí não envia.
 */
export async function saveThenSend<T>(
  save: () => Promise<number | null>,
  send: (savedLockVersion: number) => Promise<T>,
): Promise<T | null> {
  const saved = await save();
  if (saved === null) {
    return null;
  }
  return send(saved);
}

/** Id do campo na tela para um caminho de erro ("terms.payment.lateFeeBps" → "c-terms-payment-lateFeeBps"). */
export function contractFieldId(path: string): string {
  return `c-${path.replace(/[^a-zA-Z0-9]+/g, '-')}`;
}

/**
 * Os bloqueios de `validateContractTerms` vêm com o caminho dentro dos termos ("license.kind");
 * os erros do Zod, com o caminho completo ("terms.license.kind"). Os dois levam ao mesmo campo.
 */
export function contractIssueFieldId(field: string): string {
  return contractFieldId(
    field.startsWith('terms.') || field.startsWith('signers.') ? field : `terms.${field}`,
  );
}
