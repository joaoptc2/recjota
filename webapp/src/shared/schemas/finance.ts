import { z } from 'zod';
import { FinanceAccountKind } from '../enums/finance-account-kind';
import { FinanceAdjustmentIndex } from '../enums/finance-adjustment-index';
import { FinanceCategoryKind } from '../enums/finance-category-kind';
import { FinanceDirection } from '../enums/finance-direction';
import { FinancePaymentMethod } from '../enums/finance-payment-method';
import { FinanceTaxRegime } from '../enums/finance-tax-regime';
import {
  competenceFromMonthInput,
  daysBetween,
  FINANCE_INSTALLMENT_INTERVALS,
  FINANCE_LIMITS,
  FINANCE_MESSAGES,
  FINANCE_REMINDER_OFFSETS,
  type FinanceTaxView,
  installmentPlanProblem,
  isCalendarDate,
  isFirstOfMonth,
  isHttpsUrl,
  isValidBoletoLine,
  normalizeBoletoLine,
  normalizeReminderOffsets,
} from '../rules/finance';
import { parseBrlToCents } from '../rules/money';
import {
  normalizePixText,
  PIX_DEFAULTS,
  PIX_LIMITS,
  PIX_MESSAGES,
  validatePixKey,
} from '../rules/pix-brcode';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';
import { normalizeWhatsAppPhone } from '../rules/whatsapp';

/**
 * Entradas do financeiro (ESPEC-FASES-2-4, H.2 e H.5; passo F4-1), com as mensagens de H.2.
 * Texto livre passa pela limpeza de controles e marcas de direção (`src/shared/rules/text.ts`).
 * Registro único chega por ULID e o formato é conferido no carregamento (malformado → 404, como
 * no resto do webapp); listas de ULIDs são conferidas aqui. Dinheiro entra em BRL ("1.500,00") e
 * sai em centavos; percentual entra como "4,62" e sai em pontos-base; mês entra como "2027-01"
 * (`<input type="month">`) e sai como a competência "2027-01-01"; data entra e sai `AAAA-MM-DD`.
 * Data de crédito "não futura", cliente do a receber e direção × categoria são conferidos de novo
 * no caso de uso, que conhece "hoje" e o registro.
 */

export const FINANCE_FORM_FIELDS = Object.freeze({
  // Comuns
  clientUlid: 'clientUlid',
  entryUlid: 'entryUlid',
  accountUlid: 'accountUlid',
  categoryUlid: 'categoryUlid',
  recurrenceUlid: 'recurrenceUlid',
  paymentUlid: 'paymentUlid',
  invoiceUlid: 'invoiceUlid',
  lockVersion: 'lockVersion',
  reason: 'reason',
  // Conta
  name: 'name',
  kind: 'kind',
  isBusiness: 'isBusiness',
  bankName: 'bankName',
  openingBalance: 'openingBalance',
  openingBalanceOn: 'openingBalanceOn',
  cardClosingDay: 'cardClosingDay',
  cardDueDay: 'cardDueDay',
  // Pix, imposto e régua
  pixKey: 'pixKey',
  merchantName: 'merchantName',
  merchantCity: 'merchantCity',
  password: 'password',
  regime: 'regime',
  effectiveRate: 'effectiveRate',
  dasDueDay: 'dasDueDay',
  remindersEnabled: 'remindersEnabled',
  reminderOffsets: 'reminderOffsets',
  // Perfil de cobrança
  contactName: 'contactName',
  contactEmail: 'contactEmail',
  contactPhone: 'contactPhone',
  receiptEmailEnabled: 'receiptEmailEnabled',
  // Título
  direction: 'direction',
  counterpartyName: 'counterpartyName',
  description: 'description',
  notes: 'notes',
  jobLabel: 'jobLabel',
  amount: 'amount',
  competence: 'competence',
  firstDueOn: 'firstDueOn',
  dueOn: 'dueOn',
  spentOn: 'spentOn',
  installments: 'installments',
  downPaymentPercent: 'downPaymentPercent',
  interval: 'interval',
  clientVisible: 'clientVisible',
  boletoUrl: 'boletoUrl',
  boletoLine: 'boletoLine',
  paymentMethod: 'paymentMethod',
  quoteInstallmentUlid: 'quoteInstallmentUlid',
  // Recebimento
  idempotencyKey: 'idempotencyKey',
  expectedPaidCents: 'expectedPaidCents',
  cash: 'cash',
  charges: 'charges',
  discount: 'discount',
  paidOn: 'paidOn',
  method: 'method',
  note: 'note',
  // Nota fiscal
  number: 'number',
  issuedOn: 'issuedOn',
  accessKey: 'accessKey',
  verificationUrl: 'verificationUrl',
  taxesNote: 'taxesNote',
  entryUlids: 'entryUlids',
  visibleToClient: 'visibleToClient',
  // Fee
  dueDay: 'dueDay',
  dueMonthOffset: 'dueMonthOffset',
  startsOn: 'startsOn',
  endsOn: 'endsOn',
  adjustmentMonth: 'adjustmentMonth',
  adjustmentIndex: 'adjustmentIndex',
  monthsAhead: 'monthsAhead',
  adjustmentMode: 'adjustmentMode',
  percent: 'percent',
  newAmount: 'newAmount',
  validFrom: 'validFrom',
  lastCompetence: 'lastCompetence',
  cancelOpenAfter: 'cancelOpenAfter',
  // Cobrança
  message: 'message',
  until: 'until',
  // Exportação
  de: 'de',
  ate: 'ate',
  tipo: 'tipo',
});

