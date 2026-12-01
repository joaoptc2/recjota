import 'server-only';
import { and, inArray, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { settings } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';

/**
 * Identidade da agência para e-mails (e telas públicas): o que foi salvo em
 * Configurações (`settings` com `client_id` nulo, mesmas chaves do
 * `App\Support\Settings` do Laravel) e, na falta, o `.env`. No Laravel o
 * e-mail enfileirado usava só o `.env` (Adaptação 8 da lista de paridade);
 * aqui o worker lê o branding salvo na hora do envio.
 */

export const AGENCY_SETTING_KEYS = Object.freeze({
  name: 'agency.name',
  supportEmail: 'agency.support_email',
  primaryColor: 'agency.primary_color',
});

export interface AgencyBranding {
  name: string;
  primaryColor: string;
  /** E-mail de suporte, quando configurado em Configurações. */
  supportEmail: string | null;
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}){1,2}$/;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

export function defaultBranding(): AgencyBranding {
  const env = getEnv();
  return { name: env.AGENCY_NAME, primaryColor: env.AGENCY_PRIMARY_COLOR, supportEmail: null };
}

export async function getAgencyBranding(db: DbOrTx = getDb()): Promise<AgencyBranding> {
  const fallback = defaultBranding();
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(
      and(isNull(settings.clientId), inArray(settings.key, Object.values(AGENCY_SETTING_KEYS))),
    );
  const saved = new Map(rows.map((row) => [row.key, row.value]));
  const color = text(saved.get(AGENCY_SETTING_KEYS.primaryColor));
  return {
    name: text(saved.get(AGENCY_SETTING_KEYS.name)) ?? fallback.name,
    primaryColor: color !== null && HEX_COLOR.test(color) ? color : fallback.primaryColor,
    supportEmail: text(saved.get(AGENCY_SETTING_KEYS.supportEmail)),
  };
}
