import { z } from 'zod';
import { GalleryCommentShortcut } from '../enums/gallery-comment-shortcut';
import { GalleryMode } from '../enums/gallery-mode';
import { GalleryPackageSource } from '../enums/gallery-package-source';
import { GalleryReviewerRole } from '../enums/gallery-reviewer-role';
import { parseDayKey } from '../rules/calendar';
import {
  type GalleryPackageChoice,
  parseGalleryPackageChoice,
} from '../rules/commercial/gallery-package';
import {
  GALLERY_LIMITS,
  GALLERY_MESSAGES,
  isRetentionMonths,
  WATERMARK_LIMITS,
  WATERMARK_SIZES,
  type WatermarkConfig,
} from '../rules/galleries';
import { parseBrlToCents } from '../rules/money';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';

/**
 * Entradas das galerias (ESPEC-FASES-2-4, F.5.1 e F.5.2), com as mensagens de F.2. Texto livre
 * passa pela limpeza de controles e marcas de direção (`src/shared/rules/text.ts`): um NUL no
 * título não vira erro 500. Registro único chega por ULID e o formato é conferido no
 * carregamento (malformado → 404, como no resto do webapp); listas de ULIDs são conferidas aqui.
 * Dinheiro entra em BRL ("40,00") e sai em centavos; datas locais saem como texto e são
 * convertidas no caso de uso, no fuso do cliente (`localInputToUtc`, `expiresAtFromDate`).
 */

export const GALLERY_FORM_FIELDS = Object.freeze({
  clientUlid: 'clientUlid',
  galleryUlid: 'galleryUlid',
  title: 'title',
  mode: 'mode',
  sessionDate: 'sessionDate',
  includedCount: 'includedCount',
  allowExtras: 'allowExtras',
  extraPrice: 'extraPrice',
  dueLocal: 'dueLocal',
  /** "Pacote" (G5-D4): `personalizado`, `catalogo:<ULID>` ou `contrato:<ULID>`. */
  package: 'package',
  expiresOn: 'expiresOn',
  containsPatients: 'containsPatients',
  message: 'message',
  lockVersion: 'lockVersion',
});

/** Campos da marca d'água (galeria e padrão da agência). */
export const WATERMARK_FORM_NAMES = Object.freeze({
  kind: 'watermarkKind',
  text: 'watermarkText',
  /** Em pontos percentuais (10 a 60), como o controle mostra. */
  opacity: 'watermarkOpacity',
  size: 'watermarkSize',
  logoSha256: 'watermarkLogoSha256',
  onGrid: 'watermarkOnGrid',
  lockVersion: 'lockVersion',
});

/**
 * Campos das ações de quem escolhe (link público e portal): PIN, coração, sugestão, pedido de
 * ajuste e envio. Aqui (código puro) para a tela do visitante montar o `FormData` com os mesmos
 * nomes que as Server Actions leem.
 */
export const GALLERY_VIEWER_FIELDS = Object.freeze({
  pin: 'pin',
  itemUlid: 'itemUlid',
  selected: 'selected',
  suggested: 'suggested',
  shortcut: 'shortcut',
  body: 'body',
  expectedSelectionVersion: 'expectedSelectionVersion',
  acknowledgeExtras: 'acknowledgeExtras',
  expectedIncludedCount: 'expectedIncludedCount',
  expectedExtraPriceCents: 'expectedExtraPriceCents',
});

/** Outros campos dos formulários da agência. */
export const GALLERY_ACTION_FIELDS = Object.freeze({
  assetUlids: 'assetUlids',
  itemUlids: 'itemUlids',
  reviewerUlid: 'reviewerUlid',
  name: 'name',
  email: 'email',
  phone: 'phone',
  role: 'role',
  sendEmail: 'sendEmail',
  notifyByEmail: 'notifyByEmail',
  reason: 'reason',
  newDueLocal: 'newDueLocal',
  pasted: 'pasted',
  expectedSelectionVersion: 'expectedSelectionVersion',
  scope: 'scope',
  unpaidReason: 'unpaidReason',
  expectedReleaseVersion: 'expectedReleaseVersion',
  note: 'note',
  body: 'body',
  url: 'url',
  assetUlid: 'assetUlid',
  expiresOn: 'expiresOn',
  confirmTitle: 'confirmTitle',
  // Tempo de guarda e extras (ESPEC-FASE-5, trilha G2).
  alsoPurgeMedia: 'alsoPurgeMedia',
  purgeScope: 'purgeScope',
  rawMonths: 'rawMonths',
  deliveredMonths: 'deliveredMonths',
  confirmCount: 'confirmCount',
  acknowledge: 'acknowledge',
  dueDays: 'dueDays',
});

