import type { BillingKind } from '../../enums/billing-kind';
import type { BrDocumentKind } from '../../enums/br-document-kind';
import type { InstallmentDueKind } from '../../enums/installment-due-kind';
import type { InstallmentKind } from '../../enums/installment-kind';
import type { PaymentMethodHint } from '../../enums/payment-method-hint';
import type { QuoteDiscountKind } from '../../enums/quote-discount-kind';
import type { ServiceUnit } from '../../enums/service-unit';
import { formatBrDocument } from '../br-document';
import {
  bpsToInput,
  centsToInput,
  milliToInput,
  parseBrlToCents,
  parseQuantityMilli,
  percentToBps,
} from '../money';
import { QUOTE_CONDITION_KEYS, type QuoteCondition, type QuoteConditionKey } from './conditions';
import type { LicenseTerms } from './license';
import type { PartySnapshot } from './party';
import { installmentsFromPreset, type PaymentPlanPreset } from './payment-plan';
import { type QuoteBlocker, quoteSendBlockers } from './quote-blockers';
import { computeQuoteTotals, type QuoteTotals } from './totals';

/**
 * O estado do editor do orçamento (ESPEC-FASES-2-4, G.2.2 item 3; passo C10b): o que a tela
 * mostra nos campos (texto, como a pessoa digita: "1,5", "1.234,56", "4,62"), a conversão das
 * linhas gravadas para esse estado, os **totais ao vivo** pela mesma função pura do servidor
 * (`computeQuoteTotals`), os planos prontos, as pendências do envio na própria tela
 * (`quoteSendBlockers`) e o objeto que vai para `saveQuoteDraft` (o Zod do servidor confere tudo
 * de novo). Código puro: o componente cliente e os testes usam o mesmo.
 */

export interface EditorParty {
  kind: BrDocumentKind;
  name: string;
  tradeName: string;
  document: string;
  cityUf: string;
  address: string;
  email: string;
  phone: string;
  representativeName: string;
  representativeRole: string;
}

export interface EditorItem {
  /** Chave estável da linha na tela (não vai para o servidor). */
  key: string;
  catalogItemUlid: string;
  groupLabel: string;
  name: string;
  description: string;
  unit: ServiceUnit;
  unitLabel: string;
  quantity: string;
  unitPrice: string;
  billing: BillingKind;
  months: string;
  includedRevisionRounds: string;
  deliveryBusinessDays: string;
  license: LicenseTerms | null;
  /** Pacote de fotos (ESPEC-FASE-5, G5-D6): copiado do catálogo, editável no rascunho. */
  photosIncluded: string;
  extraPhotoPrice: string;
}

export interface EditorInstallment {
  key: string;
  label: string;
  kind: InstallmentKind;
  amount: string;
  dueKind: InstallmentDueKind;
  dueDays: string;
  dueDate: string;
  milestoneLabel: string;
  methodHint: PaymentMethodHint;
}

export interface EditorState {
  title: string;
  subtitle: string;
  contratante: EditorParty;
  items: EditorItem[];
  discountKind: QuoteDiscountKind;
  /** "10" (percentual) ou "500,00" (valor), conforme o tipo. */
  discountValue: string;
  installments: EditorInstallment[];
  monthlyDueDay: string;
  conditions: QuoteCondition[];
  validDays: string;
  contractRequired: boolean;
  estimatedTaxes: string;
}

/** Item do catálogo como o "Adicionar do catálogo" o oferece. */
export interface EditorCatalogItem {
  ulid: string;
  name: string;
  description: string | null;
  unit: ServiceUnit;
  unitLabel: string | null;
  defaultPriceCents: number;
  billing: BillingKind;
  includedRevisionRounds: number | null;
  deliveryBusinessDays: number | null;
  licenseDefaults: LicenseTerms | null;
  photosIncluded: number | null;
  extraPhotoCents: number | null;
}

