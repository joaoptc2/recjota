import { z } from 'zod';
import { normalizeVerificationCode } from '../commercial-view';
import { BillingKind } from '../enums/billing-kind';
import { BrDocumentKind } from '../enums/br-document-kind';
import { InstallmentDueKind } from '../enums/installment-due-kind';
import { InstallmentKind } from '../enums/installment-kind';
import { PaymentMethodHint } from '../enums/payment-method-hint';
import { QuoteDiscountKind } from '../enums/quote-discount-kind';
import { QuoteStatus } from '../enums/quote-status';
import { ReportedAcceptanceChannel } from '../enums/reported-acceptance-channel';
import { ServiceUnit } from '../enums/service-unit';
import { BR_DOCUMENT_MESSAGES, normalizeBrDocument, parseBrDocument } from '../rules/br-document';
import { parseDayKey } from '../rules/calendar';
import { PHOTO_PACKAGE_LIMITS, PHOTO_PACKAGE_MESSAGES } from '../rules/commercial/catalog';
import { QUOTE_CONDITION_KEYS, QUOTE_CONDITION_LIMITS } from '../rules/commercial/conditions';
import {
  CONTRACT_TERMS_LIMITS,
  DEPOSIT_KINDS,
  INTEREST_MODES,
  PENALTY_KINDS,
  TERM_KINDS,
} from '../rules/commercial/contract-terms';
import {
  LICENSE_KINDS,
  LICENSE_LIMITS,
  LICENSE_MEDIA,
  LICENSE_PURPOSES,
} from '../rules/commercial/license';
import { QUOTE_DECLINE_REASONS } from '../rules/commercial/messages';
import { COMMERCIAL_SETTINGS_LIMITS } from '../rules/commercial/settings';
import { QUOTE_LIMITS } from '../rules/commercial/totals';
import { QUOTE_VALIDITY } from '../rules/commercial/validity';
import { parseBrlToCents, parseQuantityMilli, percentToBps } from '../rules/money';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';

/**
 * Entradas do comercial (ESPEC-FASES-2-4, G.5), com as mensagens de G.2. Texto livre passa pela
 * limpeza de controles e marcas de direção (`src/shared/rules/text.ts`); dinheiro entra em BRL
 * ("1.234,56") e sai em centavos; quantidade entra como "1,5" e sai em milésimos; percentual
 * entra como "4,62" e sai em pontos-base; CPF/CNPJ (inclusive o alfanumérico) é conferido e sai
 * normalizado. Registro por ULID chega como texto e o formato é conferido no carregamento
 * (malformado → 404), como no resto do webapp; o `challengeUlid` e o representante usam
 * `z.ulid()` (G.5). A trava otimista é o `lockVersion` (409 no caso de uso).
 */

export const COMMERCIAL_SCHEMA_MESSAGES = Object.freeze({
  invalidChoice: 'Escolha uma das opções da lista.',
  stale: 'Esta página ficou desatualizada. Recarregue para ver a versão atual e tente de novo.',
  invalidDate: 'Data inválida. Use o formato dd/mm/aaaa.',
  invalidEmail: 'Este e-mail não parece válido. Confira e tente de novo.',
  emailRequired: 'Informe o e-mail.',
  nameRequired: 'Informe o nome.',
  titleRequired: 'Dê um título ao orçamento (até 160 caracteres).',
  tooLong: (max: number) => `Use no máximo ${max} caracteres.`,
  partyRequired: 'Escolha um cliente ou um contato para o orçamento.',
  partyBoth: 'O orçamento é de um cliente ou de um contato, não dos dois.',
  integerRange: (min: number, max: number) => `Informe um número inteiro de ${min} a ${max}.`,
  tooManyItems: `O orçamento aceita até ${QUOTE_LIMITS.itemsMax} itens.`,
  tooManyInstallments: `O plano aceita até ${QUOTE_LIMITS.installmentsMax} parcelas.`,
  tooManyConditions: `O orçamento aceita até ${QUOTE_CONDITION_LIMITS.max} blocos de condições.`,
  recipientsRange: `Envie para 1 a ${QUOTE_LIMITS.recipientsMax} pessoas.`,
  priceTooHigh: 'O preço é alto demais (até R$ 10.000.000,00). Confira o valor.',
  installmentAmountZero: 'A parcela precisa ter valor maior que zero.',
  dueDaysRequired: 'Diga em quantos dias depois do aceite a parcela vence.',
  dueDateRequired: 'Escolha a data de vencimento da parcela.',
  milestoneRequired: 'Diga em qual entrega a parcela vence (ex.: entrega final).',
  readRequired: 'Marque que leu o documento e concorda com ele.',
  esignRequired: 'Marque que concorda em aceitar eletronicamente, com código no seu e-mail.',
  powersRequired: 'Marque que tem poderes para contratar em nome da empresa.',
  codeFormat: 'O código tem 6 números. Confira o último e-mail que enviamos.',
  hashFormat: 'Esta página ficou desatualizada. Recarregue e tente de novo.',
  messageRequired: 'Escreva o que gostaria de mudar (até 2.000 caracteres).',
  confirmName: 'Digite o nome do contato exatamente como aparece para confirmar.',
});