/** ULID (Crockford base32, 26 caracteres). */
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Caixa de seleção: marcada chega como "on"/"true"/"1"; ausente = desmarcada. */
const checkbox = z
  .union([z.boolean(), z.string(), z.null()])
  .optional()
  .transform((value) => value === true || value === 'on' || value === 'true' || value === '1');

/** Registro por ULID (o formato é conferido no carregamento). */
function ref(message: string = FINANCE_MESSAGES.staleForm) {
  return z.string(message).trim().min(1, message);
}

/** Registro opcional por ULID ('' = nenhum). */
function optionalRef() {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => {
      const text = (value ?? '').trim();
      return text === '' ? null : text;
    });
}

/** Uma linha obrigatória, aparada, de 1 a `max` caracteres. */
function requiredLine(max: number, required: string, tooLong: string) {
  return z
    .string(required)
    .overwrite(cleanSingleLineText)
    .trim()
    .refine((value) => value.length > 0, { error: required, abort: true })
    .refine((value) => [...value].length <= max, tooLong);
}

/** Uma linha opcional, aparada; vazio = `null`. */
function optionalLine(max: number, tooLong: string) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanSingleLineText(value ?? '').trim())
    .refine((value) => [...value].length <= max, tooLong)
    .transform((value) => (value === '' ? null : value));
}

/** Várias linhas opcionais; vazio = `null`. */
function optionalText(max: number, tooLong: string) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanMultilineText(value ?? '').trim())
    .refine((value) => [...value].length <= max, tooLong)
    .transform((value) => (value === '' ? null : value));
}

/** Motivo obrigatório (cancelar, reabrir, estornar, "Nota não exigida"). */
const reason = z
  .string(FINANCE_MESSAGES.reasonRequired)
  .transform((value) => cleanMultilineText(value).trim())
  .refine((value) => {
    const length = [...value].length;
    return length >= FINANCE_LIMITS.reasonMin && length <= FINANCE_LIMITS.reasonMax;
  }, FINANCE_MESSAGES.reasonRequired);

/** Versão esperada (trava otimista): inteiro ≥ 0; ausente ou torta = a página ficou velha. */
const lockVersion = z.coerce
  .number(FINANCE_MESSAGES.staleForm)
  .int(FINANCE_MESSAGES.staleForm)
  .min(0, FINANCE_MESSAGES.staleForm);

/** Data `AAAA-MM-DD` obrigatória. */
const day = z
  .string(FINANCE_MESSAGES.invalidDate)
  .trim()
  .refine((value) => isCalendarDate(value), FINANCE_MESSAGES.invalidDate);

/** Data `AAAA-MM-DD` opcional ('' = sem data). */
const optionalDay = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').trim())
  .refine((value) => value === '' || isCalendarDate(value), FINANCE_MESSAGES.invalidDate)
  .transform((value) => (value === '' ? null : value));

/** Mês "2027-01" (ou já a competência "2027-01-01") → competência "2027-01-01". */
const competence = z
  .string(FINANCE_MESSAGES.invalidMonth)
  .trim()
  .transform((value, context) => {
    const parsed = isFirstOfMonth(value) ? value : competenceFromMonthInput(value);
    if (parsed === null) {
      context.addIssue({ code: 'custom', message: FINANCE_MESSAGES.invalidMonth });
      return z.NEVER;
    }
    return parsed;
  });

/** Mês opcional ('' = sem). */
const optionalCompetence = z
  .string()
  .optional()
  .nullable()
  .transform((value, context) => {
    const text = (value ?? '').trim();
    if (text === '') {
      return null;
    }
    const parsed = isFirstOfMonth(text) ? text : competenceFromMonthInput(text);
    if (parsed === null) {
      context.addIssue({ code: 'custom', message: FINANCE_MESSAGES.invalidMonth });
      return z.NEVER;
    }
    return parsed;
  });

/** Inteiro de `min` a `max` vindo de campo de formulário. */
function intRange(min: number, max: number, message: string) {
  return z
    .union([z.string(), z.number()], message)
    .transform((value) => String(value).trim())
    .refine((value) => /^-?\d+$/.test(value), { error: message, abort: true })
    .transform(Number)
    .refine((value) => value >= min && value <= max, message);
}

/** Inteiro opcional de `min` a `max` ('' = `null`). */
function optionalIntRange(min: number, max: number, message: string) {
  return z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((value) => (value === undefined || value === null ? '' : String(value).trim()))
    .refine(
      (value) =>
        value === '' || (/^\d+$/.test(value) && Number(value) >= min && Number(value) <= max),
      message,
    )
    .transform((value) => (value === '' ? null : Number(value)));
}

