import 'server-only';
import type { ZipArchive } from 'archiver';
import { and, asc, eq, gt, inArray, isNotNull, or, type SQL, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { RequestContext } from '@/server/authz/context';
import { financeInvoicePolicy } from '@/server/authz/policies';
import { tenantScope } from '@/server/authz/tenancy';
import type { DbOrTx, Transaction } from '@/server/db/client';
import {
  financeCategories,
  financeChargeLinks,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
  financeEvents,
  financeFiles,
  financeInvoices,
  financePayments,
  financeRecurrenceAmounts,
  financeRecurrences,
} from '@/server/db/schema';
import { sha256Hex } from '@/server/lib/crypto';
import { type Logger, logger as rootLogger } from '@/server/lib/logger';
import { appendStoredFile } from '@/server/lib/zip-stream';
import { exportRow } from '@/server/modules/lgpd/export-rows';
import { getStorage } from '@/server/storage';
import {
  FinanceDirection,
  FinanceEventEntity,
  FinanceEventSource,
  FinanceEventType,
} from '@/shared/enums';
import { FINANCE_ERASED_CLIENT_LABEL } from '@/shared/finance-view';
import {
  anonymizedEntryDescription,
  erasedInvoiceFileName,
  erasedInvoiceFilePath,
  FINANCE_LGPD_TEXT,
  financeExportEntryName,
} from '@/shared/rules/finance-lgpd';
import { type FinanceActor, recordFinanceEvent } from './events';

/**
 * O financeiro na LGPD do cliente (ESPEC-FASES-2-4, A.14 e H.9; passo F4-9, decisão F-D1).
 *
 * **Exportação** (`clientFinanceJsonEntries` + `appendClientFinanceFiles`, chamadas pela exportação
 * LGPD na mesma transação de leitura): perfil de cobrança, fees (com os valores), títulos **a
 * receber** do cliente, recebimentos (sem `idempotency_key`), notas, links (sem `token_hash`),
 * histórico de cobrança e os arquivos do a receber e das notas — tudo pelo escopo de quem exporta
 * (`tenantScope`). O a pagar da agência não entra, mesmo ligado ao cliente: é custo da agência. As
 * notas e os arquivos delas só saem para quem vê as notas (`financeInvoicePolicy.viewAny`: owner e
 * admin); o gestor exporta o resto, e o LEIA-ME diz que as notas ficaram de fora.
 *
 * **Exclusão** (`detachClientFinance`, chamada por `eraseClient` dentro da transação dele, depois das
 * travas de A.14 e antes do `DELETE FROM clients`):
 * 1. trava `fee → título → recebimento → nota → link → arquivo → evento de cobrança → perfil` do
 *    cliente (a ordem dos casos de uso; as que têm `client_id` já vieram travadas pela exclusão);
 * 2. título a receber **com recebimento** (mesmo estornado: o recebimento é imutável e nunca sai,
 *    `restrict` + `finance_payments_guard`) **ou com nota**: anonimizado (`client_id` nulo, "Cliente
 *    excluído", descrição = rótulo da categoria, sem observação, rótulo do job e boleto, motivo do
 *    cancelamento e da "nota não exigida" trocados pelo texto padrão, `anonymized_at`);
 *    recebimentos ficam (retenção fiscal de 5 anos), sem a observação e com o motivo do estorno
 *    trocado pelo texto padrão (revisão F4-15, F415-01: o texto livre pode citar nome, CPF ou
 *    e-mail; o `finance_payments_guard` só aceita essa troca dentro da exclusão, ver abaixo);
 * 3. notas: ficam sem o cliente, sem a observação dos impostos e com o motivo do cancelamento
 *    trocado pelo texto padrão; os arquivos delas (PDF e XML) ficam com o nome "nota-fiscal" e são
 *    **copiados** para
 *    `agencia/financeiro/<AAAA>/notas/` antes de a pasta do cliente sair (depois do commit). A cópia
 *    é feita aqui, dentro da transação: se ela falha, nada é excluído (tente de novo); se a
 *    transação desfaz depois dela, a cópia fica na pasta da agência sem linha (uma nova tentativa a
 *    regrava no mesmo caminho);
 * 4. títulos sem recebimento nem nota, fees (e valores), perfil, links, histórico de cobrança e os
 *    demais arquivos do cliente: apagados;
 * 5. a pagar ligado ao cliente: `client_id` nulo (fica, é da agência);
 * 6. `finance_events` (sem `client_id`, só de inclusão): os eventos do cliente perdem o
 *    `client_ulid`, o motivo escrito (qualquer `reason` vira o texto padrão) e, quando foi a pessoa
 *    do cliente que agiu pelo portal, o nome e o ULID dela; o resto (valores, datas, situação,
 *    ULIDs dos registros) fica. Depois, o `client_erased` com as contagens (o único que guarda o
 *    ULID do cliente, como a linha de auditoria da exclusão).
 *
 * **O desvio controlado dos guardas (F415-01, migration 0012):** o recebimento e o histórico são
 * imutáveis no banco. A exclusão marca a transação com `set_config('recjota.finance_erase_client',
 * <ULID do cliente>, true)` (só dela: some no fim da transação, e é zerado aqui no fim) e os
 * gatilhos aceitam, só com a marca: no recebimento de título já anonimizado, a observação virar
 * nula e o motivo do estorno trocar de texto (nunca nascer nem sumir); no evento cujo
 * `client_ulid` é o da marca, o `client_ulid` virar nulo junto com a troca do motivo e do autor.
 * Qualquer outra coluna continua recusada (P0001).
 */

/** A marca da transação de exclusão que abre o desvio dos guardas (migration 0012). */
export const FINANCE_ERASE_SETTING = 'recjota.finance_erase_client';

/** `case when <coluna> is null then null else <texto padrão> end` (o motivo some, a marca fica). */
function redactedWhenPresent(column: PgColumn): SQL {
  return sql`case when ${column} is null then null else ${FINANCE_LGPD_TEXT.redactedReason} end`;
}

const BATCH = 200;

type Row = Record<string, unknown> & { id: number };

async function* keyset(load: (afterId: number) => Promise<Row[]>): AsyncGenerator<Row[]> {
  let after = 0;
  for (;;) {
    const rows = await load(after);
    if (rows.length === 0) {
      return;
    }
    yield rows;
    const last = rows[rows.length - 1];
    if (last === undefined || rows.length < BATCH) {
      return;
    }
    after = last.id;
  }
}

function rowsOf(
  tx: Transaction,
  table: PgTable & { id: PgColumn },
  condition: SQL | undefined,
): (after: number) => Promise<Row[]> {
  return (after) =>
    tx
      .select()
      .from(table)
      .where(and(condition, gt(table.id, after)))
      .orderBy(asc(table.id))
      .limit(BATCH) as unknown as Promise<Row[]>;
}

async function* exported(
  tx: Transaction,
  table: PgTable & { id: PgColumn },
  condition: SQL | undefined,
): AsyncGenerator<Record<string, unknown>[]> {
  for await (const rows of keyset(rowsOf(tx, table, condition))) {
    yield rows.map((row) => exportRow(table, row));
  }
}

/** As peças que a exportação usa (escopo de quem exporta + o cliente). */
function scopes(tx: Transaction, ctx: RequestContext, clientId: number) {
  const ofClient = (column: PgColumn) => and(tenantScope(ctx, column), eq(column, clientId));
  const receivableIds = tx
    .select({ id: financeEntries.id })
    .from(financeEntries)
    .where(
      and(
        ofClient(financeEntries.clientId),
        eq(financeEntries.direction, FinanceDirection.Receivable),
      ),
    );
  const invoiceIds = tx
    .select({ id: financeInvoices.id })
    .from(financeInvoices)
    .where(ofClient(financeInvoices.clientId));
  const seesInvoices = financeInvoicePolicy.viewAny(ctx);
  const files = or(
    inArray(financeFiles.entryId, receivableIds),
    seesInvoices ? inArray(financeFiles.invoiceId, invoiceIds) : undefined,
  );
  return { ofClient, receivableIds, invoiceIds, seesInvoices, files };
}

export interface FinanceJsonEntry {
  name: string;
  batches: () => AsyncIterable<readonly unknown[]>;
}

/** Quem exporta vê as notas fiscais (owner e admin)? Sem isso, elas ficam de fora do .zip. */
export function exportIncludesInvoices(ctx: RequestContext): boolean {
  return financeInvoicePolicy.viewAny(ctx);
}

/** As entradas JSON do financeiro (na ordem da tabela consolidada da A.14). */
export function clientFinanceJsonEntries(
  tx: Transaction,
  ctx: RequestContext,
  clientId: number,
): FinanceJsonEntry[] {
  const scope = scopes(tx, ctx, clientId);
  const entries: FinanceJsonEntry[] = [
    {
      name: 'financeiro_perfil_de_cobranca.json',
      batches: () =>
        exported(tx, financeClientProfiles, scope.ofClient(financeClientProfiles.clientId)),
    },
    {
      name: 'financeiro_fees.json',
      batches: () => recurrencesWithAmounts(tx, scope.ofClient(financeRecurrences.clientId)),
    },
    {
      name: 'financeiro_links_de_cobranca.json',
      batches: () => exported(tx, financeChargeLinks, scope.ofClient(financeChargeLinks.clientId)),
    },
    {
      name: 'financeiro_historico_de_cobranca.json',
      batches: () =>
        exported(tx, financeCollectionEvents, scope.ofClient(financeCollectionEvents.clientId)),
    },
    {
      name: 'financeiro_lancamentos.json',
      batches: () =>
        exported(
          tx,
          financeEntries,
          and(
            scope.ofClient(financeEntries.clientId),
            eq(financeEntries.direction, FinanceDirection.Receivable),
          ),
        ),
    },
    {
      name: 'financeiro_pagamentos.json',
      batches: () =>
        exported(tx, financePayments, inArray(financePayments.entryId, scope.receivableIds)),
    },
  ];
  if (scope.seesInvoices) {
    entries.push({
      name: 'financeiro_notas.json',
      batches: () => exported(tx, financeInvoices, scope.ofClient(financeInvoices.clientId)),
    });
  }
  entries.push({
    name: 'financeiro_arquivos.json',
    batches: () => filesWithEntryNames(tx, scope.files),
  });
  return entries;
}

/** Os fees, cada um com a lista dos valores (`valores`, do mais antigo ao mais novo). */
async function* recurrencesWithAmounts(
  tx: Transaction,
  condition: SQL | undefined,
): AsyncGenerator<Record<string, unknown>[]> {
  for await (const rows of keyset(rowsOf(tx, financeRecurrences, condition))) {
    const amounts = await tx
      .select()
      .from(financeRecurrenceAmounts)
      .where(
        inArray(
          financeRecurrenceAmounts.recurrenceId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(financeRecurrenceAmounts.validFrom), asc(financeRecurrenceAmounts.id));
    yield rows.map((row) => ({
      ...exportRow(financeRecurrences, row),
      valores: amounts
        .filter((amount) => amount.recurrenceId === row.id)
        .map((amount) => exportRow(financeRecurrenceAmounts, amount)),
    }));
  }
}

/** As linhas de `finance_files` (sem o caminho do disco), com a entrada do arquivo no .zip. */
async function* filesWithEntryNames(
  tx: Transaction,
  condition: SQL | undefined,
): AsyncGenerator<Record<string, unknown>[]> {
  for await (const rows of keyset(rowsOf(tx, financeFiles, condition))) {
    const out: Record<string, unknown>[] = [];
    for (const row of rows as unknown as Array<typeof financeFiles.$inferSelect>) {
      const entry = financeExportEntryName(row.ulid, row.path);
      const present =
        entry !== null &&
        (await getStorage()
          .stat(row.path)
          .catch(() => null)) !== null;
      out.push({ ...exportRow(financeFiles, row), arquivo: present ? entry : null });
    }
    yield out;
  }
}

/** Os arquivos do a receber e das notas no .zip (`financeiro/<ulid>.<ext>`). */
export async function appendClientFinanceFiles(
  archive: ZipArchive,
  tx: Transaction,
  ctx: RequestContext,
  clientId: number,
  log: Logger,
): Promise<void> {
  const scope = scopes(tx, ctx, clientId);
  for await (const rows of keyset(rowsOf(tx, financeFiles, scope.files))) {
    for (const row of rows as unknown as Array<typeof financeFiles.$inferSelect>) {
      const name = financeExportEntryName(row.ulid, row.path);
      if (name !== null) {
        await appendStoredFile(archive, row.path, name, { log });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Exclusão definitiva

export interface DetachClientFinanceInput {
  clientId: number;
  clientUlid: string;
  /** Quem excluiu (o histórico do financeiro guarda o `client_erased`). */
  actor: FinanceActor;
  logger?: Logger;
}

export interface DetachClientFinanceResult {
  /** Títulos a receber com recebimento ou nota que ficaram sem o cliente. */
  anonymizedEntries: number;
  /** Títulos a receber sem recebimento nem nota, apagados. */
  deletedEntries: number;
  /** Notas que ficaram sem o cliente. */
  keptInvoices: number;
  /** Títulos a pagar que deixaram de apontar para o cliente. */
  detachedPayables: number;
  deletedRecurrences: number;
  /** Linhas de arquivo apagadas (o arquivo sai com a pasta do cliente, depois do commit). */
  deletedFiles: number;
  /** Arquivos de nota copiados para a pasta da agência. */
  copiedInvoiceFiles: number;
  /** Arquivos de nota que já não estavam no disco (a linha fica, apontando para a agência). */
  missingInvoiceFiles: number;
  /** Arquivos apagados fora da pasta `clients/<id>` (saem um a um depois do commit). */
  paths: string[];
  /** ULIDs do financeiro do cliente (marcam os e-mails e avisos dele na fila). */
  ulids: string[];
}

/** Uma única linha por id, na ordem do id (trava). */
async function lockIds(tx: DbOrTx, query: SQL): Promise<number[]> {
  const result = await tx.execute<{ id: string | number }>(query);
  return result.rows.map((row) => Number(row.id));
}

/**
 * Copia o arquivo da nota para a pasta da agência (lido sem seguir link simbólico; gravado com
 * temporário + rename). `false` se o original não está no disco; outra falha lança (a exclusão
 * desfaz: um documento fiscal nunca sai sem a cópia).
 */
async function copyInvoiceFile(
  file: { ulid: string; path: string; sha256: string },
  destination: string,
  log: Logger,
): Promise<boolean> {
  const storage = getStorage();
  const opened = await storage.openForRead(file.path);
  if (opened === null) {
    return false;
  }
  let content: Buffer;
  try {
    content = await opened.handle.readFile();
  } finally {
    await opened.handle.close();
  }
  if (sha256Hex(content) !== file.sha256) {
    // O arquivo no disco não é o que foi enviado (troca por fora do sistema): copia assim mesmo
    // (é o que existe) e registra, só com o ULID.
    log.warn(
      { file_ulid: file.ulid },
      'Exclusão LGPD: o arquivo da nota não bate com o SHA-256 gravado; copiado assim mesmo para a pasta da agência',
    );
  }
  await storage.write(destination, content);
  return true;
}

export async function detachClientFinance(
  tx: DbOrTx,
  input: DetachClientFinanceInput,
): Promise<DetachClientFinanceResult> {
  const { clientId } = input;
  const log = input.logger ?? rootLogger;

  // 1. Travas, na ordem dos casos de uso do financeiro (fee → título → filhos → cobrança → perfil).
  const recurrenceIds = await lockIds(
    tx,
    sql`select ${financeRecurrences.id} as id from ${financeRecurrences} where ${financeRecurrences.clientId} = ${clientId} order by ${financeRecurrences.id} for update`,
  );
  const entryRows = await tx
    .select({
      id: financeEntries.id,
      ulid: financeEntries.ulid,
      direction: financeEntries.direction,
      invoiceId: financeEntries.invoiceId,
      categoryName: financeCategories.name,
    })
    .from(financeEntries)
    .leftJoin(financeCategories, eq(financeCategories.id, financeEntries.categoryId))
    .where(eq(financeEntries.clientId, clientId))
    .orderBy(asc(financeEntries.id))
    .for('update', { of: financeEntries });
  const receivables = entryRows.filter((row) => row.direction === FinanceDirection.Receivable);
  const receivableIds = receivables.map((row) => row.id);
  const paidEntryIds = new Set<number>();
  if (receivableIds.length > 0) {
    const payments = await tx
      .select({ id: financePayments.id, entryId: financePayments.entryId })
      .from(financePayments)
      .where(inArray(financePayments.entryId, receivableIds))
      .orderBy(asc(financePayments.id))
      .for('update');
    for (const payment of payments) {
      paidEntryIds.add(payment.entryId);
    }
  }
  const invoices = await tx
    .select({
      id: financeInvoices.id,
      ulid: financeInvoices.ulid,
      issuedOn: financeInvoices.issuedOn,
    })
    .from(financeInvoices)
    .where(eq(financeInvoices.clientId, clientId))
    .orderBy(asc(financeInvoices.id))
    .for('update');
  const invoiceIds = invoices.map((row) => row.id);
  await lockIds(
    tx,
    sql`select ${financeChargeLinks.id} as id from ${financeChargeLinks} where ${financeChargeLinks.clientId} = ${clientId} order by ${financeChargeLinks.id} for update`,
  );
  const fileConditions: SQL[] = [eq(financeFiles.clientId, clientId)];
  if (receivableIds.length > 0) {
    fileConditions.push(inArray(financeFiles.entryId, receivableIds));
  }
  if (invoiceIds.length > 0) {
    fileConditions.push(inArray(financeFiles.invoiceId, invoiceIds));
  }
  const files = await tx
    .select({
      id: financeFiles.id,
      ulid: financeFiles.ulid,
      invoiceId: financeFiles.invoiceId,
      path: financeFiles.path,
      sha256: financeFiles.sha256,
    })
    .from(financeFiles)
    .where(or(...fileConditions))
    .orderBy(asc(financeFiles.id))
    .for('update');
  await lockIds(
    tx,
    sql`select ${financeCollectionEvents.id} as id from ${financeCollectionEvents} where ${financeCollectionEvents.clientId} = ${clientId} order by ${financeCollectionEvents.id} for update`,
  );
  await lockIds(
    tx,
    sql`select ${financeClientProfiles.id} as id from ${financeClientProfiles} where ${financeClientProfiles.clientId} = ${clientId} for update`,
  );
  // A marca da exclusão (só desta transação) que abre o desvio controlado dos guardas.
  await tx.execute(sql`select set_config(${FINANCE_ERASE_SETTING}, ${input.clientUlid}, true)`);
  const recurrenceUlids = (
    recurrenceIds.length === 0
      ? []
      : await tx
          .select({ ulid: financeRecurrences.ulid })
          .from(financeRecurrences)
          .where(inArray(financeRecurrences.id, recurrenceIds))
  ).map((row) => row.ulid);

  // 3. Arquivos das notas: copiados para a pasta da agência antes de a do cliente sair.
  const issuedOn = new Map(invoices.map((row) => [row.id, row.issuedOn]));
  let copiedInvoiceFiles = 0;
  let missingInvoiceFiles = 0;
  const invoiceFiles = files.filter((file) => file.invoiceId !== null);
  for (const file of invoiceFiles) {
    const destination = erasedInvoiceFilePath(
      file.ulid,
      file.path,
      issuedOn.get(file.invoiceId ?? 0) ?? '',
    );
    if (destination === null) {
      throw new Error('Exclusão LGPD: arquivo de nota sem ULID ou data válida; nada foi apagado.');
    }
    if (destination !== file.path) {
      if (await copyInvoiceFile(file, destination, log)) {
        copiedInvoiceFiles += 1;
      } else {
        missingInvoiceFiles += 1;
        log.warn(
          { file_ulid: file.ulid },
          'Exclusão LGPD: o arquivo da nota já não estava no disco; a linha fica apontando para a pasta da agência',
        );
      }
    }
    await tx
      .update(financeFiles)
      .set({ path: destination, clientId: null, originalName: erasedInvoiceFileName(destination) })
      .where(eq(financeFiles.id, file.id));
  }

  // 4. Os demais arquivos do cliente (comprovantes, boletos…): a linha sai agora, o arquivo depois.
  const otherFiles = files.filter((file) => file.invoiceId === null);
  if (otherFiles.length > 0) {
    await tx.delete(financeFiles).where(
      inArray(
        financeFiles.id,
        otherFiles.map((file) => file.id),
      ),
    );
  }
  const deletedCollection = await tx
    .delete(financeCollectionEvents)
    .where(eq(financeCollectionEvents.clientId, clientId))
    .returning({ id: financeCollectionEvents.id });
  const deletedLinks = await tx
    .delete(financeChargeLinks)
    .where(eq(financeChargeLinks.clientId, clientId))
    .returning({ id: financeChargeLinks.id });

  // 2 e 4. Títulos a receber: com recebimento ou nota ficam sem o nome; o resto sai.
  const kept = receivables.filter((row) => paidEntryIds.has(row.id) || row.invoiceId !== null);
  const dropped = receivables.filter((row) => !paidEntryIds.has(row.id) && row.invoiceId === null);
  if (dropped.length > 0) {
    await tx.delete(financeEntries).where(
      inArray(
        financeEntries.id,
        dropped.map((row) => row.id),
      ),
    );
  }
  for (const row of kept) {
    await tx
      .update(financeEntries)
      .set({
        clientId: null,
        counterpartyName: FINANCE_ERASED_CLIENT_LABEL,
        description: anonymizedEntryDescription(row.categoryName),
        notes: null,
        jobLabel: null,
        boletoUrl: null,
        boletoLine: null,
        cancelReason: redactedWhenPresent(financeEntries.cancelReason),
        invoiceWaivedReason: redactedWhenPresent(financeEntries.invoiceWaivedReason),
        anonymizedAt: sql`now()`,
      })
      .where(eq(financeEntries.id, row.id));
  }
  // Os recebimentos dos que ficaram: sem a observação; o estorno continua, com o texto padrão.
  if (kept.length > 0) {
    await tx
      .update(financePayments)
      .set({ note: null, voidReason: redactedWhenPresent(financePayments.voidReason) })
      .where(
        and(
          inArray(
            financePayments.entryId,
            kept.map((row) => row.id),
          ),
          or(isNotNull(financePayments.note), isNotNull(financePayments.voidReason)),
        ),
      );
  }

  // 3. Notas: ficam, sem o cliente.
  const keptInvoices =
    invoiceIds.length === 0
      ? 0
      : (
          await tx
            .update(financeInvoices)
            .set({
              clientId: null,
              taxesNote: null,
              cancelReason: redactedWhenPresent(financeInvoices.cancelReason),
            })
            .where(inArray(financeInvoices.id, invoiceIds))
            .returning({ id: financeInvoices.id })
        ).length;

  // 5. A pagar ligado ao cliente: fica com a agência.
  const payables = entryRows.filter((row) => row.direction === FinanceDirection.Payable);
  if (payables.length > 0) {
    await tx
      .update(financeEntries)
      .set({ clientId: null })
      .where(
        inArray(
          financeEntries.id,
          payables.map((row) => row.id),
        ),
      );
  }

  // 4. Fees (os valores saem em cascata) e o perfil de cobrança.
  if (recurrenceIds.length > 0) {
    await tx.delete(financeRecurrences).where(inArray(financeRecurrences.id, recurrenceIds));
  }
  const deletedProfiles = await tx
    .delete(financeClientProfiles)
    .where(eq(financeClientProfiles.clientId, clientId))
    .returning({ id: financeClientProfiles.id });

  const result: DetachClientFinanceResult = {
    anonymizedEntries: kept.length,
    deletedEntries: dropped.length,
    keptInvoices,
    detachedPayables: payables.length,
    deletedRecurrences: recurrenceIds.length,
    deletedFiles: otherFiles.length,
    copiedInvoiceFiles,
    missingInvoiceFiles,
    paths: otherFiles.map((file) => file.path),
    ulids: [
      ...receivables.map((row) => row.ulid),
      ...recurrenceUlids,
      ...invoices.map((row) => row.ulid),
    ],
  };

  // 6. O histórico mantido deixa de apontar para o cliente e perde o texto livre e a pessoa do
  // cliente (F415-01); só os eventos dele, pelo desvio controlado do guarda.
  await tx
    .update(financeEvents)
    .set({
      clientUlid: null,
      reason: redactedWhenPresent(financeEvents.reason),
      actorLabel: sql`case when ${financeEvents.source} = ${FinanceEventSource.Portal} then ${FINANCE_LGPD_TEXT.erasedPersonLabel} else ${financeEvents.actorLabel} end`,
      actorUserUlid: sql`case when ${financeEvents.source} = ${FinanceEventSource.Portal} then null else ${financeEvents.actorUserUlid} end`,
    })
    .where(eq(financeEvents.clientUlid, input.clientUlid));
  await tx.execute(sql`select set_config(${FINANCE_ERASE_SETTING}, '', true)`);

  // O evento do cliente que deixou de existir, só com contagens (e só se ele tinha algum
  // financeiro: o cliente sem nada no financeiro não deixa rastro aqui).
  const hadFinance =
    entryRows.length +
      recurrenceIds.length +
      invoiceIds.length +
      files.length +
      deletedCollection.length +
      deletedLinks.length +
      deletedProfiles.length >
    0;
  if (hadFinance) {
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Client,
      entityUlid: input.clientUlid,
      clientUlid: input.clientUlid,
      event: FinanceEventType.ClientErased,
      actor: input.actor,
      after: {
        anonymizedEntries: result.anonymizedEntries,
        deletedEntries: result.deletedEntries,
        keptInvoices: result.keptInvoices,
        detachedPayables: result.detachedPayables,
        deletedRecurrences: result.deletedRecurrences,
        deletedFiles: result.deletedFiles,
        copiedInvoiceFiles: result.copiedInvoiceFiles,
      },
      reason: FINANCE_LGPD_TEXT.eventReason,
    });
  }
  return result;
}

/**
 * O cliente tem financeiro que fica guardado na exclusão (título a receber com recebimento ou nota,
 * ou nota fiscal)? A tela LGPD mostra o aviso da retenção fiscal (H.9). Sem escopo: quem chama já
 * conferiu que a pessoa pode excluir o cliente.
 */
export async function clientHasRetainedFinance(db: DbOrTx, clientId: number): Promise<boolean> {
  const result = await db.execute<{ retained: boolean }>(
    sql`select (
      exists (select 1 from ${financeInvoices} where ${financeInvoices.clientId} = ${clientId})
      or exists (
        select 1 from ${financeEntries}
        where ${financeEntries.clientId} = ${clientId}
          and ${financeEntries.direction} = ${FinanceDirection.Receivable}
          and (
            ${financeEntries.invoiceId} is not null
            or exists (select 1 from ${financePayments} where ${financePayments.entryId} = ${financeEntries.id})
          )
      )
    ) as retained`,
  );
  return result.rows[0]?.retained === true;
}
