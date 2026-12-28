import 'server-only';
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { financeAccountPolicy } from '@/server/authz/policies';
import { can, isAgency } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients, financeEntries } from '@/server/db/schema';
import { FinanceDirection, FinanceEntryStatus } from '@/shared/enums';
import {
  FINANCE_ERASED_CLIENT_LABEL,
  FINANCE_ROUTES,
  overdueText,
  shortCalendarDate,
} from '@/shared/finance-view';
import { agencyToday } from '@/shared/rules/agency-time';
import { formatBrl } from '@/shared/rules/money';

/**
 * Bloco "Financeiro hoje" do painel inicial (ESPEC-FASES-2-4, A.18; passo F4-11): só para quem vê o
 * financeiro inteiro (`finance.view`, owner e admin) — **Vencem hoje** e **Cobranças vencidas** (o
 * financeiro diz "Vencidos", nunca "Atrasados", que é dos posts). Sem itens, o bloco não aparece.
 */

export const FINANCE_DASHBOARD_LIMIT = 5;

export interface FinanceDashboardItem {
  ulid: string;
  href: string;
  title: string;
  meta: string;
  detail: string;
}

export interface FinanceDashboardGroup {
  key: 'due-today' | 'overdue';
  total: number;
  items: FinanceDashboardItem[];
  moreHref: string | null;
}

export interface FinanceDashboardBlock {
  groups: FinanceDashboardGroup[];
}

export async function loadFinanceDashboardBlock(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<FinanceDashboardBlock | null> {
  if (!isAgency(ctx) || !can(ctx, financeAccountPolicy, 'viewAny')) {
    return null;
  }
  const db = getDb();
  const today = agencyToday(now);
  const open = and(
    eq(financeEntries.direction, FinanceDirection.Receivable),
    eq(financeEntries.status, FinanceEntryStatus.Open),
    tenantScope(ctx, financeEntries.clientId),
  );
  const load = async (key: FinanceDashboardGroup['key']): Promise<FinanceDashboardGroup> => {
    const where =
      key === 'due-today'
        ? and(open, eq(financeEntries.dueOn, today))
        : and(open, lt(financeEntries.dueOn, today));
    const [count] = await db
      .select({ total: sql<number>`count(*)`.mapWith(Number) })
      .from(financeEntries)
      .where(where);
    const rows = await db
      .select({ entry: financeEntries, clientName: clients.name })
      .from(financeEntries)
      .leftJoin(clients, eq(clients.id, financeEntries.clientId))
      .where(where)
      .orderBy(asc(financeEntries.dueOn), asc(financeEntries.id))
      .limit(FINANCE_DASHBOARD_LIMIT);
    const total = count?.total ?? 0;
    return {
      key,
      total,
      items: rows.map(({ entry, clientName }) => ({
        ulid: entry.ulid,
        href: FINANCE_ROUTES.entry(entry.ulid),
        title: clientName ?? entry.counterpartyName ?? FINANCE_ERASED_CLIENT_LABEL,
        meta: entry.description,
        detail: `${formatBrl(entry.amountCents - entry.paidCents)} · ${
          key === 'due-today'
            ? `vence ${shortCalendarDate(entry.dueOn)}`
            : `venceu ${overdueText(entry.dueOn, today) ?? shortCalendarDate(entry.dueOn)}`
        }`,
      })),
      moreHref:
        total > FINANCE_DASHBOARD_LIMIT
          ? FINANCE_ROUTES.receivables({ filtro: key === 'overdue' ? 'vencidos' : 'semana' })
          : null,
    };
  };
  const groups = [await load('due-today'), await load('overdue')].filter(
    (group) => group.total > 0,
  );
  return groups.length === 0 ? null : { groups };
}