/** ULID (Crockford base32, 26 caracteres). */
export const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const EXTERNAL_URL_MAX = 2000;

/** Caixa de seleção: marcada chega como "on"/"true"/"1"; ausente = desmarcada. */
const checkbox = z
  .union([z.boolean(), z.string(), z.null()])
  .optional()
  .transform((value) => value === true || value === 'on' || value === 'true' || value === '1');

/** Registro por ULID (o formato é conferido no carregamento). */
function ref(message: string = GALLERY_MESSAGES.itemsGone) {
  return z.string(message).trim().min(1, message);
}

/** Lista de ULIDs (`FormData.getAll` ou um só valor): sem repetir, todos bem formados. */
function ulidList(options: { min: number; max: number; empty: string }) {
  return z
    .union([z.string(), z.array(z.string())])
    .optional()
    .nullable()
    .transform((value) => {
      const list =
        value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
      return [
        ...new Set(list.map((item) => item.trim().toUpperCase()).filter((item) => item !== '')),
      ];
    })
    .refine((list) => list.length >= options.min, options.empty)
    .refine((list) => list.length <= options.max, GALLERY_MESSAGES.tooManyAtOnce)
    .refine((list) => list.every((item) => ULID_PATTERN.test(item)), GALLERY_MESSAGES.itemsGone);
}

/** Uma linha obrigatória, aparada, de `min` a `max` caracteres. */
function requiredLine(min: number, max: number, required: string, tooLong: string = required) {
  return z
    .string(required)
    .overwrite(cleanSingleLineText)
    .trim()
    .refine((value) => [...value].length >= min, { error: required, abort: true })
    .refine((value) => [...value].length <= max, tooLong);
}

/** Várias linhas (quebras viram `\n`), aparadas; vazio = `null`. */
function optionalText(max: number, message: string) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanMultilineText(value ?? '').trim())
    .refine((value) => [...value].length <= max, message)
    .transform((value) => (value === '' ? null : value));
}

/** Várias linhas obrigatórias, de `min` a `max` caracteres (o motivo de reabrir, de registrar). */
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
function version(message: string) {
  return z.coerce.number(message).int(message).min(0, message);
}

/** Dia `AAAA-MM-DD` opcional ('' = sem data). */
const optionalDay = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').trim())
  .refine((value) => value === '' || parseDayKey(value) !== null, GALLERY_MESSAGES.invalidDate)
  .transform((value) => (value === '' ? null : value));

/** Data e hora local do `datetime-local` ('' = sem prazo); a conversão é no caso de uso. */
const optionalLocalDateTime = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').trim())
  .refine(
    (value) =>
      value === '' || (LOCAL_DATETIME.test(value) && parseDayKey(value.slice(0, 10)) !== null),
    GALLERY_MESSAGES.invalidDate,
  )
  .transform((value) => (value === '' ? null : value));

/** Fotos incluídas: 1 a 1.000; vazio = sem limite (`null`). */
const includedCount = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((value) => (value === undefined || value === null ? '' : String(value).trim()))
  .refine((value) => {
    if (value === '') {
      return true;
    }
    if (!/^\d+$/.test(value)) {
      return false;
    }
    const count = Number(value);
    return count >= 1 && count <= GALLERY_LIMITS.includedMax;
  }, GALLERY_MESSAGES.includedInvalid)
  .transform((value) => (value === '' ? null : Number(value)));

/** Preço da extra em BRL ("40,00") → centavos (0 a R$ 10.000,00); vazio = `null`. */
const extraPrice = z
  .string()
  .optional()
  .nullable()
  .transform((value, context) => {
    const text = (value ?? '').trim();
    if (text === '') {
      return null;
    }
    const parsed = parseBrlToCents(text);
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message });
      return z.NEVER;
    }
    if (parsed.cents > GALLERY_LIMITS.extraPriceMaxCents) {
      context.addIssue({ code: 'custom', message: GALLERY_MESSAGES.extraPriceTooHigh });
      return z.NEVER;
    }
    return parsed.cents;
  });