/** Valor em BRL obrigatório → centavos, de R$ 0,01 até o teto do título. */
function money(max: number = FINANCE_LIMITS.amountMaxCents) {
  return z.string(FINANCE_MESSAGES.amountRequired).transform((value, context) => {
    const parsed = parseBrlToCents(value);
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message });
      return z.NEVER;
    }
    if (parsed.cents === 0) {
      context.addIssue({ code: 'custom', message: FINANCE_MESSAGES.amountZero });
      return z.NEVER;
    }
    if (parsed.cents > max) {
      context.addIssue({ code: 'custom', message: FINANCE_MESSAGES.amountTooHigh });
      return z.NEVER;
    }
    return parsed.cents;
  });
}

/** Valor em BRL opcional (juros, desconto) → centavos ≥ 0; vazio = 0. */
const optionalMoneyOrZero = z
  .string()
  .optional()
  .nullable()
  .transform((value, context) => {
    const text = (value ?? '').trim();
    if (text === '') {
      return 0;
    }
    const parsed = parseBrlToCents(text);
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message });
      return z.NEVER;
    }
    if (parsed.cents > FINANCE_LIMITS.amountMaxCents) {
      context.addIssue({ code: 'custom', message: FINANCE_MESSAGES.amountTooHigh });
      return z.NEVER;
    }
    return parsed.cents;
  });

/**
 * Saldo inicial em BRL, com sinal (a conta pode estar no vermelho: "-350,00"); vazio = `null`.
 */
const optionalSignedMoney = z
  .string()
  .optional()
  .nullable()
  .transform((value, context) => {
    const text = (value ?? '').trim();
    if (text === '') {
      return null;
    }
    const negative = /^-/.test(text) || /^R\$\s*-/i.test(text);
    const parsed = parseBrlToCents(text.replace(/^(R\$\s*)?-\s*/i, ''));
    if (!parsed.ok) {
      context.addIssue({ code: 'custom', message: parsed.message });
      return z.NEVER;
    }
    if (parsed.cents > FINANCE_LIMITS.amountMaxCents) {
      context.addIssue({ code: 'custom', message: FINANCE_MESSAGES.amountTooHigh });
      return z.NEVER;
    }
    return negative ? -parsed.cents : parsed.cents;
  });

/**
 * Percentual "4,62" (ou "4,62%") → pontos-base (462), de `minBps` a `maxBps`; até 2 casas e vírgula
 * decimal. `optional` faz o vazio virar `null`.
 */
