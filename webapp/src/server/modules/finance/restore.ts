import 'server-only';
import {
  and,
  asc,
  count,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import {
  clients,
  financeEntries,
  financeInvoices,
  financePayments,
  financeRecurrences,
} from '@/server/db/schema';
import {
  FinanceChargeLinkRevokedReason,
  FinanceDirection,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventSource,
  FinanceEventType,
} from '@/shared/enums';
import { agencyToday } from '@/shared/rules/agency-time';
import { restoreSnoozedUntil } from '@/shared/rules/finance-restore';
import { revokeValidChargeLinks } from './charge-links';
import { type FinanceActor, recordFinanceEvent } from './events';
import { lockEntryById } from './records';

/**
 * O financeiro na guarda de restauração (ESPEC-FASES-2-4, A.15 e H.9; passo F4-9).
 *
 * - `posts:before-restore`, no banco que esteve no ar: `listFinanceRestore` acha os títulos
 *   recebidos depois do ponto (`settled`: algum recebimento não estornado registrado depois dele),
 *   os criados depois dele (`created`) e os recebimentos estornados depois dele (`voided`: feitos
 *   antes e estornados depois). A lista guarda só ULIDs; a numeração (`receivable`) vai na seção
 *   `sequences`, compartilhada com o comercial.
 * - `posts:after-restore`, no banco restaurado: `applyFinanceRestore` adia por 7 dias os lembretes
 *   dos títulos recebidos que existem (nunca encurta um adiamento maior), desativa os links de
 *   cobrança válidos deles (`restore`: o cliente abriria o Pix de um título que já pagou) e grava
 *   `restored_after_backup` no histórico; devolve o que lançar, registrar e estornar de novo. Os
 *   links emitidos ou revogados depois do ponto vão pela `RevokedAccess.financeChargeLinks`
 *   (`reapplyRevocations`).
 *
 * Idempotente: rodar de novo não encurta o adiamento nem revoga o já revogado, e o evento só sai
 * quando algo mudou.
 */

export interface FinanceRestoreEntry {
  ulid: string;
  code: string | null;
  party: string | null;
}

export interface FinanceRestoreSnapshot {
  settled: Array<FinanceRestoreEntry & { receivedCents: number }>;
  created: Array<FinanceRestoreEntry & { amountCents: number; dueOn: string; payable: boolean }>;
  voided: Array<{
    ulid: string;
    principalCents: number;
    paidOn: string;
    entry: FinanceRestoreEntry;
  }>;
}

const since = (column: Parameters<typeof gte>[0], at: Date | null): SQL | undefined =>
  at === null ? undefined : gte(column, at);

/** O título visível no escopo (o a pagar não tem cliente: sempre da agência). */
function entryScope(ctx: RequestContext): SQL | undefined {
  return or(isNull(financeEntries.clientId), tenantScope(ctx, financeEntries.clientId));
}

const party = sql<string | null>`coalesce(${clients.name}, ${financeEntries.counterpartyName})`;

/**
 * O que o `posts:before-restore` guarda do financeiro, desde `at` (a hora do backup; na importação,
 * a marca do importador; `null` = tudo, porque o Laravel não tem financeiro).
 */
export async function listFinanceRestore(
  ctx: RequestContext,
  at: Date | null,
): Promise<FinanceRestoreSnapshot> {
  const db = getDb();
  const settledRows = await db
    .select({
      ulid: financeEntries.ulid,
      code: financeEntries.code,
      party,
      receivedCents: sql<string>`sum(${financePayments.principalCents})`,
    })
    .from(financePayments)
    .innerJoin(financeEntries, eq(financeEntries.id, financePayments.entryId))
    .leftJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(
      and(entryScope(ctx), isNull(financePayments.voidedAt), since(financePayments.createdAt, at)),
    )
    .groupBy(financeEntries.id, financeEntries.ulid, financeEntries.code, clients.name)
    .orderBy(asc(financeEntries.id));
  const createdRows = await db
    .select({
      ulid: financeEntries.ulid,
      code: financeEntries.code,
      party,
      amountCents: financeEntries.amountCents,
      dueOn: financeEntries.dueOn,
      direction: financeEntries.direction,
    })
    .from(financeEntries)
    .leftJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(and(entryScope(ctx), since(financeEntries.createdAt, at)))
    .orderBy(asc(financeEntries.id));
  // Estornado depois do ponto e feito antes dele: no banco restaurado o recebimento volta a valer.
  const voidedRows =
    at === null
      ? []
      : await db
          .select({
            ulid: financePayments.ulid,
            principalCents: financePayments.principalCents,
            paidOn: financePayments.paidOn,
            entryUlid: financeEntries.ulid,
            code: financeEntries.code,
            party,
          })
          .from(financePayments)
          .innerJoin(financeEntries, eq(financeEntries.id, financePayments.entryId))
          .leftJoin(clients, eq(clients.id, financeEntries.clientId))
          .where(
            and(
              entryScope(ctx),
              isNotNull(financePayments.voidedAt),
              gte(financePayments.voidedAt, at),
              lt(financePayments.createdAt, at),
            ),
          )
          .orderBy(asc(financePayments.id));
  return {
    settled: settledRows.map((row) => ({
      ulid: row.ulid,
      code: row.code,
      party: row.party,
      receivedCents: Number(row.receivedCents),
    })),
    created: createdRows.map((row) => ({
      ulid: row.ulid,
      code: row.code,
      party: row.party,
      amountCents: Number(row.amountCents),
      dueOn: row.dueOn,
      payable: row.direction === FinanceDirection.Payable,
    })),
    voided: voidedRows.map((row) => ({
      ulid: row.ulid,
      principalCents: Number(row.principalCents),
      paidOn: row.paidOn,
      entry: { ulid: row.entryUlid, code: row.code, party: row.party },
    })),
  };
}

export interface FinanceRestoreList {
  /** Ausente numa lista gravada antes da Fase 4: nada a fazer. */
  finance?: {
    settled: readonly string[];
    created: readonly string[];
    voided: readonly string[];
  };
}

export interface AppliedFinanceRestore {
  /** Títulos recebidos depois do ponto que existem no banco restaurado (registrar de novo). */
  settled: Array<FinanceRestoreEntry & { snoozedUntil: string | null }>;
  /** Links de cobrança desativados desses títulos. */
  linksRevoked: number;
  /** Títulos da lista que não existem no banco restaurado (criados depois do ponto). */
  missing: string[];
  /** Recebimentos estornados depois do ponto que voltaram a valer (estornar de novo). */
  voided: Array<{
    ulid: string;
    principalCents: number;
    paidOn: string;
    entry: FinanceRestoreEntry;
  }>;
}

const RESTORE_ACTOR: FinanceActor = Object.freeze({
  userUlid: null,
  label: 'Restauração do backup',
  source: FinanceEventSource.Restauracao,
});

async function partyOf(clientId: number | null, counterparty: string | null) {
  if (clientId === null) {
    return { name: counterparty, ulid: null };
  }
  const [client] = await getDb()
    .select({ name: clients.name, ulid: clients.ulid })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  return { name: client?.name ?? counterparty, ulid: client?.ulid ?? null };
}

/** Um título recebido depois do ponto, no banco restaurado: adia a régua e desativa os links. */
async function settleAgain(
  ulid: string,
  now: Date,
): Promise<{ entry: AppliedFinanceRestore['settled'][number]; links: number } | null> {
  const [found] = await getDb()
    .select({ id: financeEntries.id })
    .from(financeEntries)
    .where(eq(financeEntries.ulid, ulid))
    .limit(1);
  if (found === undefined) {
    return null;
  }
  return withTransaction(async (tx) => {
    const entry = await lockEntryById(tx, found.id);
    const owner = await partyOf(entry.clientId, entry.counterpartyName);
    const snoozedUntil =
      entry.status === FinanceEntryStatus.Open
        ? restoreSnoozedUntil(agencyToday(now), entry.remindersSnoozedUntil)
        : entry.remindersSnoozedUntil;
    const snoozeChanged = snoozedUntil !== entry.remindersSnoozedUntil;
    if (snoozeChanged) {
      await tx
        .update(financeEntries)
        .set({ remindersSnoozedUntil: snoozedUntil })
        .where(eq(financeEntries.id, entry.id));
    }
    const links = await revokeValidChargeLinks(tx, {
      entryId: entry.id,
      reason: FinanceChargeLinkRevokedReason.Restore,
      revokedBy: null,
      now,
    });
    if (snoozeChanged || links > 0) {
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Entry,
        entityUlid: entry.ulid,
        clientUlid: owner.ulid,
        event: FinanceEventType.RestoredAfterBackup,
        actor: RESTORE_ACTOR,
        before: { remindersSnoozedUntil: entry.remindersSnoozedUntil },
        after: { remindersSnoozedUntil: snoozedUntil, chargeLinksRevoked: links },
      });
    }
    return {
      entry: { ulid: entry.ulid, code: entry.code, party: owner.name, snoozedUntil },
      links,
    };
  });
}