const mode = z.enum(GalleryMode.values, { error: GALLERY_MESSAGES.invalidChoice });

/**
 * Campo "Pacote" (ESPEC-FASE-5, G5-D4): de onde vêm os números. O servidor relê o pacote (catálogo
 * `FOR SHARE`; contrato do mesmo cliente) e congela nome e valor; os números da galeria continuam
 * vindo dos campos (G5-D3). Ausente = "Personalizado".
 */
const packageChoice = z
  .string()
  .optional()
  .nullable()
  .transform((value, context): GalleryPackageChoice => {
    const parsed = parseGalleryPackageChoice(value);
    if (parsed === null) {
      context.addIssue({ code: 'custom', message: GALLERY_MESSAGES.invalidChoice });
      return z.NEVER;
    }
    return parsed;
  });

/**
 * Campos da galeria (criar e configurar). No modo "Só entrega" não há escolha: pacote, extras e
 * prazo saem; sem pacote (sem limite) não há extra; com extras, o preço é obrigatório.
 */
const galleryFields = {
  title: requiredLine(
    1,
    GALLERY_LIMITS.titleMax,
    GALLERY_MESSAGES.titleRequired,
    GALLERY_MESSAGES.titleTooLong,
  ),
  mode,
  sessionDate: optionalDay,
  includedCount,
  allowExtras: checkbox,
  extraPrice,
  dueLocal: optionalLocalDateTime,
  package: packageChoice,
  expiresOn: optionalDay,
  containsPatients: checkbox,
  message: optionalText(GALLERY_LIMITS.messageMax, GALLERY_MESSAGES.messageTooLong),
};

type GalleryFieldsOutput = {
  mode: GalleryMode;
  includedCount: number | null;
  allowExtras: boolean;
  extraPrice: number | null;
  dueLocal: string | null;
  package: GalleryPackageChoice;
};

const CUSTOM_PACKAGE: GalleryPackageChoice = Object.freeze({
  source: GalleryPackageSource.Custom,
  ulid: null,
});

function normalizeSelection<T extends GalleryFieldsOutput>(data: T): T {
  if (data.mode === GalleryMode.Delivery) {
    return {
      ...data,
      includedCount: null,
      allowExtras: false,
      extraPrice: null,
      dueLocal: null,
      package: CUSTOM_PACKAGE,
    };
  }
  if (data.includedCount === null || !data.allowExtras) {
    return {
      ...data,
      allowExtras: data.includedCount !== null && data.allowExtras,
      extraPrice: null,
    };
  }
  return data;
}

function requireExtraPrice(data: GalleryFieldsOutput, context: z.RefinementCtx): void {
  if (
    data.mode === GalleryMode.Selection &&
    data.includedCount !== null &&
    data.allowExtras &&
    data.extraPrice === null
  ) {
    context.addIssue({
      code: 'custom',
      path: [GALLERY_FORM_FIELDS.extraPrice],
      message: GALLERY_MESSAGES.extraPriceRequired,
    });
  }
}

/** "Nova galeria" (F.2.1-A): o cliente vem por ULID e é conferido no caso de uso. */
export const galleryCreateSchema = z
  .object({ clientUlid: ref(GALLERY_MESSAGES.invalidChoice), ...galleryFields })
  .superRefine(requireExtraPrice)
  .transform(normalizeSelection);
export type GalleryCreateInput = z.input<typeof galleryCreateSchema>;
export type GalleryCreateData = z.output<typeof galleryCreateSchema>;

/**
 * Aba "Configurações": o formulário inteiro (caixa desmarcada não vai no POST, então um envio
 * "parcial" não distinguiria "desmarcou" de "não mandou") com a versão que a tela leu.
 */
export const gallerySettingsSchema = z
  .object({
    galleryUlid: ref(),
    lockVersion: version(GALLERY_MESSAGES.staleForm),
    ...galleryFields,
  })
  .superRefine(requireExtraPrice)
  .transform(normalizeSelection);
export type GallerySettingsData = z.output<typeof gallerySettingsSchema>;

// ---------------------------------------------------------------------------
// Marca d'água (F.3.4)