const M = COMMERCIAL_SCHEMA_MESSAGES;

const SHA256_HEX = /^[0-9a-f]{64}$/;
const OTP_CODE = /^\d{6}$/;

// ---------------------------------------------------------------------------
// Peças

/** Caixa de seleção: marcada chega como "on"/"true"/"1"/true; ausente = desmarcada. */
const checkbox = z
  .union([z.boolean(), z.string(), z.null()])
  .optional()
  .transform((value) => value === true || value === 'on' || value === 'true' || value === '1');

/** Registro por ULID (o formato é conferido no carregamento). */
function ref(message: string = M.stale) {
  return z.string(message).trim().min(1, message);
}

/** Uma linha obrigatória, aparada, de `min` a `max` caracteres. */
function requiredLine(
  min: number,
  max: number,
  required: string,
  tooLong: string = M.tooLong(max),
) {
  return z
    .string(required)
    .overwrite(cleanSingleLineText)
    .trim()
    .refine((value) => [...value].length >= min, { error: required, abort: true })
    .refine((value) => [...value].length <= max, tooLong);
}

/** Uma linha opcional, aparada; vazio = `null`. */
function optionalLine(max: number, message: string = M.tooLong(max)) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanSingleLineText(value ?? '').trim())
    .refine((value) => [...value].length <= max, message)
    .transform((value) => (value === '' ? null : value));
}

/** Várias linhas opcionais (quebras viram `\n`), aparadas; vazio = `null`. */
function optionalText(max: number, message: string = M.tooLong(max)) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanMultilineText(value ?? '').trim())
    .refine((value) => [...value].length <= max, message)
    .transform((value) => (value === '' ? null : value));
}

/** Várias linhas obrigatórias, de `min` a `max` caracteres. */
function requiredText(min: number, max: number, message: string) {
  return z
    .string(message)
    .transform((value) => cleanMultilineText(value).trim())
    .refine((value) => {
      const length = [...value].length;
      return length >= min && length <= max;
    }, message);
}

/** Versão esperada (trava otimista): inteiro ≥ 0; ausente ou torta = a página ficou velha. */
function lockVersion() {
  return z.coerce.number(M.stale).int(M.stale).min(0, M.stale);
}

/** Inteiro de `min` a `max`, digitado como texto ou número. */
function int(min: number, max: number, message: string = M.integerRange(min, max)) {
  return z
    .union([z.number(), z.string()], message)
    .transform((value) => (typeof value === 'string' ? value.trim() : value))
    .refine(
      (value) => (typeof value === 'number' ? Number.isInteger(value) : /^\d+$/.test(value)),
      message,
    )
    .transform((value) => Number(value))
    .refine((value) => value >= min && value <= max, message);
}

/** Inteiro opcional ('' e ausente = `null`). */
function optionalInt(min: number, max: number, message: string = M.integerRange(min, max)) {
  return z
    .union([z.number(), z.string(), z.null()])
    .optional()
    .transform((value) =>
      value === undefined || value === null ? '' : typeof value === 'string' ? value.trim() : value,
    )
    .refine(
      (value) =>
        value === '' || (typeof value === 'number' ? Number.isInteger(value) : /^\d+$/.test(value)),
      message,
    )
    .transform((value) => (value === '' ? null : Number(value)))
    .refine((value) => value === null || (value >= min && value <= max), message);
}

/** E-mail obrigatório, aparado e em minúsculas. */
const requiredEmail = z
  .string(M.emailRequired)
  .trim()
  .toLowerCase()
  .min(1, M.emailRequired)
  .max(254, M.invalidEmail)
  .pipe(z.email(M.invalidEmail));

/** E-mail opcional ('' = `null`). */
const optionalEmail = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').trim().toLowerCase())
  .refine((value) => value === '' || z.email().safeParse(value).success, M.invalidEmail)
  .refine((value) => value.length <= 254, M.invalidEmail)
  .transform((value) => (value === '' ? null : value));

/** Telefone (WhatsApp) opcional: só os dígitos, de 10 a 15; '' = `null`. */
const optionalPhone = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').replace(/\D+/g, ''))
  .refine(
    (value) => value === '' || (value.length >= 10 && value.length <= 15),
    'Informe o WhatsApp com DDD, como em (81) 99999-0000.',
  )
  .transform((value) => (value === '' ? null : value));

/** CPF ou CNPJ obrigatório (opcionalmente de um tipo), normalizado. */
function requiredDocument(kind?: BrDocumentKind) {
  return z.string().transform((value, context) => {
    const parsed = parseBrDocument(value, kind);
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message });
      return z.NEVER;
    }
    return parsed.value;
  });
}

/**
 * CNPJ da contratada (Configurações → Comercial): em branco (ou só pontuação) grava `''`, porque o
 * dono cadastra o número real depois e, até lá, orçamento e contrato não saem
 * (`contratadaBlocker`); preenchido, tem de ser CNPJ válido (mesma mensagem do campo obrigatório).
 */
