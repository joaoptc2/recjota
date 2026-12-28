import 'server-only';
import { sql } from 'drizzle-orm';
import type { DbOrTx, Transaction } from '@/server/db/client';
import { documentSequences } from '@/server/db/schema';
import { DocumentSequenceScope } from '@/shared/enums';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';

/**
 * Numeração anual sem buraco (ESPEC-FASES-2-4, A.8; passo C2), compartilhada pelo comercial
 * (orçamento e contrato) e pelo financeiro (cobrança, Fase 4). Uma linha por escopo e ano da
 * agência em `document_sequences`, com o último número entregue.
 *
 * - `nextDocumentNumber` faz `INSERT … ON CONFLICT (scope, year) DO UPDATE … RETURNING`: trava só
 *   a linha do escopo e ano; duas transações que numeram ao mesmo tempo saem com N e N + 1 (a
 *   segunda espera a primeira terminar). Um rollback devolve o número (a linha volta ao valor
 *   anterior), então o número só existe se o documento que o recebeu existe. Por isso quem numera
 *   chama esta função como **última escrita** antes do commit e sem I/O externo na transação (a
 *   trava da linha seguraria os outros envios). O índice único da tabela de destino
 *   (`quotes_number_unique`, …) é a rede de segurança.
 * - O ano é o da agência (`America/Recife`) no relógio do banco (`clock_timestamp()`): o primeiro
 *   envio de 01/01 às 00:30 em Recife já é do ano novo, e o de 31/12 às 23:30 (02:30 UTC do dia 1º)
 *   ainda é do ano velho.
 * - `setSequenceFloor` só sobe o contador ("Próximo número" das configurações e a guarda de
 *   restauração): `last_value = greatest(last_value, próximo - 1)`.
 */

export interface DocumentNumber {
  year: number;
  seq: number;
}

export interface SequenceRow {
  scope: DocumentSequenceScope;
  year: number;
  /** Último número entregue (0 = nenhum ainda). */
  last: number;
}

/** Maior sequencial aceito (`last_value` é `integer`). */
export const MAX_DOCUMENT_SEQ = 2_147_483_647;

function assertScope(scope: DocumentSequenceScope): void {
  if (!DocumentSequenceScope.is(scope)) {
    throw new RangeError(`Escopo de numeração desconhecido: "${String(scope)}".`);
  }
}

function assertYear(year: number): void {
  if (!Number.isInteger(year) || year < 2000 || year > 9999) {
    throw new RangeError(`"${year}" não é um ano de numeração válido.`);
  }
}

/** O ano da agência no relógio do banco (ou no instante `at`, nos testes da virada do ano). */
function agencyYearSql(at: Date | undefined) {
  const instant = at === undefined ? sql`clock_timestamp()` : sql`${at.toISOString()}::timestamptz`;
  return sql`extract(year from (${instant} at time zone ${AGENCY_TIMEZONE}))::smallint`;
}

/**
 * Entrega o próximo número do escopo no ano da agência. Chame como última escrita da transação
 * (ver o comentário do arquivo). `options.at` troca o relógio do banco por um instante fixo: só
 * para os testes da virada do ano.
 */
export async function nextDocumentNumber(
  tx: Transaction,
  scope: DocumentSequenceScope,
  options: { at?: Date } = {},
): Promise<DocumentNumber> {
  assertScope(scope);
  const year = agencyYearSql(options.at);
  const result = await tx.execute<{ year: number | string; last_value: number | string }>(sql`
    insert into ${documentSequences} (scope, year, last_value, updated_at)
    values (${scope}, ${year}, 1, now())
    on conflict (scope, year) do update
      set last_value = ${documentSequences}.last_value + 1, updated_at = now()
    returning year, last_value
  `);
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('A numeração não devolveu o número (document_sequences).');
  }
  return { year: Number(row.year), seq: Number(row.last_value) };
}

/**
 * Sobe o contador para que o próximo número do escopo e ano seja pelo menos `next` (nunca desce).
 * Devolve o último número entregue depois do ajuste. Quem chama confere, antes, que `next` não
 * volta atrás de um documento existente (o texto "O próximo número não pode voltar…").
 */
export async function setSequenceFloor(
  db: DbOrTx,
  scope: DocumentSequenceScope,
  year: number,
  next: number,
): Promise<number> {
  assertScope(scope);
  assertYear(year);
  if (!Number.isSafeInteger(next) || next < 1 || next > MAX_DOCUMENT_SEQ) {
    throw new RangeError(`"${next}" não é um próximo número válido.`);
  }
  const result = await db.execute<{ last_value: number | string }>(sql`
    insert into ${documentSequences} (scope, year, last_value, updated_at)
    values (${scope}, ${year}, ${next - 1}, now())
    on conflict (scope, year) do update
      set last_value = greatest(${documentSequences}.last_value, excluded.last_value),
          updated_at = case
            when excluded.last_value > ${documentSequences}.last_value then now()
            else ${documentSequences}.updated_at
          end
    returning last_value
  `);
  return Number(result.rows[0]?.last_value ?? next - 1);
}

/**
 * O número que o próximo documento do escopo receberia agora, sem travar nem gastar nada (o aviso
 * "Ao enviar, esta versão ganha o número 2026/113"). Pode mudar até o envio: é só a prévia.
 */
export async function peekNextDocumentNumber(
  db: DbOrTx,
  scope: DocumentSequenceScope,
): Promise<DocumentNumber> {
  assertScope(scope);
  const result = await db.execute<{ year: number | string; last_value: number | string | null }>(
    sql`
      select y.year, s.last_value
      from (select ${agencyYearSql(undefined)} as year) y
      left join ${documentSequences} s on s.scope = ${scope} and s.year = y.year
    `,
  );
  const row = result.rows[0];
  return { year: Number(row?.year), seq: Number(row?.last_value ?? 0) + 1 };
}

/** Todos os contadores (a seção `sequences` da guarda de restauração), em ordem. */
export async function readSequences(db: DbOrTx): Promise<SequenceRow[]> {
  const rows = await db
    .select({
      scope: documentSequences.scope,
      year: documentSequences.year,
      last: documentSequences.lastValue,
    })
    .from(documentSequences)
    .orderBy(documentSequences.scope, documentSequences.year);
  return rows.map((row) => ({ scope: row.scope, year: Number(row.year), last: Number(row.last) }));
}