const opacity = z.coerce
  .number(GALLERY_MESSAGES.watermarkOpacity)
  .min(WATERMARK_LIMITS.opacityMin, GALLERY_MESSAGES.watermarkOpacity)
  .max(WATERMARK_LIMITS.opacityMax, GALLERY_MESSAGES.watermarkOpacity)
  .transform((value) => Math.round(value * 100) / 100);
const size = z.enum(WATERMARK_SIZES, { error: GALLERY_MESSAGES.invalidChoice });

/** A marca guardada (`galleries.watermark`, `settings` `galleries.watermark_default`). */
export const watermarkConfigSchema: z.ZodType<WatermarkConfig> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    text: requiredLine(
      WATERMARK_LIMITS.textMin,
      WATERMARK_LIMITS.textMax,
      GALLERY_MESSAGES.watermarkTextRequired,
    ),
    opacity,
    size,
  }),
  z.object({
    kind: z.literal('logo'),
    logoSha256: z
      .string(GALLERY_MESSAGES.watermarkLogoMissing)
      .regex(SHA256_HEX, GALLERY_MESSAGES.watermarkLogoMissing),
    opacity,
    size,
  }),
]);

/** Formulário da marca (campos soltos) → `WatermarkConfig`. */
const watermarkFormFields = z
  .object({
    kind: z.enum(['text', 'logo'], { error: GALLERY_MESSAGES.invalidChoice }),
    text: z.string().optional().nullable(),
    logoSha256: z.string().optional().nullable(),
    opacity: z.union([z.string(), z.number()]),
    size: z.string(),
  })
  .transform((data, context) => {
    const parsed = watermarkConfigSchema.safeParse(
      data.kind === 'text'
        ? { kind: 'text', text: data.text ?? '', opacity: data.opacity, size: data.size }
        : {
            kind: 'logo',
            logoSha256: data.logoSha256 ?? '',
            opacity: data.opacity,
            size: data.size,
          },
    );
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        context.addIssue({ code: 'custom', path: issue.path, message: issue.message });
      }
      return z.NEVER;
    }
    return parsed.data;
  });

/** Aba "Marca d'água" de uma galeria. */
export const saveGalleryWatermarkSchema = z.object({
  galleryUlid: ref(),
  watermark: watermarkFormFields,
  watermarkOnGrid: checkbox,
  lockVersion: version(GALLERY_MESSAGES.staleForm),
});

/** Marca padrão da agência (Configurações › Galerias). */
export const agencyWatermarkDefaultSchema = z.object({ watermark: watermarkFormFields });

// ---------------------------------------------------------------------------
// Fotos

const itemBatch = ulidList({
  min: 1,
  max: GALLERY_LIMITS.batchMax,
  empty: GALLERY_MESSAGES.releaseNeedsItems,
});

export const addItemsFromLibrarySchema = z.object({
  galleryUlid: ref(),
  assetUlids: ulidList({
    min: 1,
    max: GALLERY_LIMITS.batchMax,
    empty: GALLERY_MESSAGES.libraryItemsGone,
  }),
});

export const removeGalleryItemsSchema = z.object({
  galleryUlid: ref(),
  itemUlids: itemBatch,
});

export const setItemHighlightSchema = z.object({ itemUlid: ref(), highlighted: checkbox });

/** Trocar a editada de uma foto (`null` = tirar a editada). */
export const setItemFinalSchema = z.object({
  itemUlid: ref(),
  assetUlid: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim().toUpperCase())
    .refine((value) => value === '' || ULID_PATTERN.test(value), GALLERY_MESSAGES.itemsGone)
    .transform((value) => (value === '' ? null : value)),
});

/** Master de vídeo por link externo: só `https://`, sem espaço, até 2.000 caracteres. */
export const externalFinalUrlSchema = z.object({
  itemUlid: ref(),
  url: z
    .string(GALLERY_MESSAGES.externalUrlHttps)
    .overwrite(cleanSingleLineText)
    .trim()
    .max(EXTERNAL_URL_MAX, GALLERY_MESSAGES.externalUrlTooLong)
    .refine((value) => {
      if (!/^https:\/\//i.test(value) || /\s/.test(value)) {
        return false;
      }
      try {
        const url = new URL(value);
        return (
          url.protocol === 'https:' &&
          url.hostname !== '' &&
          url.username === '' &&
          url.password === ''
        );
      } catch {
        return false;
      }
    }, GALLERY_MESSAGES.externalUrlHttps),
});

