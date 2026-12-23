import 'server-only';
import { eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { clients, financeChargeLinks, financeEntries } from '@/server/db/schema';
import { dbClock } from '@/server/lib/evidence';
import { FinanceEntryStatus } from '@/shared/enums';
import { agencyToday } from '@/shared/rules/agency-time';
import { remindersSnoozed } from '@/shared/rules/finance';

/**
 * Descarte dos e-mails de cobrança na hora do envio (ESPEC-FASES-2-4, H.8; passo F4-6), chamado pelo
 * `processSendMail` antes de entregar: `finance-charge` e `finance-charge-reminder` releem o título e
 * o link e saem sem enviar quando o título foi pago ou cancelado, o cliente foi arquivado ou excluído,
 * o link foi revogado ou venceu — e, só no lembrete automático, quando os lembretes foram pausados
 * (sem prazo ou por data, inclusive pelo "Já paguei"). O lembrete enfileirado às 09:10 não sai para
 * quem pagou às 09:11.
 *
 * A cobrança enviada pela agência ("Enviar por e-mail") não respeita a pausa: a pausa é da régua
 * automática, e quem clicou quis mandar agora (desvio registrado em `docs/_notas/f46.md`).
 *
 * Devolve o motivo (só para o log, com ids) ou `null` para enviar. Dados tortos (sem ULID) também
 * descartam: e-mail com link de cobrança sem como conferir não sai.
 */

export const CHARGE_MAIL_TEMPLATES = Object.freeze(['finance-charge', 'finance-charge-reminder']);

export type StaleChargeMailReason =
  | 'missing_reference'
  | 'entry_gone'
  | 'not_open'
  | 'client_inactive'
  | 'link_invalid'
  | 'paused';

export function isChargeMailTemplate(template: string): boolean {
  return (CHARGE_MAIL_TEMPLATES as readonly string[]).includes(template);
}

export async function staleChargeMail(
  template: string,
  data: Record<string, unknown>,
): Promise<StaleChargeMailReason | null> {
  if (!isChargeMailTemplate(template)) {
    return null;
  }
  const entryUlid = typeof data.entryUlid === 'string' ? data.entryUlid : null;
  const linkUlid = typeof data.linkUlid === 'string' ? data.linkUlid : null;
  if (entryUlid === null || linkUlid === null) {
    return 'missing_reference';
  }
  const db = getDb();
  const [entry] = await db
    .select({
      id: financeEntries.id,
      status: financeEntries.status,
      remindersPaused: financeEntries.remindersPaused,
      remindersSnoozedUntil: financeEntries.remindersSnoozedUntil,
      clientDeletedAt: clients.deletedAt,
    })
    .from(financeEntries)
    .innerJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(eq(financeEntries.ulid, entryUlid))
    .limit(1);
  if (entry === undefined) {
    return 'entry_gone';
  }
  if (entry.status !== FinanceEntryStatus.Open) {
    return 'not_open';
  }
  if (entry.clientDeletedAt !== null) {
    return 'client_inactive';
  }
  const [link] = await db
    .select({
      entryId: financeChargeLinks.entryId,
      revokedAt: financeChargeLinks.revokedAt,
      expiresAt: financeChargeLinks.expiresAt,
    })
    .from(financeChargeLinks)
    .where(eq(financeChargeLinks.ulid, linkUlid))
    .limit(1);
  const now = await dbClock(db);
  if (
    link === undefined ||
    link.entryId !== entry.id ||
    link.revokedAt !== null ||
    link.expiresAt.getTime() <= now.getTime()
  ) {
    return 'link_invalid';
  }
  if (
    template === 'finance-charge-reminder' &&
    (entry.remindersPaused || remindersSnoozed(entry.remindersSnoozedUntil, agencyToday(now)))
  ) {
    return 'paused';
  }
  return null;
}