const contractorCnpj = z
  .string()
  .optional()
  .nullable()
  .transform((value, context) => {
    if (normalizeBrDocument(value) === '') {
      return '';
    }
    const parsed = parseBrDocument(value, 'cnpj');
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message });
      return z.NEVER;
    }
    return parsed.value;
  });

/** CPF ou CNPJ opcional ('' = `null`). */
const optionalDocument = z
  .string()
  .optional()
  .nullable()
  .transform((value, context) => {
    const text = (value ?? '').trim();
    if (text === '') {
      return null;
    }
    const parsed = parseBrDocument(text);
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message });
      return z.NEVER;
    }
    return parsed.value;
  });

/** Valor em BRL ("1.234,56") → centavos, de 0 a `maxCents`. */
function brl(maxCents: number = QUOTE_LIMITS.unitPriceMaxCents, tooHigh: string = M.priceTooHigh) {
  return z.union([z.string(), z.number()]).transform((value, context) => {
    const parsed = parseBrlToCents(String(value));
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message });
      return z.NEVER;
    }
    if (parsed.cents > maxCents) {
      context.addIssue({ code: 'custom', message: tooHigh });
      return z.NEVER;
    }
    return parsed.cents;
  });
}

/** Valor em BRL opcional ('' = `null`). */
function optionalBrl(
  maxCents: number = QUOTE_LIMITS.unitPriceMaxCents,
  tooHigh: string = M.priceTooHigh,
) {
  return z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((value, context) => {
      const text = value === undefined || value === null ? '' : String(value).trim();
      if (text === '') {
        return null;
      }
      const parsed = parseBrlToCents(text);
      if (!parsed.ok) {
        context.addIssue({ code: 'custom', message: parsed.message });
        return z.NEVER;
      }
      if (parsed.cents > maxCents) {
        context.addIssue({ code: 'custom', message: tooHigh });
        return z.NEVER;
      }
      return parsed.cents;
    });
}

/** Quantidade "1,5" → milésimos (número vindo de JSON, como 1.5, vira "1,5"). */
const quantity = z.union([z.string(), z.number()]).transform((value, context) => {
  const parsed = parseQuantityMilli(
    typeof value === 'number' ? String(value).replace('.', ',') : value,
  );
  if (!parsed.ok) {
    context.addIssue({ code: 'custom', message: parsed.message });
    return z.NEVER;
  }
  return parsed.milli;
});

/** Percentual "4,62" → pontos-base (até `maxBps`). */
function percent(maxBps = 10_000) {
  return z.union([z.string(), z.number()]).transform((value, context) => {
    const parsed = percentToBps(String(value), { maxBps });
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message });
      return z.NEVER;
    }
    return parsed.bps;
  });
}

/** Percentual opcional ('' = `null`). */
function optionalPercent(maxBps = 10_000) {
  return z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((value, context) => {
      const text = value === undefined || value === null ? '' : String(value).trim();
      if (text === '') {
        return null;
      }
      const parsed = percentToBps(text, { maxBps });
      if (!parsed.ok) {
        context.addIssue({ code: 'custom', message: parsed.message });
        return z.NEVER;
      }
      return parsed.bps;
    });
}

/** Data `AAAA-MM-DD` obrigatória. */
const day = z
  .string(M.invalidDate)
  .trim()
  .refine((value) => parseDayKey(value) !== null, M.invalidDate);

/** Data `AAAA-MM-DD` opcional ('' = `null`). */
const optionalDay = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').trim())
  .refine((value) => value === '' || parseDayKey(value) !== null, M.invalidDate)
  .transform((value) => (value === '' ? null : value));

/** Data e hora local do `datetime-local` (convertida no caso de uso, por `toUtc`). */
const localDateTime = z
  .string(M.invalidDate)
  .trim()
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value) &&
      parseDayKey(value.slice(0, 10)) !== null,
    M.invalidDate,
  );

function choice<const V extends readonly [string, ...string[]]>(values: V) {
  return z.enum(values, { error: M.invalidChoice });
}

// ---------------------------------------------------------------------------
// Configurações → Comercial (G.5.2)

export const commercialSettingsSchema = z.object({
  legalName: requiredLine(2, 160, 'Informe a razão social da contratada.'),
  tradeName: optionalLine(120),
  document: contractorCnpj,
  address: optionalLine(240),
  cityUf: optionalLine(80),
  email: optionalEmail,
  phone: optionalLine(40),
  website: optionalLine(160),
  signerUserUlid: z
    .union([z.ulid(M.invalidChoice), z.literal(''), z.null()])
    .optional()
    .transform((value) => (value === '' || value === undefined ? null : value)),
  signerTitle: optionalLine(80),
  forumCityUf: requiredLine(3, 80, 'Informe a cidade do foro, como em Recife/PE.'),
  quoteValidityDays: int(
    COMMERCIAL_SETTINGS_LIMITS.quoteValidityDaysMin,
    COMMERCIAL_SETTINGS_LIMITS.quoteValidityDaysMax,
  ),
  signatureDeadlineDays: int(
    COMMERCIAL_SETTINGS_LIMITS.signatureDeadlineDaysMin,
    COMMERCIAL_SETTINGS_LIMITS.signatureDeadlineDaysMax,
  ),
  lateFeeBpsPj: percent(COMMERCIAL_SETTINGS_LIMITS.lateFeeBpsMax),
  interestMonthlyBpsPj: percent(COMMERCIAL_SETTINGS_LIMITS.interestMonthlyBpsMax),
  correctionIndex: requiredLine(2, 40, 'Informe o índice de correção, como IPCA.'),
  incidentNoticeBusinessDays: int(1, COMMERCIAL_SETTINGS_LIMITS.incidentNoticeBusinessDaysMax),
  suboperators: optionalText(1000),
  nextQuoteNumber: optionalInt(1, 99_999),
  nextContractNumber: optionalInt(1, 99_999),
  lockVersion: lockVersion(),
});
export type CommercialSettingsInput = z.input<typeof commercialSettingsSchema>;
export type CommercialSettingsData = z.output<typeof commercialSettingsSchema>;