/** Linhas gravadas de uma versão em rascunho, como o servidor as entrega. */
export interface DraftRows {
  title: string;
  subtitle: string | null;
  contratante: PartySnapshot;
  items: ReadonlyArray<{
    catalogItemUlid: string | null;
    groupLabel: string | null;
    name: string;
    description: string;
    unit: ServiceUnit;
    unitLabel: string | null;
    quantityMilli: number;
    unitPriceCents: number;
    billing: BillingKind;
    months: number | null;
    includedRevisionRounds: number | null;
    deliveryBusinessDays: number | null;
    license: LicenseTerms | null;
    photosIncluded: number | null;
    extraPhotoCents: number | null;
  }>;
  discount: { kind: QuoteDiscountKind; bps: number; cents: number };
  installments: ReadonlyArray<{
    label: string;
    kind: InstallmentKind;
    amountCents: number;
    dueKind: InstallmentDueKind;
    dueDays: number | null;
    dueDate: string | null;
    milestoneLabel: string | null;
    methodHint: PaymentMethodHint;
  }>;
  monthlyDueDay: number | null;
  conditions: readonly QuoteCondition[];
  validDays: number;
  contractRequired: boolean;
  estimatedTaxesBps: number | null;
}

function text(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

let keyCounter = 0;

/** Chave nova para uma linha da tela (itens e parcelas). */
export function nextRowKey(prefix: string): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}`;
}

export function editorPartyOf(party: PartySnapshot): EditorParty {
  return {
    kind: party.kind,
    name: party.name,
    tradeName: party.tradeName ?? '',
    document: party.document === null ? '' : formatBrDocument(party.document),
    cityUf: party.cityUf ?? '',
    address: party.address ?? '',
    email: party.email ?? '',
    phone: party.phone ?? '',
    representativeName: party.representativeName ?? '',
    representativeRole: party.representativeRole ?? '',
  };
}

/** As linhas gravadas → o estado dos campos (o inverso do que `editorPayload` manda). */
export function editorStateOf(rows: DraftRows): EditorState {
  return {
    title: rows.title,
    subtitle: rows.subtitle ?? '',
    contratante: editorPartyOf(rows.contratante),
    items: rows.items.map((item, index) => ({
      key: `item-${index + 1}`,
      catalogItemUlid: item.catalogItemUlid ?? '',
      groupLabel: item.groupLabel ?? '',
      name: item.name,
      description: item.description,
      unit: item.unit,
      unitLabel: item.unitLabel ?? '',
      quantity: milliToInput(item.quantityMilli),
      unitPrice: centsToInput(item.unitPriceCents),
      billing: item.billing,
      months: text(item.months),
      includedRevisionRounds: text(item.includedRevisionRounds),
      deliveryBusinessDays: text(item.deliveryBusinessDays),
      license: item.license,
      photosIncluded: text(item.photosIncluded),
      extraPhotoPrice: item.extraPhotoCents === null ? '' : centsToInput(item.extraPhotoCents),
    })),
    discountKind: rows.discount.kind,
    discountValue:
      rows.discount.kind === 'percent'
        ? bpsToInput(rows.discount.bps)
        : rows.discount.kind === 'amount'
          ? centsToInput(rows.discount.cents)
          : '',
    installments: rows.installments.map((installment, index) => ({
      key: `parcela-${index + 1}`,
      label: installment.label,
      kind: installment.kind,
      amount: centsToInput(installment.amountCents),
      dueKind: installment.dueKind,
      dueDays: text(installment.dueDays),
      dueDate: installment.dueDate ?? '',
      milestoneLabel: installment.milestoneLabel ?? '',
      methodHint: installment.methodHint,
    })),
    monthlyDueDay: text(rows.monthlyDueDay),
    conditions: rows.conditions.map((condition) => ({ ...condition })),
    validDays: String(rows.validDays),
    contractRequired: rows.contractRequired,
    estimatedTaxes: rows.estimatedTaxesBps === null ? '' : bpsToInput(rows.estimatedTaxesBps),
  };
}

/** Item em branco ("Item em branco"). */
export function blankItem(): EditorItem {
  return {
    key: nextRowKey('item'),
    catalogItemUlid: '',
    groupLabel: '',
    name: '',
    description: '',
    unit: 'outro',
    unitLabel: '',
    quantity: '1',
    unitPrice: '',
    billing: 'once',
    months: '',
    includedRevisionRounds: '',
    deliveryBusinessDays: '',
    license: null,
    photosIncluded: '',
    extraPhotoPrice: '',
  };
}

/** Item a partir do catálogo ("Adicionar do catálogo"): nome, preço, prazo e rodadas do serviço. */
export function itemFromCatalog(catalog: EditorCatalogItem): EditorItem {
  return {
    key: nextRowKey('item'),
    catalogItemUlid: catalog.ulid,
    groupLabel: '',
    name: catalog.name,
    description: catalog.description ?? '',
    unit: catalog.unit,
    unitLabel: catalog.unitLabel ?? '',
    quantity: '1',
    unitPrice: centsToInput(catalog.defaultPriceCents),
    billing: catalog.billing,
    months: '',
    includedRevisionRounds: text(catalog.includedRevisionRounds),
    deliveryBusinessDays: text(catalog.deliveryBusinessDays),
    license: catalog.licenseDefaults === null ? null : { ...catalog.licenseDefaults },
    photosIncluded: text(catalog.photosIncluded),
    extraPhotoPrice: catalog.extraPhotoCents === null ? '' : centsToInput(catalog.extraPhotoCents),
  };
}

/** Parcela em branco ("Adicionar parcela"). */
export function blankInstallment(position: number): EditorInstallment {
  return {
    key: nextRowKey('parcela'),
    label: `Parcela ${position}`,
    kind: 'parcela',
    amount: '',
    dueKind: 'days_after_acceptance',
    dueDays: String(30 * (position - 1)),
    dueDate: '',
    milestoneLabel: '',
    methodHint: 'pix',
  };
}

/** As parcelas de um plano pronto ("À vista na aprovação", "50% sinal + 50% na entrega", "3x mensais"). */
export function installmentsForPreset(
  preset: Exclude<PaymentPlanPreset, 'personalizado'>,
  totalOnceCents: number,
): EditorInstallment[] {
  return installmentsFromPreset(preset, totalOnceCents).map((installment) => ({
    key: nextRowKey('parcela'),
    label: installment.label,
    kind: installment.kind,
    amount: centsToInput(installment.amountCents),
    dueKind: installment.dueKind,
    dueDays: text(installment.dueDays),
    dueDate: installment.dueDate ?? '',
    milestoneLabel: installment.milestoneLabel ?? '',
    methodHint: installment.methodHint,
  }));
}

// ---------------------------------------------------------------------------
// Totais ao vivo (a mesma conta do servidor)

export interface LiveTotals extends QuoteTotals {
  /** Linhas com quantidade ou preço que não deu para ler (entram como zero até corrigir). */
  unreadableLines: number[];
  /** Soma das parcelas que deu para ler. */
  planSumCents: number;
  /** O desconto digitado não deu para ler (entra como zero). */
  discountUnreadable: boolean;
}

function centsOrNull(value: string): number | null {
  const parsed = parseBrlToCents(value);
  return parsed.ok ? parsed.cents : null;
}

/** Os totais da tela, com o que já deu para ler (o resto entra como zero e fica marcado). */
export function liveTotals(
  state: Pick<EditorState, 'items' | 'discountKind' | 'discountValue' | 'installments'>,
): LiveTotals {
  const unreadableLines: number[] = [];
  const lines = state.items.map((item, index) => {
    const quantity = parseQuantityMilli(item.quantity);
    const price = centsOrNull(item.unitPrice);
    if (!quantity.ok || price === null) {
      unreadableLines.push(index);
    }
    return {
      quantityMilli: quantity.ok ? quantity.milli : 0,
      unitPriceCents: price ?? 0,
      billing: item.billing,
      groupLabel: item.groupLabel,
    };
  });
  let discountUnreadable = false;
  let discount: { kind: QuoteDiscountKind; bps?: number; cents?: number } = { kind: 'none' };
  if (state.discountKind === 'percent' && state.discountValue.trim() !== '') {
    const parsed = percentToBps(state.discountValue);
    discountUnreadable = !parsed.ok;
    discount = { kind: 'percent', bps: parsed.ok ? parsed.bps : 0 };
  } else if (state.discountKind === 'amount' && state.discountValue.trim() !== '') {
    const cents = centsOrNull(state.discountValue);
    discountUnreadable = cents === null;
    discount = { kind: 'amount', cents: cents ?? 0 };
  }
  const totals = computeQuoteTotals({ items: lines, discount });
  const planSumCents = state.installments.reduce(
    (sum, installment) => sum + (centsOrNull(installment.amount) ?? 0),
    0,
  );
  return { ...totals, unreadableLines, planSumCents, discountUnreadable };
}

// ---------------------------------------------------------------------------
// Pendências do envio na tela (as mesmas do servidor)

export function editorBlockers(
  state: EditorState,
  contratada: { legalName: string | null; document: string | null } | null,
): QuoteBlocker[] {
  const totals = liveTotals(state);
  const validDays = /^\d+$/.test(state.validDays.trim()) ? Number(state.validDays) : null;
  const monthlyDueDay = /^\d+$/.test(state.monthlyDueDay.trim())
    ? Number(state.monthlyDueDay)
    : null;
  return quoteSendBlockers({
    contratante: { name: state.contratante.name },
    items: state.items.map((item) => ({
      name: item.name,
      description: item.description,
      billing: item.billing,
      includedRevisionRounds:
        item.includedRevisionRounds.trim() === '' ? null : Number(item.includedRevisionRounds),
      deliveryBusinessDays:
        item.deliveryBusinessDays.trim() === '' ? null : Number(item.deliveryBusinessDays),
    })),
    conditions: state.conditions,
    installments: state.installments.map((installment) => ({
      amountCents: centsOrNull(installment.amount) ?? 0,
    })),
    totalOnceCents: totals.totalOnceCents,
    monthlyDueDay,
    validDays,
    contratada,
  });
}

// ---------------------------------------------------------------------------
// O que vai para `saveQuoteDraft`

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** O objeto de `saveQuoteDraftSchema` (o servidor confere e converte de novo). */
export function editorPayload(
  state: EditorState,
  refs: { quoteUlid: string; versionUlid: string; lockVersion: number },
): Record<string, unknown> {
  const hasMonthly = state.items.some((item) => item.billing === 'monthly');
  return {
    quoteUlid: refs.quoteUlid,
    versionUlid: refs.versionUlid,
    lockVersion: refs.lockVersion,
    title: state.title,
    subtitle: nullable(state.subtitle),
    contratante: {
      kind: state.contratante.kind,
      name: state.contratante.name,
      tradeName: nullable(state.contratante.tradeName),
      document: nullable(state.contratante.document),
      cityUf: nullable(state.contratante.cityUf),
      address: nullable(state.contratante.address),
      email: nullable(state.contratante.email),
      phone: nullable(state.contratante.phone),
      representativeName:
        state.contratante.kind === 'cnpj' ? nullable(state.contratante.representativeName) : null,
      representativeRole:
        state.contratante.kind === 'cnpj' ? nullable(state.contratante.representativeRole) : null,
    },
    items: state.items.map((item) => ({
      catalogItemUlid: nullable(item.catalogItemUlid),
      groupLabel: nullable(item.groupLabel),
      name: item.name,
      description: item.description,
      unit: item.unit,
      unitLabel: item.unit === 'outro' ? nullable(item.unitLabel) : null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      billing: item.billing,
      months: item.billing === 'monthly' ? nullable(item.months) : null,
      includedRevisionRounds: nullable(item.includedRevisionRounds),
      deliveryBusinessDays: nullable(item.deliveryBusinessDays),
      license: item.unit === 'licenca_uso' ? item.license : null,
      photosIncluded: item.unit === 'pacote_fotos' ? nullable(item.photosIncluded) : null,
      extraPhotoPrice: item.unit === 'pacote_fotos' ? nullable(item.extraPhotoPrice) : null,
    })),
    discount:
      state.discountKind === 'percent'
        ? { kind: 'percent', percent: state.discountValue }
        : state.discountKind === 'amount'
          ? { kind: 'amount', amount: state.discountValue }
          : { kind: 'none' },
    installments: state.installments.map((installment) => ({
      label: installment.label,
      kind: installment.kind,
      amount: installment.amount,
      dueKind: installment.dueKind,
      dueDays: nullable(installment.dueDays),
      dueDate: nullable(installment.dueDate),
      milestoneLabel: nullable(installment.milestoneLabel),
      methodHint: installment.methodHint,
    })),
    monthlyDueDay: hasMonthly ? nullable(state.monthlyDueDay) : null,
    conditions: state.conditions.map((condition) => ({
      key: condition.key,
      title: condition.title,
      body: condition.body,
    })),
    validDays: state.validDays,
    contractRequired: state.contractRequired,
    estimatedTaxesBps: nullable(state.estimatedTaxes),
  };
}

/**
 * O objeto de `sendQuoteSchema` sem o `quoteUlid` (a Server Action o amarra): a versão, a trava
 * otimista do último salvamento (o "Revisar e enviar" salva antes) e os destinatários, com o
 * WhatsApp vazio como `null`. Sem o `lockVersion`, o Zod do servidor recusava todo envio pela tela
 * como "página desatualizada" (achado do e2e do passo C13).
 */
export function sendPayload(
  refs: { versionUlid: string; lockVersion: number },
  recipients: ReadonlyArray<{ name: string; email: string; phone: string }>,
): Record<string, unknown> {
  return {
    versionUlid: refs.versionUlid,
    lockVersion: refs.lockVersion,
    recipients: recipients.map((recipient) => ({
      name: recipient.name,
      email: recipient.email,
      phone: recipient.phone.trim() === '' ? null : recipient.phone,
    })),
  };
}

// ---------------------------------------------------------------------------
// Condições: os blocos que faltam ("Adicionar bloco")

export function missingConditionKeys(conditions: readonly QuoteCondition[]): QuoteConditionKey[] {
  const present = new Set(conditions.map((condition) => condition.key));
  return QUOTE_CONDITION_KEYS.filter((key) => !present.has(key));
}

// ---------------------------------------------------------------------------
// Onde cada erro do servidor aparece (os caminhos do Zod e dos bloqueios)

/**
 * O id do campo na tela para um caminho de erro ("items.0.description" → "q-items-0-description").
 * Pendências de bloco ("conditions.prazos") e de seção ("installments", "contratada") também viram
 * âncoras: o link da pendência leva ao campo.
 */
export function editorFieldId(path: string): string {
  return `q-${path.replace(/[^a-zA-Z0-9]+/g, '-')}`;
}

/** Os erros por campo que o servidor devolveu, agrupados pelo id do campo da tela. */
export function errorsByFieldId(
  errors: Readonly<Record<string, readonly string[]>>,
): Record<string, readonly string[]> {
  const out: Record<string, string[]> = {};
  for (const [path, messages] of Object.entries(errors)) {
    if (path === '_form') {
      continue;
    }
    const id = editorFieldId(path);
    out[id] = [...(out[id] ?? []), ...messages];
  }
  return out;
}
