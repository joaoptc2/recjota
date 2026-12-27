import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { verifyPassword } from '@/server/auth/password';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { financeAccountPolicy, settingPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import { NotificationType, settings, users } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { RateLimitedError, ValidationError } from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { createLogger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { activeOwners } from '@/server/modules/notifications/recipients';
import { insertNotification } from '@/server/modules/notifications/records';
import {
  FinanceEventEntity,
  FinanceEventType,
  FinancePixKeyType,
  FinanceTaxRegime,
} from '@/shared/enums';
import { FINANCE_ROUTES } from '@/shared/finance-view';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import {
  FINANCE_LIMITS,
  FINANCE_MESSAGES,
  FINANCE_REMINDER_OFFSETS,
  type FinanceTaxView,
  normalizeReminderOffsets,
} from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { formatPixKey, maskPixKey } from '@/shared/rules/pix-brcode';
import {
  financePixKeySchema,
  financeReminderSettingsSchema,
  financeTaxSettingsSchema,
  parseStoredFinanceTax,
} from '@/shared/schemas/finance';
import { financeActor, recordFinanceEvent } from './events';

/**
 * Configurações do financeiro (ESPEC-FASES-2-4, H.2.1, H.3.3, H.5 e H.9; passo F4-3): a chave Pix
 * das cobranças, o imposto (regime, alíquota efetiva e dia do vencimento) e a régua de lembretes. Ficam em
 * `settings` (linha da agência, `client_id` nulo), nas chaves `finance.pix`, `finance.tax` e
 * `finance.reminders` — fora de `AGENCY_SETTING_KEYS`, que é a lista da marca com cache próprio.
 *
 * - Só o owner muda (`settingPolicy.manageFinance` = `billing.manage`); o admin lê (vê a chave, não
 *   troca).
 * - A troca da chave Pix é o ponto de fraude (H.9): pede a **senha** de quem troca (limite de 5
 *   tentativas a cada 15 minutos por pessoa), grava o evento `pix_key_changed` só com a chave
 *   mascarada (os 4 últimos), notifica **todos** os owners ativos (notificação no banco na
 *   transação e e-mail `finance-pix-key-changed` depois do commit; sem push, que exige cliente).
 * - A Fase 4 não usa o `activity_log` (A.6 vence H.5): o histórico das configurações fica em
 *   `finance_events` (entidade `settings`).
 * - Imposto (ESPEC-FASE-5, D-D6 a D-D9; decisão 8 do dono): o regime mora no mesmo JSON
 *   (`finance.tax.regime`, **sem migration**); ausente vale Simples Nacional na leitura. A alíquota
 *   pode ficar em branco (a provisão fica "indisponível"); o nome do imposto segue o regime ("DAS" ou
 *   "imposto"). Mudou alíquota ou dia → `tax_rate_changed`; só o regime → `updated`; o regime vai no
 *   antes e no depois dos dois.
 */

const log = createLogger({ component: 'finance-settings' });

export const FINANCE_SETTING_KEYS = Object.freeze({
  pix: 'finance.pix',
  tax: 'finance.tax',
  reminders: 'finance.reminders',
});

type FinanceSettingKey = (typeof FINANCE_SETTING_KEYS)[keyof typeof FINANCE_SETTING_KEYS];

const storedPixSchema = z.object({
  keyType: z.enum(FinancePixKeyType.values),
  key: z.string().min(1),
  merchantName: z.string().min(1),
  merchantCity: z.string().min(1),
  updatedAt: z.string().nullable().optional(),
  updatedByUlid: z.string().nullable().optional(),
});

const storedRemindersSchema = z.object({
  enabled: z.boolean(),
  offsets: z.array(z.number().int()),
});

export type FinancePixSettings = z.output<typeof storedPixSchema>;
/** O imposto com o regime já resolvido (o JSON antigo, sem regime, lê Simples Nacional). */
export type FinanceTaxSettings = FinanceTaxView;
export interface FinanceReminderSettings {
  enabled: boolean;
  offsets: number[];
}

export interface FinanceSettings {
  /** `null` enquanto ninguém configurou a chave (sem Pix nas cobranças). */
  pix: FinancePixSettings | null;
  tax: FinanceTaxSettings;
  reminders: FinanceReminderSettings;
}

export const FINANCE_SETTINGS_DEFAULTS: Readonly<Omit<FinanceSettings, 'pix'>> = Object.freeze({
  /**
   * Sem alíquota informada, a provisão do imposto fica "indisponível" (nunca zero). Regime padrão:
   * Simples Nacional (decisão 8 do dono). Nenhuma alíquota é sugerida (D-D7).
   */
  tax: Object.freeze({
    regime: FinanceTaxRegime.default,
    effectiveRateBps: null,
    dasDueDay: FINANCE_LIMITS.dasDueDayDefault,
  }),
  reminders: Object.freeze({ enabled: true, offsets: [...FINANCE_REMINDER_OFFSETS] }),
});

function parseStored<T>(key: string, schema: z.ZodType<T>, value: unknown): T | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    log.warn({ key }, 'Configuração do financeiro ilegível: usando o padrão');
    return null;
  }
  return parsed.data;
}