const conditionSchema = z.object({
  key: choice(QUOTE_CONDITION_KEYS),
  title: requiredLine(1, QUOTE_CONDITION_LIMITS.titleMax, 'Dê um título ao bloco.'),
  body: z
    .string()
    .transform((value) => cleanMultilineText(value).trim())
    .refine(
      (value) => [...value].length <= QUOTE_CONDITION_LIMITS.bodyMax,
      M.tooLong(QUOTE_CONDITION_LIMITS.bodyMax),
    ),
});

const conditionsList = z
  .array(conditionSchema)
  .max(QUOTE_CONDITION_LIMITS.max, M.tooManyConditions)
  .refine(
    (list) => new Set(list.map((condition) => condition.key)).size === list.length,
    'Cada bloco de condições aparece uma vez só.',
  );

export const defaultConditionsSchema = z.object({
  conditions: conditionsList,
  lockVersion: lockVersion(),
});
export type DefaultConditionsData = z.output<typeof defaultConditionsSchema>;

// ---------------------------------------------------------------------------
// Licença (catálogo, item e contrato)

export const licenseTermsSchema = z.object({
  kind: choice(LICENSE_KINDS),
  exclusive: checkbox,
  purposes: z.array(choice(LICENSE_PURPOSES)).max(LICENSE_PURPOSES.length),
  media: z.array(choice(LICENSE_MEDIA)).max(LICENSE_MEDIA.length),
  termMonths: optionalInt(1, LICENSE_LIMITS.termMonthsMax),
  territory: requiredLine(2, LICENSE_LIMITS.territoryMax, 'Informe o território, como Brasil.'),
  creditRequired: checkbox,
  editsAllowed: checkbox,
  portfolioUse: checkbox,
});
export type LicenseTermsData = z.output<typeof licenseTermsSchema>;

// ---------------------------------------------------------------------------
// Catálogo (G.5.2)

const catalogFields = {
  name: requiredLine(1, 120, 'Dê um nome ao serviço (até 120 caracteres).'),
  description: optionalText(2000),
  unit: choice(ServiceUnit.values),
  unitLabel: optionalLine(QUOTE_LIMITS.unitLabelMax),
  defaultPrice: brl(),
  billing: choice(BillingKind.values),
  includedRevisionRounds: optionalInt(0, QUOTE_LIMITS.revisionRoundsMax),
  deliveryBusinessDays: optionalInt(0, QUOTE_LIMITS.deliveryBusinessDaysMax),
  licenseDefaults: licenseTermsSchema
    .nullable()
    .optional()
    .transform((value) => value ?? null),
};

/**
 * Pacote de fotos (ESPEC-FASE-5, G5-D1): "Fotos incluídas" (1 a 1.000) e "Preço da foto extra (R$)"
 * (vazio = o pacote não vende extras). Os dois campos só valem na unidade "Pacote de fotos": nas
 * outras, o que vier neles é ignorado (sem JavaScript o formulário mostra tudo) e sai `null`.
 */
const photoPackageFields = {
  photosIncluded: z.union([z.string(), z.number(), z.null()]).optional(),
  extraPhotoPrice: z.union([z.string(), z.number(), z.null()]).optional(),
};

interface PhotoPackageRaw {
  unit: ServiceUnit;
  photosIncluded?: string | number | null | undefined;
  extraPhotoPrice?: string | number | null | undefined;
}

const photosIncludedSchema = int(
  PHOTO_PACKAGE_LIMITS.photosMin,
  PHOTO_PACKAGE_LIMITS.photosMax,
  PHOTO_PACKAGE_MESSAGES.photosRequired,
);
const extraPhotoSchema = optionalBrl(
  PHOTO_PACKAGE_LIMITS.extraPhotoMaxCents,
  PHOTO_PACKAGE_MESSAGES.extraTooHigh,
);