function percent(options: { minBps: number; maxBps: number; optional: boolean; message: string }) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value, context) => {
      const text = (value ?? '').trim().replace(/\s*%$/, '');
      if (text === '') {
        if (options.optional) {
          return null;
        }
        context.addIssue({ code: 'custom', message: options.message });
        return z.NEVER;
      }
      const match = /^(\d{1,3})(?:,(\d{1,2}))?$/.exec(text);
      if (match === null) {
        context.addIssue({ code: 'custom', message: options.message });
        return z.NEVER;
      }
      const bps = Number(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`);
      if (bps < options.minBps || bps > options.maxBps) {
        context.addIssue({ code: 'custom', message: options.message });
        return z.NEVER;
      }
      return bps;
    });
}

function choice<const V extends readonly [string, ...string[]]>(values: V) {
  return z.enum(values, { error: FINANCE_MESSAGES.invalidChoice });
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
    .refine((list) => list.length <= options.max, FINANCE_MESSAGES.staleForm)
    .refine((list) => list.every((item) => ULID_PATTERN.test(item)), FINANCE_MESSAGES.staleForm);
}

/** Link `https:` opcional ('' = sem). */
function optionalHttpsUrl(message: string) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim())
    .refine((value) => value === '' || (value.length <= 2000 && isHttpsUrl(value)), message)
    .transform((value) => (value === '' ? null : value));
}

/** Linha digitável opcional: só os dígitos, 47 ou 48 ('' = sem). */
const optionalBoletoLine = z
  .string()
  .optional()
  .nullable()
  .transform((value) => normalizeBoletoLine(value ?? ''))
  .refine((value) => value === '' || isValidBoletoLine(value), FINANCE_MESSAGES.boletoLineInvalid)
  .transform((value) => (value === '' ? null : value));

const paymentMethod = choice(FinancePaymentMethod.values);
const optionalPaymentMethod = paymentMethod
  .optional()
  .or(z.literal(''))
  .transform((value) => (value === '' || value === undefined ? null : value));

// ---------------------------------------------------------------------------
// Contas e categorias (H.2.1)

const accountFields = {
  name: requiredLine(
    FINANCE_LIMITS.accountNameMax,
    FINANCE_MESSAGES.accountNameRequired,
    FINANCE_MESSAGES.accountNameTooLong,
  ),
  kind: choice(FinanceAccountKind.values),
  isBusiness: checkbox,
  bankName: optionalLine(FINANCE_LIMITS.bankNameMax, FINANCE_MESSAGES.accountNameTooLong),
  openingBalance: optionalSignedMoney,
  openingBalanceOn: optionalDay,
  cardClosingDay: optionalIntRange(1, FINANCE_LIMITS.dueDayMax, FINANCE_MESSAGES.dayRange),
  cardDueDay: optionalIntRange(1, FINANCE_LIMITS.dueDayMax, FINANCE_MESSAGES.dayRange),
};

type AccountFieldsOutput = {
  kind: FinanceAccountKind;
  openingBalance: number | null;
  openingBalanceOn: string | null;
  cardClosingDay: number | null;
  cardDueDay: number | null;
};

/**
 * Cartão: dias de fechamento e vencimento obrigatórios, sem saldo próprio (F-D14). Conta e caixa:
 * saldo e data juntos ou nenhum (CHECK `finance_accounts_opening_balance_pair_check`), sem dias de
 * cartão (CHECK `finance_accounts_card_days_check`).
 */
function refineAccount(data: AccountFieldsOutput, context: z.RefinementCtx): void {
  if (data.kind === 'card') {
    if (data.cardClosingDay === null || data.cardDueDay === null) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.cardClosingDay],
        message: FINANCE_MESSAGES.cardDaysRequired,
      });
    }
    return;
  }
  if ((data.openingBalance === null) !== (data.openingBalanceOn === null)) {
    context.addIssue({
      code: 'custom',
      path: [FINANCE_FORM_FIELDS.openingBalance],
      message: FINANCE_MESSAGES.openingBalancePair,
    });
  }
}

function normalizeAccount<T extends AccountFieldsOutput>(data: T): T {
  return data.kind === 'card'
    ? { ...data, openingBalance: null, openingBalanceOn: null }
    : { ...data, cardClosingDay: null, cardDueDay: null };
}

/** **Cadastrar conta.** */
export const financeAccountCreateSchema = z
  .object(accountFields)
  .superRefine(refineAccount)
  .transform(normalizeAccount);
export type FinanceAccountCreateData = z.output<typeof financeAccountCreateSchema>;

/** Editar conta (a tela manda o formulário inteiro e a versão que leu). */
export const financeAccountUpdateSchema = z
  .object({ accountUlid: ref(), lockVersion, ...accountFields })
  .superRefine(refineAccount)
  .transform(normalizeAccount);
export type FinanceAccountUpdateData = z.output<typeof financeAccountUpdateSchema>;

/** Arquivar conta. */
export const financeAccountArchiveSchema = z.object({ accountUlid: ref(), lockVersion });

const categoryName = requiredLine(
  FINANCE_LIMITS.categoryNameMax,
  FINANCE_MESSAGES.categoryNameRequired,
  FINANCE_MESSAGES.categoryNameTooLong,
);

/** Nova categoria. */
export const financeCategoryCreateSchema = z.object({
  name: categoryName,
  kind: choice(FinanceCategoryKind.values),
});
export type FinanceCategoryCreateData = z.output<typeof financeCategoryCreateSchema>;

/** Renomear (a categoria de sistema só renomeia). */
export const financeCategoryRenameSchema = z.object({ categoryUlid: ref(), name: categoryName });

/** Arquivar categoria (não vale para as de sistema; o caso de uso confere). */
export const financeCategoryArchiveSchema = z.object({ categoryUlid: ref() });

// ---------------------------------------------------------------------------
// Configurações do owner: Pix, imposto e régua (H.2.1)

/**
 * **Salvar chave Pix** (só owner, com senha): a chave validada e normalizada (`validatePixKey`),
 * nome e cidade do recebedor normalizados para o BR Code (25 e 15 caracteres; vazio = o padrão
 * da RecJota) e a senha (conferida no caso de uso; nunca aparada nem guardada).
 */
export const financePixKeySchema = z
  .object({
    pixKey: z.string(PIX_MESSAGES.keyEmpty),
    merchantName: z.string().optional().nullable(),
    merchantCity: z.string().optional().nullable(),
    password: z.string(FINANCE_MESSAGES.passwordRequired).min(1, FINANCE_MESSAGES.passwordRequired),
  })
  .transform((data, context) => {
    const key = validatePixKey(data.pixKey);
    if (!key.ok) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.pixKey],
        message: key.message,
      });
      return z.NEVER;
    }
    const nameText = (data.merchantName ?? '').trim();
    const cityText = (data.merchantCity ?? '').trim();
    const merchantName =
      nameText === ''
        ? PIX_DEFAULTS.merchantName
        : normalizePixText(nameText, PIX_LIMITS.merchantNameMax);
    const merchantCity =
      cityText === ''
        ? PIX_DEFAULTS.merchantCity
        : normalizePixText(cityText, PIX_LIMITS.merchantCityMax);
    if (merchantName === '') {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.merchantName],
        message: PIX_MESSAGES.merchantNameEmpty,
      });
      return z.NEVER;
    }
    if (merchantCity === '') {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.merchantCity],
        message: PIX_MESSAGES.merchantCityEmpty,
      });
      return z.NEVER;
    }
    return {
      keyType: key.type,
      key: key.key,
      merchantName,
      merchantCity,
      password: data.password,
    };
  });
export type FinancePixKeyData = z.output<typeof financePixKeySchema>;

/**
 * Imposto (ESPEC-FASE-5, D-D6 a D-D9): o regime tributário (Simples Nacional ou outro), a alíquota
 * efetiva em % (0 a 100, até 2 casas) e o dia do vencimento (padrão 20).
 *
 * - A alíquota **pode ficar em branco** (D-D7): vazio vira `null` ("não informada") e a provisão do
 *   imposto fica "indisponível" no fluxo de caixa. Nunca vira zero nem um número inventado; `0` é
 *   valor informado.
 * - O regime fora da lista é recusado (formulário forjado). Ausente ou vazio (formulário de antes da
 *   Fase 5) vira `null`, e o caso de uso mantém o que já está salvo.
 */
export const financeTaxSettingsSchema = z.object({
  regime: z
    .string()
    .optional()
    .nullable()
    .transform((value, context) => {
      const text = (value ?? '').trim();
      if (text === '') {
        return null;
      }
      if (!(FinanceTaxRegime.values as readonly string[]).includes(text)) {
        context.addIssue({ code: 'custom', message: FINANCE_MESSAGES.invalidChoice });
        return z.NEVER;
      }
      return text as FinanceTaxRegime;
    }),
  effectiveRate: percent({
    minBps: 0,
    maxBps: 10_000,
    optional: true,
    message: FINANCE_MESSAGES.taxRateInvalid,
  }),
  dasDueDay: optionalIntRange(1, FINANCE_LIMITS.dueDayMax, FINANCE_MESSAGES.dayRange).transform(
    (value) => value ?? FINANCE_LIMITS.dasDueDayDefault,
  ),
});
export type FinanceTaxSettingsData = z.output<typeof financeTaxSettingsSchema>;

/**
 * O JSON gravado em `settings` (linha da agência, chave `finance.tax`). O `regime` é **opcional** no
 * parse: o JSON de antes da Fase 5 não tem a chave e continua legível (D.3; nada de `.default()`
 * aqui, senão a alíquota salva poderia sumir como "ilegível"). Ausente vale o padrão na leitura.
 */
export const storedFinanceTaxSchema = z.object({
  effectiveRateBps: z.number().int().min(0).max(10_000).nullable(),
  dasDueDay: z.number().int().min(1).max(31),
  regime: z.enum(FinanceTaxRegime.values).optional(),
});

/**
 * Lê o JSON de `finance.tax`: `null` quando não há valor ou ele é ilegível (quem chama usa o padrão
 * e registra o aviso). `storedRegime` é o regime **gravado** (`null` no JSON antigo), para o
 * histórico distinguir "escolheu Simples" de "nunca escolheu" (D-D9); `tax.regime` já vem resolvido.
 */
export function parseStoredFinanceTax(
  value: unknown,
): { tax: FinanceTaxView; storedRegime: FinanceTaxRegime | null } | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = storedFinanceTaxSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  return {
    tax: {
      regime: parsed.data.regime ?? FinanceTaxRegime.default,
      effectiveRateBps: parsed.data.effectiveRateBps,
      dasDueDay: parsed.data.dasDueDay,
    },
    storedRegime: parsed.data.regime ?? null,
  };
}

/** Régua: ligada ou não, e os dias (−3, 0, 3, 10); ligada sem nenhum dia não vale. */
export const financeReminderSettingsSchema = z
  .object({
    remindersEnabled: checkbox,
    reminderOffsets: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .nullable()
      .transform((value, context) => {
        const list =
          value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
        const numbers = list.map((item) => Number(item.trim()));
        if (
          numbers.some(
            (number) => !(FINANCE_REMINDER_OFFSETS as readonly number[]).includes(number),
          )
        ) {
          context.addIssue({ code: 'custom', message: FINANCE_MESSAGES.invalidChoice });
          return z.NEVER;
        }
        return normalizeReminderOffsets(numbers);
      }),
  })
  .superRefine((data, context) => {
    if (data.remindersEnabled && data.reminderOffsets.length === 0) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.reminderOffsets],
        message: FINANCE_MESSAGES.remindersNoneChosen,
      });
    }
  });
export type FinanceReminderSettingsData = z.output<typeof financeReminderSettingsSchema>;

// ---------------------------------------------------------------------------
// Contato de cobrança do cliente (H.5, `profiles.ts`)

/** **Editar contato de cobrança**: e-mail em minúsculas e telefone só com dígitos e DDI. */
export const financeClientProfileSchema = z.object({
  clientUlid: ref(FINANCE_MESSAGES.clientRequired),
  contactName: optionalLine(FINANCE_LIMITS.contactNameMax, FINANCE_MESSAGES.counterpartyTooLong),
  contactEmail: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim().toLowerCase())
    .refine(
      (value) =>
        value === '' ||
        (value.length <= FINANCE_LIMITS.contactEmailMax && EMAIL_PATTERN.test(value)),
      'Informe um e-mail válido, como financeiro@empresa.com.br.',
    )
    .transform((value) => (value === '' ? null : value)),
  contactPhone: z
    .string()
    .optional()
    .nullable()
    .transform((value) => normalizeWhatsAppPhone(value))
    .refine(
      (value) => value === '' || /^\d{10,15}$/.test(value),
      'Informe o WhatsApp com DDD, como (81) 99999-0000.',
    )
    .transform((value) => (value === '' ? null : value)),
  remindersEnabled: checkbox,
  receiptEmailEnabled: checkbox,
});
export type FinanceClientProfileData = z.output<typeof financeClientProfileSchema>;

// ---------------------------------------------------------------------------
// Títulos (H.2.2-C e H.5)

const description = requiredLine(
  FINANCE_LIMITS.descriptionMax,
  FINANCE_MESSAGES.descriptionRequired,
  FINANCE_MESSAGES.descriptionTooLong,
);

/**
 * **Novo a receber** / **Novo a pagar**: um título ou um plano de parcelas (1 a 36, sinal em %,
 * intervalo). Cliente obrigatório no a receber; com mais de uma parcela, o boleto entra depois,
 * em cada parcela. No cartão, o vencimento é o da fatura (`cardDueDate` sobre `spentOn`, no caso
 * de uso).
 */
export const financeEntryCreateSchema = z
  .object({
    direction: choice(FinanceDirection.values),
    clientUlid: optionalRef(),
    counterpartyName: optionalLine(
      FINANCE_LIMITS.counterpartyNameMax,
      FINANCE_MESSAGES.counterpartyTooLong,
    ),
    categoryUlid: ref(FINANCE_MESSAGES.categoryRequired),
    accountUlid: optionalRef(),
    description,
    notes: optionalText(FINANCE_LIMITS.notesMax, FINANCE_MESSAGES.notesTooLong),
    jobLabel: optionalLine(FINANCE_LIMITS.jobLabelMax, FINANCE_MESSAGES.jobLabelTooLong),
    amount: money(),
    competence,
    firstDueOn: day,
    spentOn: optionalDay,
    installments: optionalIntRange(
      1,
      FINANCE_LIMITS.installmentsMax,
      FINANCE_MESSAGES.installmentsRange,
    ).transform((value) => value ?? 1),
    downPaymentPercent: percent({
      minBps: 0,
      maxBps: 10_000,
      optional: true,
      message: 'Informe o sinal em %, de 0 a 100, como 30.',
    }).transform((value) => value ?? 0),
    interval: choice(FINANCE_INSTALLMENT_INTERVALS)
      .optional()
      .transform((value) => value ?? 'monthly'),
    clientVisible: checkbox,
    boletoUrl: optionalHttpsUrl(FINANCE_MESSAGES.boletoUrlInvalid),
    boletoLine: optionalBoletoLine,
    paymentMethod: optionalPaymentMethod,
  })
  .superRefine((data, context) => {
    if (data.direction === 'receivable' && data.clientUlid === null) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.clientUlid],
        message: FINANCE_MESSAGES.clientRequired,
      });
    }
    const problem = installmentPlanProblem(data.amount, data.installments, data.downPaymentPercent);
    if (problem !== null) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.installments],
        message: problem,
      });
    }
    if (data.installments > 1 && (data.boletoUrl !== null || data.boletoLine !== null)) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.boletoUrl],
        message: FINANCE_MESSAGES.boletoWithInstallments,
      });
    }
  })
  .transform((data) =>
    // O a pagar não vai para o portal nem para o link (só o a receber tem cliente que paga).
    data.direction === 'payable' ? { ...data, clientVisible: false } : data,
  );
export type FinanceEntryCreateData = z.output<typeof financeEntryCreateSchema>;

/** Editar título (com a versão que a tela leu; 409 com o estado atual se mudou). */
export const financeEntryUpdateSchema = z.object({
  entryUlid: ref(),
  lockVersion,
  counterpartyName: optionalLine(
    FINANCE_LIMITS.counterpartyNameMax,
    FINANCE_MESSAGES.counterpartyTooLong,
  ),
  categoryUlid: ref(FINANCE_MESSAGES.categoryRequired),
  accountUlid: optionalRef(),
  description,
  notes: optionalText(FINANCE_LIMITS.notesMax, FINANCE_MESSAGES.notesTooLong),
  jobLabel: optionalLine(FINANCE_LIMITS.jobLabelMax, FINANCE_MESSAGES.jobLabelTooLong),
  amount: money(),
  competence,
  dueOn: day,
  clientVisible: checkbox,
  boletoUrl: optionalHttpsUrl(FINANCE_MESSAGES.boletoUrlInvalid),
  boletoLine: optionalBoletoLine,
  paymentMethod: optionalPaymentMethod,
});
export type FinanceEntryUpdateData = z.output<typeof financeEntryUpdateSchema>;

/** Cancelar (motivo obrigatório) e reabrir (motivo obrigatório). */
export const financeEntryCancelSchema = z.object({ entryUlid: ref(), lockVersion, reason });
export const financeEntryReopenSchema = z.object({ entryUlid: ref(), lockVersion, reason });

/** **Definir vencimento** da parcela "na entrega" do orçamento (F4-8). */
export const financeInstallmentDueDateSchema = z.object({
  quoteInstallmentUlid: ref(),
  dueOn: day,
});

// ---------------------------------------------------------------------------
// Recebimento e estorno (H.2.2-D e E)

/**
 * **Registrar recebimento**: a chave de idempotência (UUID gerado a cada abertura do formulário),
 * o recebido que a tela mostrou (`expectedPaidCents`, 409 se mudou), o valor, a data do crédito,
 * a conta, a forma e, opcionais, juros/multa e desconto (vazios = 0).
 */
export const financePaymentSchema = z.object({
  entryUlid: ref(),
  idempotencyKey: z
    .string(FINANCE_MESSAGES.staleForm)
    .trim()
    .toLowerCase()
    .refine((value) => UUID_PATTERN.test(value), FINANCE_MESSAGES.staleForm),
  expectedPaidCents: z.coerce
    .number(FINANCE_MESSAGES.staleForm)
    .int(FINANCE_MESSAGES.staleForm)
    .min(0, FINANCE_MESSAGES.staleForm),
  cash: money(),
  charges: optionalMoneyOrZero,
  discount: optionalMoneyOrZero,
  paidOn: day,
  accountUlid: ref(FINANCE_MESSAGES.accountRequired),
  method: paymentMethod,
  note: optionalText(
    FINANCE_LIMITS.paymentNoteMax,
    `Use até ${FINANCE_LIMITS.paymentNoteMax} caracteres na observação.`,
  ),
});
export type FinancePaymentData = z.output<typeof financePaymentSchema>;

/** **Estornar** (motivo obrigatório). */
export const financePaymentVoidSchema = z.object({ paymentUlid: ref(), reason });

// ---------------------------------------------------------------------------
// Nota fiscal (H.2.2-G)

/** **Registrar nota emitida**: uma nota cobre um ou vários títulos do mesmo cliente. */
export const financeInvoiceSchema = z.object({
  clientUlid: ref(FINANCE_MESSAGES.clientRequired),
  number: requiredLine(
    FINANCE_LIMITS.invoiceNumberMax,
    FINANCE_MESSAGES.invoiceNumberRequired,
    `Use até ${FINANCE_LIMITS.invoiceNumberMax} caracteres no número da nota.`,
  ),
  issuedOn: day,
  amount: money(),
  accessKey: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').replace(/\s+/g, '').toUpperCase())
    .refine(
      (value) =>
        value === '' ||
        (value.length <= FINANCE_LIMITS.invoiceAccessKeyMax && /^[0-9A-Z]+$/.test(value)),
      'A chave de acesso tem só números e letras. Copie direto do Emissor Nacional.',
    )
    .transform((value) => (value === '' ? null : value)),
  verificationUrl: optionalHttpsUrl(FINANCE_MESSAGES.invoiceUrlInvalid),
  taxesNote: optionalText(
    FINANCE_LIMITS.invoiceTaxesNoteMax,
    `Use até ${FINANCE_LIMITS.invoiceTaxesNoteMax} caracteres na observação dos impostos.`,
  ),
  entryUlids: ulidList({
    min: 1,
    max: FINANCE_LIMITS.invoiceEntriesMax,
    empty: FINANCE_MESSAGES.invoiceEntriesRequired,
  }),
  visibleToClient: checkbox,
});
export type FinanceInvoiceData = z.output<typeof financeInvoiceSchema>;

/** Cancelar nota (motivo obrigatório). */
export const financeInvoiceCancelSchema = z.object({ invoiceUlid: ref(), reason });

/** **Nota não exigida** (motivo obrigatório) e o desfazer. */
export const financeInvoiceWaiveSchema = z.object({ entryUlid: ref(), reason });
export const financeInvoiceClearWaiverSchema = z.object({ entryUlid: ref() });

// ---------------------------------------------------------------------------
// Fee mensal (H.2.2-B)

/**
 * **Criar fee mensal**: valor, dia (1 a 31; 31 = último), mês do serviço ou seguinte, primeiro e
 * último mês, reajuste (mês e índice; "Sem reajuste" dispensa o mês), conta prevista, forma e
 * quantos meses à frente (0 a 6, padrão 2).
 */
export const financeRecurrenceCreateSchema = z
  .object({
    clientUlid: ref(FINANCE_MESSAGES.clientRequired),
    description,
    amount: money(),
    categoryUlid: ref(FINANCE_MESSAGES.categoryRequired),
    accountUlid: optionalRef(),
    dueDay: intRange(1, FINANCE_LIMITS.dueDayMax, FINANCE_MESSAGES.dayRange),
    dueMonthOffset: intRange(0, 1, FINANCE_MESSAGES.invalidChoice),
    startsOn: competence,
    endsOn: optionalCompetence,
    adjustmentMonth: optionalIntRange(1, 12, FINANCE_MESSAGES.adjustmentMonthRequired),
    adjustmentIndex: choice(FinanceAdjustmentIndex.values)
      .optional()
      .transform((value) => value ?? 'none'),
    paymentMethod: paymentMethod.optional().transform((value) => value ?? 'pix'),
    monthsAhead: optionalIntRange(
      0,
      FINANCE_LIMITS.monthsAheadMax,
      `Escolha de 0 a ${FINANCE_LIMITS.monthsAheadMax} meses.`,
    ).transform((value) => value ?? FINANCE_LIMITS.monthsAheadDefault),
  })
  .superRefine((data, context) => {
    if (data.endsOn !== null && data.endsOn < data.startsOn) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.endsOn],
        message: FINANCE_MESSAGES.recurrenceEndBeforeStart,
      });
    }
    if (data.adjustmentIndex !== 'none' && data.adjustmentMonth === null) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.adjustmentMonth],
        message: FINANCE_MESSAGES.adjustmentMonthRequired,
      });
    }
  })
  .transform((data) =>
    data.adjustmentIndex === 'none' ? { ...data, adjustmentMonth: null } : data,
  );
export type FinanceRecurrenceCreateData = z.output<typeof financeRecurrenceCreateSchema>;

/** **Aplicar reajuste**: por percentual (> 0, até 100%) ou por valor novo, a partir de um mês. */
export const financeRecurrenceAdjustSchema = z
  .object({
    recurrenceUlid: ref(),
    lockVersion,
    adjustmentMode: z
      .enum(['percent', 'amount'], { error: FINANCE_MESSAGES.adjustmentRequired })
      .optional()
      .transform((value) => value ?? 'percent'),
    percent: percent({
      minBps: 1,
      maxBps: 10_000,
      optional: true,
      message: 'Informe o percentual do reajuste, como 4,62.',
    }),
    newAmount: z.string().optional().nullable(),
    validFrom: competence,
  })
  .transform((data, context) => {
    if (data.adjustmentMode === 'percent') {
      if (data.percent === null) {
        context.addIssue({
          code: 'custom',
          path: [FINANCE_FORM_FIELDS.percent],
          message: FINANCE_MESSAGES.adjustmentRequired,
        });
        return z.NEVER;
      }
      return {
        recurrenceUlid: data.recurrenceUlid,
        lockVersion: data.lockVersion,
        mode: 'percent' as const,
        percentBps: data.percent,
        newAmountCents: null,
        validFrom: data.validFrom,
      };
    }
    const parsed = money().safeParse(data.newAmount ?? '');
    if (!parsed.success) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.newAmount],
        message: parsed.error.issues[0]?.message ?? FINANCE_MESSAGES.adjustmentRequired,
      });
      return z.NEVER;
    }
    return {
      recurrenceUlid: data.recurrenceUlid,
      lockVersion: data.lockVersion,
      mode: 'amount' as const,
      percentBps: null,
      newAmountCents: parsed.data,
      validFrom: data.validFrom,
    };
  });
export type FinanceRecurrenceAdjustData = z.output<typeof financeRecurrenceAdjustSchema>;

/** Pausar e retomar. */
export const financeRecurrenceToggleSchema = z.object({ recurrenceUlid: ref(), lockVersion });

/** **Encerrar fee**: o último mês e se cancela as parcelas em aberto depois dele. */
export const financeRecurrenceEndSchema = z.object({
  recurrenceUlid: ref(),
  lockVersion,
  lastCompetence: competence,
  cancelOpenAfter: checkbox,
});

// ---------------------------------------------------------------------------
// Cobrança (folha Cobrar, H.7) e "Já paguei" (H.2.5)

/** Emitir link (WhatsApp, e-mail, copiar) e revogar os links de um título. */
export const financeChargeEntrySchema = z.object({ entryUlid: ref() });

/** **Registrar contato** (nota livre do histórico de cobrança). */
export const financeCollectionNoteSchema = z.object({
  entryUlid: ref(),
  message: z
    .string('Escreva o que foi combinado com o cliente.')
    .transform((value) => cleanMultilineText(value).trim())
    .refine((value) => {
      const length = [...value].length;
      return length >= 1 && length <= FINANCE_LIMITS.collectionMessageMax;
    }, `Escreva o que foi combinado com o cliente (até ${FINANCE_LIMITS.collectionMessageMax} caracteres).`),
});

/** **Pausar lembretes** até uma data (inclusive) ou sem prazo ('' = sem prazo). */
export const financePauseRemindersSchema = z.object({ entryUlid: ref(), until: optionalDay });

/** **Avisar que paguei** (página pública e portal): recado opcional. */
export const financePayerNoticeSchema = z.object({
  message: optionalText(
    FINANCE_LIMITS.payerMessageMax,
    `Use até ${FINANCE_LIMITS.payerMessageMax} caracteres no recado.`,
  ),
});

// ---------------------------------------------------------------------------
// Exportação (H.7: `GET /api/financeiro/exportar?de=&ate=&tipo=`)

export const FINANCE_EXPORT_KINDS = Object.freeze(['movimentos', 'titulos'] as const);
export type FinanceExportKind = (typeof FINANCE_EXPORT_KINDS)[number];

/** Período (até 5 anos, de ≤ até) e o tipo do CSV. */
export const financeExportQuerySchema = z
  .object({
    de: day,
    ate: day,
    tipo: choice(FINANCE_EXPORT_KINDS),
  })
  .superRefine((data, context) => {
    // A data inválida (31/02) já tem o erro do campo e não chega a `daysBetween` (lançaria).
    if (!isCalendarDate(data.de) || !isCalendarDate(data.ate)) {
      return;
    }
    if (data.de > data.ate || daysBetween(data.de, data.ate) > FINANCE_LIMITS.exportMaxDays) {
      context.addIssue({
        code: 'custom',
        path: [FINANCE_FORM_FIELDS.de],
        message: FINANCE_MESSAGES.exportRange,
      });
    }
  });
export type FinanceExportQuery = z.output<typeof financeExportQuerySchema>;
