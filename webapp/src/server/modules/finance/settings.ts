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
import { FinanceEventEntity, FinanceEventType, FinancePixKeyType } from '@/shared/enums';
import { FINANCE_ROUTES } from '@/shared/finance-view';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import {
  FINANCE_LIMITS,
  FINANCE_MESSAGES,
  FINANCE_REMINDER_OFFSETS,
  normalizeReminderOffsets,
} from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { formatPixKey, maskPixKey } from '@/shared/rules/pix-brcode';
import {
  financePixKeySchema,
  financeReminderSettingsSchema,
  financeTaxSettingsSchema,
} from '@/shared/schemas/finance';
import { financeActor, recordFinanceEvent } from './events';

/**
 * Configurações do financeiro (ESPEC-FASES-2-4, H.2.1, H.3.3, H.5 e H.9; passo F4-3): a chave Pix
 * das cobranças, o imposto (alíquota efetiva e dia do DAS) e a régua de lembretes. Ficam em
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

const storedTaxSchema = z.object({
  effectiveRateBps: z.number().int().min(0).max(10_000).nullable(),
  dasDueDay: z.number().int().min(1).max(31),
});

const storedRemindersSchema = z.object({
  enabled: z.boolean(),
  offsets: z.array(z.number().int()),
});

export type FinancePixSettings = z.output<typeof storedPixSchema>;
export type FinanceTaxSettings = z.output<typeof storedTaxSchema>;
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
  /** Sem alíquota informada, a provisão do imposto fica "indisponível" (nunca zero). */
  tax: Object.freeze({ effectiveRateBps: null, dasDueDay: FINANCE_LIMITS.dasDueDayDefault }),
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
    tax: parseStored(FINANCE_SETTING_KEYS.tax, storedTaxSchema, tax) ?? {
      ...FINANCE_SETTINGS_DEFAULTS.tax,
    },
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
  tax: FinanceTaxSettings;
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
    tax: current.tax,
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

/** Imposto: alíquota efetiva e dia do DAS (só owner). */
export async function saveTaxSettings(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; tax: FinanceTaxSettings }> {
  assertCan(ctx, settingPolicy, 'manageFinance');
  const data = parseInput(financeTaxSettingsSchema, input);
  const tax: FinanceTaxSettings = {
    effectiveRateBps: data.effectiveRate,
    dasDueDay: data.dasDueDay,
  };
  await withTransaction(async (tx) => {
    const before =
      parseStored(
        FINANCE_SETTING_KEYS.tax,
        storedTaxSchema,
        await readRaw(tx, FINANCE_SETTING_KEYS.tax, { forUpdate: true }),
      ) ?? FINANCE_SETTINGS_DEFAULTS.tax;
    await writeRaw(tx, FINANCE_SETTING_KEYS.tax, tax);
    if (before.effectiveRateBps !== tax.effectiveRateBps || before.dasDueDay !== tax.dasDueDay) {
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Settings,
        entityUlid: null,
        clientUlid: null,
        event: FinanceEventType.TaxRateChanged,
        actor: financeActor(ctx),
        before: { effectiveRateBps: before.effectiveRateBps, dasDueDay: before.dasDueDay },
        after: { effectiveRateBps: tax.effectiveRateBps, dasDueDay: tax.dasDueDay },
      });
    }
  });
  return { message: FINANCE_CORE_MESSAGES.taxSaved, tax };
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