/** O after-restore do financeiro (o banco restaurado; depois dos clientes e das revogações). */
export async function applyFinanceRestore(
  list: FinanceRestoreList,
  now: Date,
): Promise<AppliedFinanceRestore> {
  const result: AppliedFinanceRestore = { settled: [], linksRevoked: 0, missing: [], voided: [] };
  const missing = new Set<string>();
  for (const ulid of list.finance?.settled ?? []) {
    const done = await settleAgain(ulid, now);
    if (done === null) {
      missing.add(ulid);
      continue;
    }
    result.settled.push(done.entry);
    result.linksRevoked += done.links;
  }
  const created = [...new Set(list.finance?.created ?? [])];
  if (created.length > 0) {
    const existing = new Set(
      (
        await getDb()
          .select({ ulid: financeEntries.ulid })
          .from(financeEntries)
          .where(inArray(financeEntries.ulid, created))
      ).map((row) => row.ulid),
    );
    for (const ulid of created) {
      if (!existing.has(ulid)) {
        missing.add(ulid);
      }
    }
  }
  result.missing = [...missing];
  const voided = [...new Set(list.finance?.voided ?? [])];
  if (voided.length > 0) {
    const rows = await getDb()
      .select({
        ulid: financePayments.ulid,
        principalCents: financePayments.principalCents,
        paidOn: financePayments.paidOn,
        entryUlid: financeEntries.ulid,
        code: financeEntries.code,
        party,
      })
      .from(financePayments)
      .innerJoin(financeEntries, eq(financeEntries.id, financePayments.entryId))
      .leftJoin(clients, eq(clients.id, financeEntries.clientId))
      .where(and(inArray(financePayments.ulid, voided), isNull(financePayments.voidedAt)))
      .orderBy(asc(financePayments.id));
    result.voided = rows.map((row) => ({
      ulid: row.ulid,
      principalCents: Number(row.principalCents),
      paidOn: row.paidOn,
      entry: { ulid: row.entryUlid, code: row.code, party: row.party },
    }));
  }
  return result;
}

/** O que o `posts:laravel-rollback` diz que fica só no banco novo (o Laravel não tem financeiro). */
export async function countFinanceForRollback(): Promise<{
  entries: number;
  payments: number;
  other: number;
}> {
  const db = getDb();
  const [entries] = await db.select({ total: count() }).from(financeEntries);
  const [payments] = await db
    .select({ total: count() })
    .from(financePayments)
    .where(isNull(financePayments.voidedAt));
  const [recurrences] = await db.select({ total: count() }).from(financeRecurrences);
  const [invoices] = await db.select({ total: count() }).from(financeInvoices);
  return {
    entries: Number(entries?.total ?? 0),
    payments: Number(payments?.total ?? 0),
    other: Number(recurrences?.total ?? 0) + Number(invoices?.total ?? 0),
  };
}