// ---------------------------------------------------------------------------
// Pessoas, links e PIN

const role = z.enum(GalleryReviewerRole.values, { error: GALLERY_MESSAGES.invalidChoice });

/** Pessoa da galeria (nova ou editada): e-mail em minúsculas, WhatsApp só com os dígitos. */
export const saveGalleryReviewerSchema = z.object({
  galleryUlid: ref(),
  reviewerUlid: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim() || null),
  name: requiredLine(
    1,
    GALLERY_LIMITS.reviewerNameMax,
    GALLERY_MESSAGES.reviewerNameRequired,
    GALLERY_MESSAGES.reviewerNameTooLong,
  ),
  email: z
    .string()
    .optional()
    .nullable()
    .transform((value) =>
      cleanSingleLineText(value ?? '')
        .trim()
        .toLowerCase(),
    )
    .pipe(
      z.union([z.literal(''), z.email({ error: GALLERY_MESSAGES.reviewerEmailInvalid }).max(255)]),
    )
    .transform((value) => (value === '' ? null : value)),
  phone: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').replace(/\D+/g, ''))
    .refine(
      (value) => value === '' || (value.length >= 10 && value.length <= 13),
      GALLERY_MESSAGES.reviewerPhoneInvalid,
    )
    .transform((value) => (value === '' ? null : value)),
  role,
});
export type SaveGalleryReviewerData = z.output<typeof saveGalleryReviewerSchema>;

export const reviewerRefSchema = z.object({ reviewerUlid: ref() });

export const issueReviewerLinkSchema = z.object({ reviewerUlid: ref(), sendEmail: checkbox });

export const galleryRefSchema = z.object({ galleryUlid: ref() });

export const setGalleryPinSchema = z.object({ galleryUlid: ref(), enabled: checkbox });

export const publishGallerySchema = z.object({ galleryUlid: ref(), notifyByEmail: checkbox });

// ---------------------------------------------------------------------------
// Escolha recebida, extras e entrega

export const reopenSelectionSchema = z.object({
  galleryUlid: ref(),
  reason: requiredText(
    GALLERY_LIMITS.reopenReasonMin,
    GALLERY_LIMITS.reopenReasonMax,
    GALLERY_MESSAGES.reopenReasonRequired,
  ),
  newDueLocal: optionalLocalDateTime,
});

/**
 * "Prorrogar prazo" (ESPEC-FASE-5, G5-D8): o novo prazo é obrigatório e vem do `datetime-local`;
 * a conversão para UTC (no fuso do cliente) e a regra "depois de agora" ficam no caso de uso.
 */
export const extendDeadlineSchema = z.object({
  galleryUlid: ref(),
  newDueLocal: optionalLocalDateTime.refine((value) => value !== null, {
    error: GALLERY_MESSAGES.extendDueRequired,
    abort: true,
  }),
  notify: checkbox,
  lockVersion: version(GALLERY_MESSAGES.staleForm),
});
export type ExtendDeadlineData = z.output<typeof extendDeadlineSchema>;

/** "Registrar escolha pela agência" (a lista colada já virou ULIDs por `parsePastedSelection`). */
export const registerSelectionSchema = z.object({
  galleryUlid: ref(),
  itemUlids: ulidList({
    min: 1,
    max: GALLERY_LIMITS.maxItems,
    empty: GALLERY_MESSAGES.registerNeedsItems,
  }),
  reason: requiredText(
    GALLERY_LIMITS.registerReasonMin,
    GALLERY_LIMITS.registerReasonMax,
    GALLERY_MESSAGES.registerReasonRequired,
  ),
  expectedSelectionVersion: version(GALLERY_MESSAGES.selectionChanged),
});

/** "Lançar cobrança no financeiro" (escolha antiga com extras e sem título, G5-D24). */
export const billLegacyExtrasSchema = z.object({ submissionUlid: ref() });

export const RELEASE_SCOPES = Object.freeze(['selection', 'all', 'items'] as const);
export type ReleaseScope = (typeof RELEASE_SCOPES)[number];

/**
 * "Liberar download": escolhidas, todas ou as marcadas. O motivo de liberar sem pagamento é
 * opcional aqui (quem decide se ele é exigido é `releaseCheck`, no caso de uso), mas, quando vem,
 * tem de 3 a 300 caracteres.
 */