/** Lê o pacote de fotos do item; fora da unidade "Pacote de fotos", os dois saem `null`. */
function photoPackageOf(
  data: PhotoPackageRaw,
  context: z.RefinementCtx,
): { photosIncluded: number | null; extraPhotoCents: number | null } {
  if (data.unit !== ServiceUnit.PacoteFotos) {
    return { photosIncluded: null, extraPhotoCents: null };
  }
  const photos = photosIncludedSchema.safeParse(
    typeof data.photosIncluded === 'string' && data.photosIncluded.trim() === ''
      ? undefined
      : (data.photosIncluded ?? undefined),
  );
  if (!photos.success) {
    context.addIssue({
      code: 'custom',
      path: ['photosIncluded'],
      message: PHOTO_PACKAGE_MESSAGES.photosRequired,
    });
  }
  const extra = extraPhotoSchema.safeParse(data.extraPhotoPrice);
  if (!extra.success) {
    for (const issue of extra.error.issues) {
      context.addIssue({ code: 'custom', path: ['extraPhotoPrice'], message: issue.message });
    }
  }
  return {
    photosIncluded: photos.success ? photos.data : null,
    extraPhotoCents: extra.success ? extra.data : null,
  };
}

function withPhotoPackage<T extends PhotoPackageRaw>(data: T, context: z.RefinementCtx) {
  const { photosIncluded: _photos, extraPhotoPrice: _extra, ...rest } = data;
  return { ...rest, ...photoPackageOf(data, context) };
}

export const catalogItemCreateSchema = z
  .object({ ...catalogFields, ...photoPackageFields })
  .transform(withPhotoPackage);
export type CatalogItemCreateData = z.output<typeof catalogItemCreateSchema>;

export const catalogItemUpdateSchema = z
  .object({
    itemUlid: ref(),
    lockVersion: lockVersion(),
    ...catalogFields,
    ...photoPackageFields,
  })
  .transform(withPhotoPackage);
export type CatalogItemUpdateData = z.output<typeof catalogItemUpdateSchema>;

export const catalogItemArchiveSchema = z.object({ itemUlid: ref(), lockVersion: lockVersion() });

// ---------------------------------------------------------------------------
// Contatos (G.5.2)

const leadFields = {
  contactName: requiredLine(2, 120, 'Informe o nome do contato.'),
  organizationName: optionalLine(160),
  document: optionalDocument,
  email: optionalEmail,
  phone: optionalPhone,
  city: optionalLine(80),
  source: optionalLine(80),
  notes: optionalText(2000),
  ownerUserUlid: optionalLine(26),
};

export const leadCreateSchema = z.object(leadFields);
export type LeadCreateData = z.output<typeof leadCreateSchema>;

export const leadUpdateSchema = z.object({
  leadUlid: ref(),
  lockVersion: lockVersion(),
  ...leadFields,
});
export type LeadUpdateData = z.output<typeof leadUpdateSchema>;

export const leadLostSchema = z.object({
  leadUlid: ref(),
  lockVersion: lockVersion(),
  reason: optionalText(500),
});

export const leadReopenSchema = z.object({ leadUlid: ref(), lockVersion: lockVersion() });

export const convertLeadSchema = z
  .object({
    leadUlid: ref(),
    mode: choice(['create', 'link'] as const),
    clientUlid: optionalLine(26),
    // Nome e CPF/CNPJ só valem em "Criar cliente": em "Vincular", o cliente já existe (C4).
    name: optionalLine(120),
    legalName: optionalLine(160),
    document: optionalDocument,
    timezone: requiredLine(3, 64, M.invalidChoice),
    grantAccessToOwner: checkbox,
    lockVersion: lockVersion(),
  })
  .superRefine((data, context) => {
    if (data.mode === 'link' && data.clientUlid === null) {
      context.addIssue({ code: 'custom', path: ['clientUlid'], message: M.invalidChoice });
    }
    if (data.mode === 'create' && (data.name === null || [...data.name].length < 2)) {
      context.addIssue({ code: 'custom', path: ['name'], message: 'Informe o nome do cliente.' });
    }
    if (data.mode === 'create' && data.document === null) {
      context.addIssue({ code: 'custom', path: ['document'], message: BR_DOCUMENT_MESSAGES.empty });
    }
  });
export type ConvertLeadData = z.output<typeof convertLeadSchema>;

export const eraseLeadSchema = z.object({
  leadUlid: ref(),
  confirmName: requiredLine(1, 120, M.confirmName),
});

// ---------------------------------------------------------------------------
// Orçamento (G.5.3)

export const createQuoteSchema = z
  .object({
    clientUlid: optionalLine(26),
    leadUlid: optionalLine(26),
    title: requiredLine(1, QUOTE_LIMITS.titleMax, M.titleRequired),
  })
  .superRefine((data, context) => {
    if (data.clientUlid === null && data.leadUlid === null) {
      context.addIssue({ code: 'custom', path: ['clientUlid'], message: M.partyRequired });
    }
    if (data.clientUlid !== null && data.leadUlid !== null) {
      context.addIssue({ code: 'custom', path: ['leadUlid'], message: M.partyBoth });
    }
  });
export type CreateQuoteData = z.output<typeof createQuoteSchema>;