/** O `finance.tax` gravado: o imposto resolvido e o regime gravado (`null` no JSON antigo). */
function parseStoredTax(
  value: unknown,
): { tax: FinanceTaxSettings; storedRegime: FinanceTaxRegime | null } | null {
  const parsed = parseStoredFinanceTax(value);
  if (parsed === null && value !== null && value !== undefined) {
    log.warn(
      { key: FINANCE_SETTING_KEYS.tax },
      'Configuração do financeiro ilegível: usando o padrão',
    );
  }
  return parsed;
}

async function readRaw(
  db: DbOrTx,
  key: FinanceSettingKey,
  options: { forUpdate?: boolean } = {},
): Promise<unknown> {
  const query = db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.key, key), isNull(settings.clientId)))
    .limit(1);
  const [row] = options.forUpdate ? await query.for('update') : await query;
  return row?.value ?? null;
}

async function writeRaw(db: DbOrTx, key: FinanceSettingKey, value: unknown): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value, clientId: null })
    .onConflictDoUpdate({
      target: [settings.key, settings.clientId],
      set: { value, updatedAt: new Date() },
    });
}

/** As configurações como estão (padrões quando faltam ou estão ilegíveis). Sem checagem: interno. */
export async function getFinanceSettings(db: DbOrTx = getDb()): Promise<FinanceSettings> {
  const [pix, tax, reminders] = await Promise.all([
    readRaw(db, FINANCE_SETTING_KEYS.pix),
    readRaw(db, FINANCE_SETTING_KEYS.tax),
    readRaw(db, FINANCE_SETTING_KEYS.reminders),
  ]);
  const storedReminders = parseStored(
    FINANCE_SETTING_KEYS.reminders,
    storedRemindersSchema,
    reminders,
  );
  return {
    pix: parseStored(FINANCE_SETTING_KEYS.pix, storedPixSchema, pix),
    tax: parseStoredTax(tax)?.tax ?? { ...FINANCE_SETTINGS_DEFAULTS.tax },
    reminders:
      storedReminders === null
        ? { enabled: true, offsets: [...FINANCE_REMINDER_OFFSETS] }
        : {
            enabled: storedReminders.enabled,
            offsets: normalizeReminderOffsets(storedReminders.offsets),
          },
  };
}

export interface FinanceSettingsView {
  /** Só o owner muda Pix, imposto e régua. */
  canManage: boolean;
  pix: {
    keyType: FinancePixKeyType;
    keyTypeLabel: string;
    /** A chave formatada para ler (o admin vê; só o owner troca). */
    keyFormatted: string;
    keyMasked: string;
    merchantName: string;
    merchantCity: string;
  } | null;
  tax: FinanceTaxSettings & {
    /** "Simples Nacional" ou "Outro regime". */
    regimeLabel: string;
    /** "DAS" no Simples, "imposto" em outro regime (D-D8). */
    taxName: 'DAS' | 'imposto';
  };
  reminders: FinanceReminderSettings;
}

/** Configurações para a tela (owner e admin: `finance.view` global, como as contas). */
export async function readFinanceSettings(ctx: RequestContext): Promise<FinanceSettingsView> {
  assertCan(ctx, financeAccountPolicy, 'viewAny');
  const current = await getFinanceSettings();
  return {
    canManage: can(ctx, settingPolicy, 'manageFinance'),
    pix:
      current.pix === null
        ? null
        : {
            keyType: current.pix.keyType,
            keyTypeLabel: FinancePixKeyType.label(current.pix.keyType),
            keyFormatted: formatPixKey(current.pix.keyType, current.pix.key),
            keyMasked: maskPixKey(current.pix.key),
            merchantName: current.pix.merchantName,
            merchantCity: current.pix.merchantCity,
          },
    tax: {
      ...current.tax,
      regimeLabel: FinanceTaxRegime.label(current.tax.regime),
      taxName: FinanceTaxRegime.taxName(current.tax.regime),
    },
    reminders: current.reminders,
  };
}