export const releaseDownloadsSchema = z
  .object({
    galleryUlid: ref(),
    scope: z.enum(RELEASE_SCOPES, { error: GALLERY_MESSAGES.invalidChoice }),
    itemUlids: ulidList({
      min: 0,
      max: GALLERY_LIMITS.maxItems,
      empty: GALLERY_MESSAGES.releaseNeedsItems,
    }),
    unpaidReason: z
      .string()
      .optional()
      .nullable()
      .transform((value) => cleanMultilineText(value ?? '').trim())
      .refine((value) => {
        const length = [...value].length;
        return (
          length === 0 ||
          (length >= GALLERY_LIMITS.unpaidReasonMin && length <= GALLERY_LIMITS.unpaidReasonMax)
        );
      }, GALLERY_MESSAGES.unpaidReasonRequired)
      .transform((value) => (value === '' ? null : value)),
    expectedReleaseVersion: version(GALLERY_MESSAGES.releaseStale),
  })
  .superRefine((data, context) => {
    if (data.scope === 'items' && data.itemUlids.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['itemUlids'],
        message: GALLERY_MESSAGES.releaseNeedsItems,
      });
    }
  })
  .transform((data) => (data.scope === 'items' ? data : { ...data, itemUlids: [] }));
export type ReleaseDownloadsData = z.output<typeof releaseDownloadsSchema>;

export const resolveGalleryCommentSchema = z.object({ commentUlid: ref(), resolved: checkbox });

/** Resposta da agência a um pedido de ajuste. */
export const replyToGalleryCommentSchema = z.object({
  itemUlid: ref(),
  body: z
    .string(GALLERY_MESSAGES.commentNeedsContent)
    .transform((value) => cleanMultilineText(value).trim())
    .refine((value) => value !== '', GALLERY_MESSAGES.commentNeedsContent)
    .refine(
      (value) => [...value].length <= GALLERY_LIMITS.commentMax,
      GALLERY_MESSAGES.commentTooLong,
    ),
});

export const reactivateGallerySchema = z.object({ galleryUlid: ref(), expiresOn: optionalDay });

const confirmTitle = z
  .string(GALLERY_MESSAGES.deleteConfirmTitle)
  .transform((value) => cleanSingleLineText(value).trim())
  .refine((value) => value !== '', GALLERY_MESSAGES.deleteConfirmTitle);

/**
 * Excluir de vez: o título digitado é comparado no caso de uso com o da galeria. Com
 * `alsoPurgeMedia` ("Apagar também da biblioteca as fotos que não estão em post", G5-D16), as fotos
 * saem do servidor na mesma transação (exige `galleries.purge`).
 */
export const deleteGallerySchema = z.object({
  galleryUlid: ref(),
  confirmTitle,
  alsoPurgeMedia: checkbox,
});

// ---------------------------------------------------------------------------
// Tempo de guarda e extras pelo financeiro (ESPEC-FASE-5, G.4; trilha G2)

export const PURGE_SCOPES = Object.freeze(['raw', 'delivered', 'all'] as const);

/** "Apagar fotos agora" (galeria encerrada, título digitado). */
export const purgeGalleryMediaSchema = z.object({
  galleryUlid: ref(),
  scope: z.enum(PURGE_SCOPES, { error: GALLERY_MESSAGES.invalidChoice }),
  confirmTitle,
});

/** "Guardar até eu excluir" ligado ou desligado. */
export const galleryRetentionHoldSchema = z.object({ galleryUlid: ref(), hold: checkbox });

/** Meses de guarda vindos do formulário: vazio ou "ate-excluir" = "Até eu excluir". */
const retentionMonths = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((value, context) => {
    const text = value === undefined || value === null ? '' : String(value).trim();
    if (text === '' || text === 'ate-excluir') {
      return null;
    }
    const months = Number(text);
    if (!isRetentionMonths(months)) {
      context.addIssue({ code: 'custom', message: GALLERY_MESSAGES.retentionInvalid });
      return z.NEVER;
    }
    return months;
  });

/** A regra guardada em `settings` (`galleries.retention`); valor estranho vale como o padrão. */
export const galleryRetentionSettingSchema = z.object({
  rawMonths: retentionMonths,
  deliveredMonths: retentionMonths,
  savedAt: z.string().nullable().optional(),
  savedByUlid: z.string().nullable().optional(),
});