/** Contratante (PF ou PJ) do editor. O documento é opcional no rascunho e cobrado no envio. */
export const partySnapshotSchema = z.object({
  kind: choice(BrDocumentKind.values),
  name: optionalLine(160).transform((value) => value ?? ''),
  tradeName: optionalLine(120),
  document: optionalDocument,
  cityUf: optionalLine(80),
  address: optionalLine(240),
  email: optionalEmail,
  phone: optionalPhone,
  representativeName: optionalLine(120),
  representativeRole: optionalLine(80),
});
export type PartySnapshotData = z.output<typeof partySnapshotSchema>;

const quoteItemSchema = z
  .object({
    catalogItemUlid: optionalLine(26),
    groupLabel: optionalLine(QUOTE_LIMITS.groupLabelMax),
    name: requiredLine(1, QUOTE_LIMITS.itemNameMax, 'Dê um nome ao item (até 120 caracteres).'),
    description: z
      .string()
      .optional()
      .nullable()
      .transform((value) => cleanMultilineText(value ?? '').trim())
      .refine(
        (value) => [...value].length <= QUOTE_LIMITS.itemDescriptionMax,
        M.tooLong(QUOTE_LIMITS.itemDescriptionMax),
      ),
    unit: choice(ServiceUnit.values),
    unitLabel: optionalLine(QUOTE_LIMITS.unitLabelMax),
    quantity,
    unitPrice: brl(),
    billing: choice(BillingKind.values),
    months: optionalInt(1, QUOTE_LIMITS.monthsMax),
    includedRevisionRounds: optionalInt(0, QUOTE_LIMITS.revisionRoundsMax),
    deliveryBusinessDays: optionalInt(0, QUOTE_LIMITS.deliveryBusinessDaysMax),
    license: licenseTermsSchema
      .nullable()
      .optional()
      .transform((value) => value ?? null),
    // Pacote de fotos (G5-D6): copiado do catálogo e editável no rascunho.
    ...photoPackageFields,
  })
  .transform(withPhotoPackage);
export type QuoteItemData = z.output<typeof quoteItemSchema>;

const installmentSchema = z
  .object({
    label: requiredLine(1, 80, 'Dê um nome à parcela, como Sinal ou Parcela 2 de 3.'),
    kind: choice(InstallmentKind.values),
    amount: brl(),
    dueKind: choice(InstallmentDueKind.values),
    dueDays: optionalInt(0, 365),
    dueDate: optionalDay,
    milestoneLabel: optionalLine(80),
    methodHint: choice(PaymentMethodHint.values),
  })
  .superRefine((data, context) => {
    if (data.amount <= 0) {
      context.addIssue({ code: 'custom', path: ['amount'], message: M.installmentAmountZero });
    }
    if (data.dueKind === 'days_after_acceptance' && data.dueDays === null) {
      context.addIssue({ code: 'custom', path: ['dueDays'], message: M.dueDaysRequired });
    }
    if (data.dueKind === 'fixed_date' && data.dueDate === null) {
      context.addIssue({ code: 'custom', path: ['dueDate'], message: M.dueDateRequired });
    }
    if (data.dueKind === 'on_delivery' && data.milestoneLabel === null) {
      context.addIssue({ code: 'custom', path: ['milestoneLabel'], message: M.milestoneRequired });
    }
  })
  .transform((data) => ({
    ...data,
    // Só fica o campo do tipo de vencimento escolhido (o CHECK do banco exige o certo).
    dueDays: data.dueKind === 'days_after_acceptance' ? data.dueDays : null,
    dueDate: data.dueKind === 'fixed_date' ? data.dueDate : null,
    milestoneLabel: data.dueKind === 'on_delivery' ? data.milestoneLabel : null,
  }));
export type InstallmentData = z.output<typeof installmentSchema>;

const discountSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal(QuoteDiscountKind.None) }),
  z.object({ kind: z.literal(QuoteDiscountKind.Percent), percent: percent() }),
  z.object({ kind: z.literal(QuoteDiscountKind.Amount), amount: brl() }),
]);
export type QuoteDiscountData = z.output<typeof discountSchema>;

export const saveQuoteDraftSchema = z.object({
  quoteUlid: ref(),
  versionUlid: ref(),
  lockVersion: lockVersion(),
  title: requiredLine(1, QUOTE_LIMITS.titleMax, M.titleRequired),
  subtitle: optionalLine(QUOTE_LIMITS.subtitleMax),
  contratante: partySnapshotSchema,
  items: z.array(quoteItemSchema).max(QUOTE_LIMITS.itemsMax, M.tooManyItems),
  discount: discountSchema,
  installments: z.array(installmentSchema).max(QUOTE_LIMITS.installmentsMax, M.tooManyInstallments),
  monthlyDueDay: optionalInt(1, 28, 'Escolha o dia do mês do fee (1 a 28).'),
  conditions: conditionsList,
  validDays: int(QUOTE_VALIDITY.minDays, QUOTE_VALIDITY.maxDays),
  contractRequired: checkbox,
  estimatedTaxesBps: optionalPercent(10_000),
});
export type SaveQuoteDraftInput = z.input<typeof saveQuoteDraftSchema>;
export type SaveQuoteDraftData = z.output<typeof saveQuoteDraftSchema>;

const recipientSchema = z.object({
  name: requiredLine(2, 120, 'Informe o nome de quem vai receber.'),
  email: requiredEmail,
  phone: optionalPhone,
});