async function assertPassword(userId: number, password: string): Promise<void> {
  const [row] = await getDb()
    .select({ password: users.password })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const valid = row?.password ? await verifyPassword(row.password, password) : false;
  if (!valid) {
    throw ValidationError.field('password', FINANCE_MESSAGES.wrongPassword);
  }
}

/**
 * **Salvar chave Pix** (só owner, com senha). Devolve a mensagem da tela; se o aviso por e-mail não
 * entrar na fila (Redis fora), a chave fica salva e a mensagem diz para avisar os outros owners.
 */
export async function savePixKey(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; ownersNotified: number }> {
  assertCan(ctx, settingPolicy, 'manageFinance');
  const actor = requireContextUser(ctx);
  const data = parseInput(financePixKeySchema, input);
  const limit = await consumeRateLimit(RATE_LIMITS.financePixKey, `user:${actor.id}`);
  if (limit.limited) {
    throw new RateLimitedError(limit.retryAfterSeconds, FINANCE_CORE_MESSAGES.pixTooManyAttempts);
  }
  await assertPassword(actor.id, data.password);
  const outbox = new MailOutbox();
  const owners = await withTransaction(async (tx) => {
    const now = await dbClock(tx);
    const before = parseStored(
      FINANCE_SETTING_KEYS.pix,
      storedPixSchema,
      await readRaw(tx, FINANCE_SETTING_KEYS.pix, { forUpdate: true }),
    );
    const stored: FinancePixSettings = {
      keyType: data.keyType,
      key: data.key,
      merchantName: data.merchantName,
      merchantCity: data.merchantCity,
      updatedAt: now.toISOString(),
      updatedByUlid: actor.ulid,
    };
    await writeRaw(tx, FINANCE_SETTING_KEYS.pix, stored);
    const masked = maskPixKey(data.key);
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Settings,
      entityUlid: null,
      clientUlid: null,
      event: FinanceEventType.PixKeyChanged,
      actor: financeActor(ctx),
      before:
        before === null
          ? null
          : {
              keyType: before.keyType,
              keyMasked: maskPixKey(before.key),
              merchantName: before.merchantName,
              merchantCity: before.merchantCity,
            },
      after: {
        keyType: data.keyType,
        keyMasked: masked,
        merchantName: data.merchantName,
        merchantCity: data.merchantCity,
      },
    });
    const recipients = await activeOwners(tx);
    const settingsUrl = new URL(FINANCE_ROUTES.settings, getEnv().APP_URL).toString();
    for (const owner of recipients) {
      await insertNotification(tx, NotificationType.FinancePixKeyChanged, owner.id, {
        changed_by_ulid: actor.ulid,
        changed_by_name: actor.name,
        key_type: data.keyType,
        key_masked: masked,
      });
      outbox.add('finance-pix-key-changed', owner.email, {
        recipientName: owner.name,
        changedByName: actor.name,
        keyTypeLabel: FinancePixKeyType.label(data.keyType),
        keyMasked: masked,
        merchantName: data.merchantName,
        merchantCity: data.merchantCity,
        changedAt: now.toISOString(),
        timezone: AGENCY_TIMEZONE,
        settingsUrl,
      });
    }
    return recipients.length;
  });
  const flushed = await outbox.flush();
  return {
    message:
      flushed.mails.failed > 0
        ? 'Chave Pix salva, mas o aviso por e-mail aos proprietários não saiu agora. Avise os outros proprietários pelo canal interno.'
        : FINANCE_MESSAGES.pixSaved,
    ownersNotified: owners,
  };
}

/** O imposto no histórico (`finance_events`): só regime, alíquota e dia, nunca texto livre. */
function taxSnapshot(
  regime: FinanceTaxRegime | null,
  tax: { effectiveRateBps: number | null; dasDueDay: number },
) {
  return { regime, effectiveRateBps: tax.effectiveRateBps, dasDueDay: tax.dasDueDay };
}

