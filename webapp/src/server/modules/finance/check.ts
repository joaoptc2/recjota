import 'server-only';
import { sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { DocumentSequenceScope } from '@/shared/enums';
import type { FinanceCheckIssue } from '@/shared/rules/finance-daily';

/**
 * Conferência do financeiro (ESPEC-FASES-2-4, H.8 passo 5 e H.12; passo F4-5):
 * `checkFinanceIntegrity(db)`, rodada pela rotina `financeiro-diario` (divergência vira log `error`
 * e a linha "Inconsistência no financeiro" da Saúde, pelo batimento `financeiro`) e pelo
 * `cli finance:check` (imprime e sai com 1). Só lê; nada é corrigido sozinho.
 *
 * - `paid_sum`: Σ `principal_cents` dos recebimentos **não estornados** ≠ `paid_cents` do título;
 * - `paid_on`: `paid_on` do título ≠ a data do último recebimento não estornado (nulo sem nenhum);
 * - `status`: situação incoerente com os valores (o CHECK `finance_entries_status_coherence_check`
 *   já impede; a conferência repete a regra para pegar um CHECK que alguém derrubou);
 * - numeração do a receber (`document_sequences`, escopo `receivable`): o maior código do ano
 *   **passar** do contador é divergência (`sequence_behind`: o próximo código repetiria; o índice
 *   único recusaria o lançamento) e código sem contador do ano também (`sequence_missing`). O
 *   contador **à frente** do maior código não é divergência: acontece por desenho quando a exclusão
 *   LGPD apaga o título sem recebimento que tinha o último número, ou quando a guarda de
 *   restauração reaplica o piso (`setSequenceFloor`, "Números … pulados pela restauração"). A ESPEC
 *   pedia igualdade; ela daria alarme falso nesses dois casos (desvio registrado na ARQUITETURA,
 *   §38, "Conferência").
 */

/** Quantas divergências de cada tipo voltam no detalhe (o total vem em `total`). */
export const FINANCE_CHECK_DETAIL_LIMIT = 200;

export interface FinanceCheckResult {
  ok: boolean;
  /** Total de divergências (o detalhe vem limitado por tipo). */
  total: number;
  issues: FinanceCheckIssue[];
}

interface EntryRow extends Record<string, unknown> {
  ulid: string;
  code: string | null;
  paid_cents: string | number;
  active_sum: string | number;
  paid_on: string | null;
  last_paid_on: string | null;
  status: string;
  amount_cents: string | number;
  sum_ok: boolean;
  paid_on_ok: boolean;
  status_ok: boolean;
}

interface SequenceRow extends Record<string, unknown> {
  year: number | string;
  max_seq: number | string;
  last_value: number | string | null;
}

function dateText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export async function checkFinanceIntegrity(db: DbOrTx = getDb()): Promise<FinanceCheckResult> {
  const entries = await db.execute<EntryRow>(sql`
    with active as (
      select entry_id,
             coalesce(sum(principal_cents), 0) as active_sum,
             max(paid_on) as last_paid_on
        from finance_payments
       where voided_at is null
       group by entry_id
    ),
    checked as (
      select e.ulid,
             e.code,
             e.id,
             e.paid_cents,
             coalesce(a.active_sum, 0) as active_sum,
             e.paid_on,
             a.last_paid_on,
             e.status,
             e.amount_cents,
             e.paid_cents = coalesce(a.active_sum, 0) as sum_ok,
             e.paid_on is not distinct from a.last_paid_on as paid_on_ok,
             coalesce(case e.status
               when 'paid' then e.paid_cents = e.amount_cents
               when 'open' then e.paid_cents < e.amount_cents
               when 'canceled' then e.paid_cents < e.amount_cents
                 and e.canceled_at is not null and e.cancel_reason is not null
               else false
             end, false) as status_ok
        from finance_entries e
        left join active a on a.entry_id = e.id
    )
    select ulid, code, paid_cents, active_sum, paid_on::text as paid_on,
           last_paid_on::text as last_paid_on, status, amount_cents, sum_ok, paid_on_ok, status_ok
      from checked
     where not (sum_ok and paid_on_ok and status_ok)
     order by id
  `);
  const sequences = await db.execute<SequenceRow>(sql`
    select y.year, y.max_seq, s.last_value
      from (
        select code_year as year, max(code_seq) as max_seq
          from finance_entries
         where code_year is not null
         group by code_year
      ) y
      left join document_sequences s
        on s.scope = ${DocumentSequenceScope.Receivable} and s.year = y.year
     where s.last_value is null or y.max_seq > s.last_value
     order by y.year
  `);

  const issues: FinanceCheckIssue[] = [];
  const perKind = new Map<string, number>();
  let total = 0;
  const push = (issue: FinanceCheckIssue) => {
    total += 1;
    const seen = perKind.get(issue.kind) ?? 0;
    if (seen < FINANCE_CHECK_DETAIL_LIMIT) {
      issues.push(issue);
    }
    perKind.set(issue.kind, seen + 1);
  };
  for (const row of entries.rows) {
    if (!row.sum_ok) {
      push({
        kind: 'paid_sum',
        entryUlid: row.ulid,
        code: row.code,
        expected: Number(row.active_sum),
        actual: Number(row.paid_cents),
      });
    }
    if (!row.paid_on_ok) {
      push({
        kind: 'paid_on',
        entryUlid: row.ulid,
        code: row.code,
        expected: dateText(row.last_paid_on),
        actual: dateText(row.paid_on),
      });
    }
    if (!row.status_ok) {
      push({ kind: 'status', entryUlid: row.ulid, code: row.code, actual: row.status });
    }
  }
  for (const row of sequences.rows) {
    if (row.last_value === null) {
      push({ kind: 'sequence_missing', year: Number(row.year), expected: Number(row.max_seq) });
    } else {
      push({
        kind: 'sequence_behind',
        year: Number(row.year),
        expected: Number(row.max_seq),
        actual: Number(row.last_value),
      });
    }
  }
  return { ok: total === 0, total, issues };
}