export const sendQuoteSchema = z.object({
  quoteUlid: ref(),
  versionUlid: ref(),
  lockVersion: lockVersion(),
  recipients: z
    .array(recipientSchema)
    .min(1, M.recipientsRange)
    .max(QUOTE_LIMITS.recipientsMax, M.recipientsRange)
    .refine(
      (list) => new Set(list.map((recipient) => recipient.email)).size === list.length,
      'Cada pessoa aparece uma vez só na lista de envio.',
    ),
});
export type SendQuoteData = z.output<typeof sendQuoteSchema>;

export const reviseQuoteSchema = z.object({ quoteUlid: ref() });

export const discardQuoteDraftSchema = z.object({ versionUlid: ref(), lockVersion: lockVersion() });

export const cancelQuoteSchema = z.object({
  quoteUlid: ref(),
  expectedStatus: choice(QuoteStatus.values),
  reason: optionalText(500),
  notifyRecipients: checkbox,
});
export type CancelQuoteData = z.output<typeof cancelQuoteSchema>;

export const commercialLinkActionSchema = z.object({ linkUlid: ref() });

export const reportedAcceptanceSchema = z.object({
  quoteUlid: ref(),
  versionUlid: ref(),
  signerName: requiredLine(3, 160, 'Informe o nome de quem aceitou.'),
  signerDocument: requiredDocument(),
  signerRole: optionalLine(80),
  acceptedAtLocal: localDateTime,
  channel: choice(ReportedAcceptanceChannel.values),
  note: optionalText(1000),
  evidenceUploadUlid: ref('Anexe o print ou o PDF da conversa em que o cliente aceitou.'),
});
export type ReportedAcceptanceData = z.output<typeof reportedAcceptanceSchema>;

// ---------------------------------------------------------------------------
// Link público e portal (G.5.4)

export const acceptanceCodeRequestSchema = z.object({
  name: requiredLine(3, 160, 'Informe seu nome completo.'),
  document: requiredDocument(),
  role: optionalLine(80),
  email: requiredEmail,
  readConfirmed: z.literal(true, M.readRequired),
  esignConfirmed: z.literal(true, M.esignRequired),
  powersConfirmed: z.literal(true, M.powersRequired).optional(),
  contentSha256: z.string(M.hashFormat).regex(SHA256_HEX, M.hashFormat),
});
export type AcceptanceCodeRequestData = z.output<typeof acceptanceCodeRequestSchema>;

export const otpConfirmSchema = z.object({
  challengeUlid: z.ulid(M.stale),
  code: z.string(M.codeFormat).trim().regex(OTP_CODE, M.codeFormat),
});
export type OtpConfirmData = z.output<typeof otpConfirmSchema>;

export const declineQuoteSchema = z.object({
  reason: choice(QUOTE_DECLINE_REASONS),
  note: optionalText(2000),
});

export const requestQuoteChangeSchema = z.object({
  message: requiredText(1, 2000, M.messageRequired),
});

export const requestUpdatedQuoteSchema = z.object({ message: optionalText(2000) });

// ---------------------------------------------------------------------------
// Contrato (G.5.5)

const monthlyTermsSchema = z.object({
  piecesPerMonth: optionalInt(0, 1000),
  revisionRoundsPerPiece: optionalInt(0, QUOTE_LIMITS.revisionRoundsMax),
  extraPieceCents: optionalBrl(),
  extraRoundCents: optionalBrl(),
  photosIncluded: optionalInt(0, 10_000),
  extraPhotoCents: optionalBrl(),
});

/**
 * Pacote de fotos do contrato (ESPEC-FASE-5, G5-D6): copiado do item "Pacote de fotos" do orçamento
 * aceito; o formulário só o devolve como veio (inteiros e centavos, sem conversão).
 */
const contractPhotoPackageSchema = z.object({
  name: requiredLine(1, QUOTE_LIMITS.itemNameMax, M.invalidChoice),
  photosIncluded: int(1, PHOTO_PACKAGE_LIMITS.photosMax),
  extraPhotoCents: z
    .number(M.invalidChoice)
    .int(M.invalidChoice)
    .min(0, M.invalidChoice)
    .max(PHOTO_PACKAGE_LIMITS.extraPhotoMaxCents, M.invalidChoice)
    .nullable(),
});