/**
 * **Salvar imposto** (só owner; admin e gestor → 403): regime, alíquota efetiva (pode ficar em
 * branco) e dia do vencimento. Trava a linha `finance.tax` (`FOR UPDATE`; criada antes, se ainda
 * não existe, para dois owners salvando ao mesmo tempo também se enfileirarem na primeira vez).
 * Regime ausente no formulário mantém o salvo. Histórico (D-D9): alíquota ou dia mudaram →
 * `tax_rate_changed`; só o regime → `updated` (o JSON antigo, sem regime, conta como regime
 * mudado na primeira vez que alguém salva); nada mudou → nenhum evento.
 */
export async function saveTaxSettings(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; tax: FinanceTaxSettings }> {
  assertCan(ctx, settingPolicy, 'manageFinance');
  const data = parseInput(financeTaxSettingsSchema, input);
  const tax = await withTransaction(async (tx) => {
    await tx
      .insert(settings)
      .values({
        key: FINANCE_SETTING_KEYS.tax,
        value: {
          effectiveRateBps: FINANCE_SETTINGS_DEFAULTS.tax.effectiveRateBps,
          dasDueDay: FINANCE_SETTINGS_DEFAULTS.tax.dasDueDay,
        },
        clientId: null,
      })
      .onConflictDoNothing();
    const stored = parseStoredTax(await readRaw(tx, FINANCE_SETTING_KEYS.tax, { forUpdate: true }));
    const before = stored?.tax ?? FINANCE_SETTINGS_DEFAULTS.tax;
    const beforeRegime = stored?.storedRegime ?? null;
    const next: FinanceTaxSettings = {
      regime: data.regime ?? before.regime,
      effectiveRateBps: data.effectiveRate,
      dasDueDay: data.dasDueDay,
    };
    await writeRaw(tx, FINANCE_SETTING_KEYS.tax, {
      effectiveRateBps: next.effectiveRateBps,
      dasDueDay: next.dasDueDay,
      regime: next.regime,
    });
    const rateOrDayChanged =
      before.effectiveRateBps !== next.effectiveRateBps || before.dasDueDay !== next.dasDueDay;
    const regimeChanged = beforeRegime !== next.regime;
    if (rateOrDayChanged || regimeChanged) {
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Settings,
        entityUlid: null,
        clientUlid: null,
        event: rateOrDayChanged ? FinanceEventType.TaxRateChanged : FinanceEventType.Updated,
        actor: financeActor(ctx),
        before: taxSnapshot(beforeRegime, before),
        after: taxSnapshot(next.regime, next),
      });
    }
    return next;
  });
  return {
    message:
      tax.effectiveRateBps === null
        ? FINANCE_CORE_MESSAGES.taxSavedWithoutRate(FinanceTaxRegime.taxName(tax.regime))
        : FINANCE_CORE_MESSAGES.taxSaved,
    tax,
  };
}

/** Régua de lembretes: ligada ou não, e os dias (só owner). */
export async function saveReminderSettings(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; reminders: FinanceReminderSettings }> {
  assertCan(ctx, settingPolicy, 'manageFinance');
  const data = parseInput(financeReminderSettingsSchema, input);
  const reminders: FinanceReminderSettings = {
    enabled: data.remindersEnabled,
    offsets: [...data.reminderOffsets],
  };
  await withTransaction(async (tx) => {
    const raw = parseStored(
      FINANCE_SETTING_KEYS.reminders,
      storedRemindersSchema,
      await readRaw(tx, FINANCE_SETTING_KEYS.reminders, { forUpdate: true }),
    );
    const before = raw ?? FINANCE_SETTINGS_DEFAULTS.reminders;
    await writeRaw(tx, FINANCE_SETTING_KEYS.reminders, reminders);
    const changed =
      before.enabled !== reminders.enabled ||
      before.offsets.join(',') !== reminders.offsets.join(',');
    if (changed) {
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Settings,
        entityUlid: null,
        clientUlid: null,
        event: FinanceEventType.Updated,
        actor: financeActor(ctx),
        before: { remindersEnabled: before.enabled, reminderOffsets: before.offsets.join(',') },
        after: {
          remindersEnabled: reminders.enabled,
          reminderOffsets: reminders.offsets.join(','),
        },
      });
    }
  });
  return { message: FINANCE_CORE_MESSAGES.remindersSaved, reminders };
}
