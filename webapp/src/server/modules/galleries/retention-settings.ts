import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { DbOrTx, Transaction } from '@/server/db/client';
import { settings } from '@/server/db/schema';
import {
  DEFAULT_RETENTION_RULE,
  GALLERY_LIMITS,
  type GalleryRetentionRule,
} from '@/shared/rules/galleries';
import {
  extrasBillingSettingSchema,
  galleryRetentionSettingSchema,
} from '@/shared/schemas/galleries';

/**
 * As duas configurações da agência que a trilha G2 acrescenta a Configurações › Galerias
 * (ESPEC-FASE-5, G.4), guardadas em `settings` (linha da agência, `client_id` nulo):
 *
 * - `galleries.retention` = `{ rawMonths, deliveredMonths, savedAt, savedByUlid }` — o tempo de
 *   guarda. Sem linha, ou com valor estranho, vale o padrão "Até eu excluir" nas duas (nada é
 *   apagado sem o proprietário escolher, decisão 4 do dono);
 * - `galleries.extras_billing` = `{ dueDays }` — o vencimento da cobrança das fotos extras, N dias
 *   depois da escolha (padrão 7, de 0 a 60).
 *
 * Fica fora de `retention.ts` para o financeiro (`finance/from-gallery.ts`) ler o vencimento sem
 * carregar o armazenamento e as rotinas da guarda.
 */
export const GALLERY_G2_SETTING_KEYS = Object.freeze({
  retention: 'galleries.retention',
  extrasBilling: 'galleries.extras_billing',
} as const);

export interface StoredRetentionRule extends GalleryRetentionRule {
  savedAt: string | null;
  savedByUlid: string | null;
}

async function readAgencySetting(db: DbOrTx, key: string, lock?: 'share' | 'update') {
  const query = db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.key, key), isNull(settings.clientId)))
    .limit(1);
  const [row] = lock === undefined ? await query : await query.for(lock);
  return row?.value ?? null;
}

export async function writeAgencySetting(db: DbOrTx, key: string, value: unknown): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value, clientId: null })
    .onConflictDoUpdate({
      target: [settings.key, settings.clientId],
      set: { value, updatedAt: sql`now()` },
    });
}

function parseRetention(value: unknown): StoredRetentionRule {
  const parsed = galleryRetentionSettingSchema.safeParse(value ?? {});
  if (!parsed.success) {
    return { ...DEFAULT_RETENTION_RULE, savedAt: null, savedByUlid: null };
  }
  return {
    rawMonths: parsed.data.rawMonths,
    deliveredMonths: parsed.data.deliveredMonths,
    savedAt: parsed.data.savedAt ?? null,
    savedByUlid: parsed.data.savedByUlid ?? null,
  };
}

/** O tempo de guarda atual (sem trava). */
export async function readRetentionRule(db: DbOrTx): Promise<StoredRetentionRule> {
  return parseRetention(await readAgencySetting(db, GALLERY_G2_SETTING_KEYS.retention));
}

/**
 * O tempo de guarda lido **dentro** da transação de quem calcula as datas (encerrar, desligar
 * "Guardar até eu excluir", a rotina): garante a linha (padrão "Até eu excluir") e a lê com
 * `FOR SHARE`, para "Salvar tempo de guarda" (`FOR UPDATE` na mesma linha) e o encerramento nunca
 * se cruzarem — quem chega depois espera e vê a regra nova (ordem de travas: `settings` antes de
 * `galleries`).
 */
export async function readRetentionRuleLocked(
  tx: Transaction,
  lock: 'share' | 'update' = 'share',
): Promise<StoredRetentionRule> {
  await tx
    .insert(settings)
    .values({
      key: GALLERY_G2_SETTING_KEYS.retention,
      value: { ...DEFAULT_RETENTION_RULE, savedAt: null, savedByUlid: null },
      clientId: null,
    })
    .onConflictDoNothing();
  return parseRetention(await readAgencySetting(tx, GALLERY_G2_SETTING_KEYS.retention, lock));
}

/** O vencimento da cobrança das extras, em dias depois da escolha (padrão 7). */
export async function readExtrasDueDays(db: DbOrTx): Promise<number> {
  const parsed = extrasBillingSettingSchema.safeParse(
    await readAgencySetting(db, GALLERY_G2_SETTING_KEYS.extrasBilling),
  );
  return parsed.success ? parsed.data.dueDays : GALLERY_LIMITS.extrasDueDaysDefault;
}