export const contractTermsSchema = z.object({
  scopeSummary: requiredText(
    1,
    CONTRACT_TERMS_LIMITS.scopeSummaryMax,
    'Descreva o escopo (até 6.000 caracteres).',
  ),
  monthly: monthlyTermsSchema.nullable(),
  deadlines: z.object({
    startDate: optionalDay,
    deliveryBusinessDays: optionalInt(0, QUOTE_LIMITS.deliveryBusinessDaysMax),
    clientFeedbackBusinessDays: int(1, 30),
  }),
  license: licenseTermsSchema,
  lgpd: z.object({
    incidentNoticeBusinessDays: int(1, COMMERCIAL_SETTINGS_LIMITS.incidentNoticeBusinessDaysMax),
    retentionAfterEndDays: int(0, 3650),
    suboperators: optionalText(1000),
    patientImages: checkbox,
  }),
  payment: z.object({
    lateFeeBps: percent(2000),
    interestMode: choice(INTEREST_MODES),
    interestMonthlyBps: optionalPercent(1000),
    correctionIndex: requiredLine(2, 40, 'Informe o índice de correção, como IPCA.'),
  }),
  deposit: z.object({ kind: choice(DEPOSIT_KINDS) }),
  consumer: z.object({
    isConsumer: checkbox,
    withdrawalDays: int(7, 30),
    uncheckedReason: optionalText(CONTRACT_TERMS_LIMITS.uncheckedReasonMax),
  }),
  term: z.object({
    kind: choice(TERM_KINDS),
    months: optionalInt(1, CONTRACT_TERMS_LIMITS.termMonthsMax),
    fidelityMonths: optionalInt(0, CONTRACT_TERMS_LIMITS.termMonthsMax),
    autoRenew: checkbox,
  }),
  termination: z.object({
    noticeDays: int(0, CONTRACT_TERMS_LIMITS.noticeDaysMax),
    penaltyKind: choice(PENALTY_KINDS),
    penaltyValue: optionalInt(0, 10_000),
  }),
  retainDeliverablesOnDefault: checkbox,
  forum: z.object({
    cityUf: requiredLine(3, 80, 'Informe a cidade do foro, como em Recife/PE.'),
    consumerDomicileException: checkbox,
  }),
  photoPackage: contractPhotoPackageSchema.nullable().optional(),
});
export type ContractTermsData = z.output<typeof contractTermsSchema>;

export const contractSignerInputSchema = z.object({
  name: requiredLine(3, 160, 'Informe o nome de quem assina.'),
  document: requiredDocument('cpf'),
  roleTitle: optionalLine(80),
  email: requiredEmail,
});

export const saveContractDraftSchema = z.object({
  contractUlid: ref(),
  versionUlid: ref(),
  lockVersion: lockVersion(),
  terms: contractTermsSchema,
  specialConditions: optionalText(CONTRACT_TERMS_LIMITS.specialConditionsMax),
  signers: z.object({ contratante: contractSignerInputSchema }),
});
export type SaveContractDraftData = z.output<typeof saveContractDraftSchema>;

export const sendContractSchema = z.object({
  contractUlid: ref(),
  versionUlid: ref(),
  lockVersion: lockVersion(),
  authorRightsAttested: z.literal(
    true,
    'Marque a confirmação da cessão dos fotógrafos e videomakers para enviar o contrato.',
  ),
});

export const contractRefSchema = z.object({ contractUlid: ref() });

export const signatureCodeRequestSchema = z.object({
  documentConfirm: requiredDocument('cpf'),
  readConfirmed: z.literal(true, M.readRequired),
  esignConfirmed: z.literal(true, M.esignRequired),
  contentSha256: z.string(M.hashFormat).regex(SHA256_HEX, M.hashFormat),
});

export const declineSignatureSchema = z.object({ reason: optionalText(500) });

export const correctContractSchema = z.object({
  contractUlid: ref(),
  lockVersion: lockVersion(),
  reason: requiredText(1, 500, 'Diga o que precisa ser corrigido (até 500 caracteres).'),
});

export const cancelContractSchema = z.object({
  contractUlid: ref(),
  reason: requiredText(1, 500, 'Diga por que o contrato foi cancelado (até 500 caracteres).'),
});

export const replaceSignerEmailSchema = z.object({ signerUlid: ref(), email: requiredEmail });

export const remindSignerSchema = z.object({ signerUlid: ref() });

/**
 * Código de verificação público (16 caracteres Crockford, com ou sem hífens; I e L valem 1 e O
 * vale 0, como em `normalizeVerificationCode`).
 */
export const verificationCodeSchema = z.string().transform((value, context) => {
  const code = normalizeVerificationCode(value);
  if (code === null) {
    context.addIssue({
      code: 'custom',
      message: 'Código de verificação inválido. Confira os 16 caracteres impressos no documento.',
    });
    return z.NEVER;
  }
  return code;
});

export { day as commercialDaySchema };

// ---------------------------------------------------------------------------
// Contrato: criar, assinar pela agência e no portal (passos C7a e C7b)

/** "Gerar contrato" a partir do orçamento aceito. */
export const createContractSchema = z.object({ quoteUlid: ref() });

/** Confirmar a assinatura pela RecJota (o código da agência). */
export const agencySignatureConfirmSchema = otpConfirmSchema.extend({ contractUlid: ref() });

/** Pedir o código da assinatura no portal (e-mail da conta = o do signatário). */
export const portalSignatureCodeSchema = signatureCodeRequestSchema.extend({
  contractUlid: ref(),
});

/** Confirmar a assinatura no portal. */
export const portalSignatureConfirmSchema = otpConfirmSchema.extend({ contractUlid: ref() });

/** "Gerar PDF de novo" do contrato (o enviado ou o final assinado). */
export const regenerateContractPdfSchema = z.object({
  contractUlid: ref(),
  kind: choice(['enviado', 'assinado'] as const),
});