/** Prévia do tempo de guarda (sem gravar nada). */
export const previewGalleryRetentionSchema = z.object({
  rawMonths: retentionMonths,
  deliveredMonths: retentionMonths,
});

/**
 * "Salvar tempo de guarda": a regra, a contagem que a prévia mostrou (`confirmCount`) e a caixa
 * "Entendi que as fotos apagadas não voltam." (exigida quando a regra apaga alguma coisa).
 */
export const saveGalleryRetentionSchema = z.object({
  rawMonths: retentionMonths,
  deliveredMonths: retentionMonths,
  confirmCount: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((value) => {
      const text = value === undefined || value === null ? '' : String(value).trim();
      return /^\d{1,9}$/.test(text) ? Number(text) : null;
    }),
  acknowledge: checkbox,
});

/** Vencimento da cobrança das extras (`galleries.extras_billing`): 0 a 60 dias depois da escolha. */
export const extrasBillingSettingSchema = z.object({
  dueDays: z.coerce
    .number(GALLERY_MESSAGES.extrasDueDaysInvalid)
    .int(GALLERY_MESSAGES.extrasDueDaysInvalid)
    .min(0, GALLERY_MESSAGES.extrasDueDaysInvalid)
    .max(GALLERY_LIMITS.extrasDueDaysMax, GALLERY_MESSAGES.extrasDueDaysInvalid),
});

export const saveExtrasBillingSchema = z.object({
  dueDays: z
    .union([z.string(), z.number()], GALLERY_MESSAGES.extrasDueDaysInvalid)
    .transform((value) => String(value).trim())
    .refine((value) => /^\d{1,2}$/.test(value), GALLERY_MESSAGES.extrasDueDaysInvalid)
    .transform(Number)
    .refine(
      (value) => value >= 0 && value <= GALLERY_LIMITS.extrasDueDaysMax,
      GALLERY_MESSAGES.extrasDueDaysInvalid,
    ),
});

// ---------------------------------------------------------------------------
// Link e portal (F.5.2)

/** PIN de 6 números; aceita "482 913" (como a agência dita). Ausente = sem PIN. */
export const enterGallerySchema = z.object({
  pin: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').replace(/[\s.-]+/g, ''))
    .refine((value) => value === '' || /^\d{6}$/.test(value), GALLERY_MESSAGES.pinFormat)
    .transform((value) => (value === '' ? null : value)),
});

export const setSelectedSchema = z.object({ itemUlid: ref(), selected: checkbox });

export const setSuggestedSchema = z.object({ itemUlid: ref(), suggested: checkbox });

/** Pedido de ajuste: um atalho, um texto ou os dois. */
export const commentOnItemSchema = z
  .object({
    itemUlid: ref(),
    shortcut: z
      .union([z.enum(GalleryCommentShortcut.values), z.literal(''), z.null()])
      .optional()
      .transform((value) => (value === undefined || value === '' ? null : value)),
    body: optionalText(GALLERY_LIMITS.commentMax, GALLERY_MESSAGES.commentTooLong),
  })
  .superRefine((data, context) => {
    if (data.shortcut === null && data.body === null) {
      context.addIssue({
        code: 'custom',
        path: ['body'],
        message: GALLERY_MESSAGES.commentNeedsContent,
      });
    }
  });

/**
 * Número que a tela de revisão mostrou (pacote, preço da extra): ausente = não confere; vazio =
 * "sem limite"/"sem preço" (`null`). Torto = a página ficou velha.
 */
const expectedNullableCount = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((value) => {
    if (value === undefined) {
      return undefined;
    }
    const text = value === null ? '' : String(value).trim();
    return text === '' ? null : /^\d{1,12}$/.test(text) ? Number(text) : Number.NaN;
  })
  .refine((value) => value === undefined || value === null || Number.isSafeInteger(value), {
    error: GALLERY_MESSAGES.selectionChanged,
  });

/**
 * "Enviar minha escolha": a versão da escolha revisada e, quando a tela manda, o pacote e o preço
 * da extra que ela mostrou (mudou no meio → 409 com o valor novo).
 */
export const submitSelectionSchema = z.object({
  expectedSelectionVersion: version(GALLERY_MESSAGES.selectionChanged),
  acknowledgeExtras: checkbox,
  expectedIncludedCount: expectedNullableCount,
  expectedExtraPriceCents: expectedNullableCount,
});
