import 'server-only';
import type { ZipArchive } from 'archiver';
import { and, asc, eq, gt, inArray, isNotNull, or, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { RequestContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import type { Transaction } from '@/server/db/client';
import {
  commercialEvents,
  commercialLeads,
  commercialLinks,
  contractSigners,
  contracts,
  contractVersions,
  quoteAcceptances,
  quoteInstallments,
  quoteItems,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import type { Logger } from '@/server/lib/logger';
import { appendAndWait, appendStoredFile } from '@/server/lib/zip-stream';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import { exportRow } from './export-rows';

/**
 * O comercial na exportação LGPD do cliente (ESPEC-FASES-2-4, A.14; passo C9): os orçamentos (com
 * versões, itens, parcelas e aceites), os contratos (versões e signatários), a trilha, os links
 * (sem o hash do token, `EXPORT_SECRET_COLUMNS`) e o contato de origem (o que virou este cliente).
 * Os desafios de código não entram. Os arquivos: o HTML congelado de cada versão (orçamento e
 * contrato), o PDF da versão enviada do orçamento, o comprovante do aceite, o anexo do aceite
 * informado e o PDF final assinado do contrato — os PDFs de prova; o PDF da versão do contrato é
 * regerável a partir do HTML e fica de fora, como os .zip das galerias.
 *
 * Tudo pelo escopo de quem exporta (`tenantScope` no `client_id` do orçamento ou do contrato), em
 * lotes pela chave, na transação de leitura da exportação.
 */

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

/** Linhas de uma tabela que batem com a condição, em lotes, já no formato da exportação. */
async function* rowsWhere(
  tx: Transaction,
  table: PgTable & { id: PgColumn },
  condition: SQL | undefined,
): AsyncGenerator<Record<string, unknown>[]> {
  for await (const rows of keyset(
    (after) =>
      tx
        .select()
        .from(table)
        .where(and(condition, gt(table.id, after)))
        .orderBy(asc(table.id))
        .limit(BATCH) as unknown as Promise<Row[]>,
  )) {
    yield rows.map((row) => exportRow(table, row));
  }
}

function clientQuoteIds(tx: Transaction, ctx: RequestContext, clientId: number) {
  return tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(tenantScope(ctx, quotes.clientId), eq(quotes.clientId, clientId)));
}

function clientContractIds(tx: Transaction, ctx: RequestContext, clientId: number) {
  return tx
    .select({ id: contracts.id })
    .from(contracts)
    .where(and(tenantScope(ctx, contracts.clientId), eq(contracts.clientId, clientId)));
}

function clientVersionIds(tx: Transaction, ctx: RequestContext, clientId: number) {
  return tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .where(inArray(quoteVersions.quoteId, clientQuoteIds(tx, ctx, clientId)));
}

function clientContractVersionIds(tx: Transaction, ctx: RequestContext, clientId: number) {
  return tx
    .select({ id: contractVersions.id })
    .from(contractVersions)
    .where(inArray(contractVersions.contractId, clientContractIds(tx, ctx, clientId)));
}

function clientSignerIds(tx: Transaction, ctx: RequestContext, clientId: number) {
  return tx
    .select({ id: contractSigners.id })
    .from(contractSigners)
    .where(inArray(contractSigners.contractVersionId, clientContractVersionIds(tx, ctx, clientId)));
}

function convertedLeadIds(tx: Transaction, ctx: RequestContext, clientId: number) {
  return tx
    .select({ id: commercialLeads.id })
    .from(commercialLeads)
    .where(
      and(
        tenantScope(ctx, commercialLeads.convertedClientId),
        eq(commercialLeads.convertedClientId, clientId),
      ),
    );
}

export interface CommercialJsonEntry {
  name: string;
  batches: () => AsyncIterable<readonly unknown[]>;
}

/** As entradas JSON do comercial (na ordem da tabela consolidada da A.14). */
export function commercialJsonEntries(
  tx: Transaction,
  ctx: RequestContext,
  clientId: number,
): CommercialJsonEntry[] {
  return [
    {
      name: 'orcamentos.json',
      batches: () =>
        rowsWhere(
          tx,
          quotes,
          and(tenantScope(ctx, quotes.clientId), eq(quotes.clientId, clientId)),
        ),
    },
    {
      name: 'versoes_de_orcamento.json',
      batches: () =>
        rowsWhere(
          tx,
          quoteVersions,
          inArray(quoteVersions.quoteId, clientQuoteIds(tx, ctx, clientId)),
        ),
    },
    {
      name: 'itens_de_orcamento.json',
      batches: () =>
        rowsWhere(
          tx,
          quoteItems,
          inArray(quoteItems.quoteVersionId, clientVersionIds(tx, ctx, clientId)),
        ),
    },
    {
      name: 'parcelas_de_orcamento.json',
      batches: () =>
        rowsWhere(
          tx,
          quoteInstallments,
          inArray(quoteInstallments.quoteVersionId, clientVersionIds(tx, ctx, clientId)),
        ),
    },
    {
      name: 'aceites.json',
      batches: () =>
        rowsWhere(
          tx,
          quoteAcceptances,
          inArray(quoteAcceptances.quoteId, clientQuoteIds(tx, ctx, clientId)),
        ),
    },
    {
      name: 'contratos.json',
      batches: () =>
        rowsWhere(
          tx,
          contracts,
          and(tenantScope(ctx, contracts.clientId), eq(contracts.clientId, clientId)),
        ),
    },
    {
      name: 'versoes_de_contrato.json',
      batches: () =>
        rowsWhere(
          tx,
          contractVersions,
          inArray(contractVersions.contractId, clientContractIds(tx, ctx, clientId)),
        ),
    },
    {
      name: 'signatarios.json',
      batches: () =>
        rowsWhere(
          tx,
          contractSigners,
          inArray(contractSigners.contractVersionId, clientContractVersionIds(tx, ctx, clientId)),
        ),
    },
    {
      name: 'trilha_comercial.json',
      batches: () =>
        rowsWhere(
          tx,
          commercialEvents,
          or(
            inArray(commercialEvents.quoteId, clientQuoteIds(tx, ctx, clientId)),
            inArray(commercialEvents.contractId, clientContractIds(tx, ctx, clientId)),
            inArray(commercialEvents.leadId, convertedLeadIds(tx, ctx, clientId)),
          ),
        ),
    },
    {
      name: 'links_comerciais.json',
      batches: () =>
        rowsWhere(
          tx,
          commercialLinks,
          or(
            inArray(commercialLinks.quoteId, clientQuoteIds(tx, ctx, clientId)),
            inArray(commercialLinks.contractSignerId, clientSignerIds(tx, ctx, clientId)),
          ),
        ),
    },
    {
      name: 'contato_de_origem.json',
      batches: () =>
        rowsWhere(
          tx,
          commercialLeads,
          and(
            tenantScope(ctx, commercialLeads.convertedClientId),
            eq(commercialLeads.convertedClientId, clientId),
          ),
        ),
    },
  ];
}

/** "2026/113" → "2026-113" (nome de arquivo); sem número → o ULID. */
export function documentFileStem(
  kind: 'quote' | 'contract',
  row: { numberYear: number | null; numberSeq: number | null; ulid: string },
): string {
  if (row.numberYear === null || row.numberSeq === null) {
    return row.ulid;
  }
  return formatDocumentNumber(kind, row.numberYear, row.numberSeq).replaceAll('/', '-');
}

function extensionOf(path: string): string {
  const match = /\.([a-z0-9]{1,5})$/i.exec(path);
  return match?.[1]?.toLowerCase() ?? 'bin';
}

/** Os arquivos do comercial (HTML congelado e PDFs de prova) no .zip. */
export async function appendCommercialFiles(
  archive: ZipArchive,
  tx: Transaction,
  ctx: RequestContext,
  clientId: number,
  log: Logger,
): Promise<void> {
  for await (const rows of keyset(
    (after) =>
      tx
        .select({
          id: quoteVersions.id,
          version: quoteVersions.version,
          html: quoteVersions.documentHtml,
          pdfPath: quoteVersions.pdfPath,
          numberYear: quotes.numberYear,
          numberSeq: quotes.numberSeq,
          ulid: quotes.ulid,
        })
        .from(quoteVersions)
        .innerJoin(quotes, eq(quotes.id, quoteVersions.quoteId))
        .where(
          and(
            tenantScope(ctx, quotes.clientId),
            eq(quotes.clientId, clientId),
            isNotNull(quoteVersions.frozenAt),
            gt(quoteVersions.id, after),
          ),
        )
        .orderBy(asc(quoteVersions.id))
        .limit(BATCH) as unknown as Promise<Row[]>,
  )) {
    for (const row of rows as unknown as Array<{
      version: number;
      html: string | null;
      pdfPath: string | null;
      numberYear: number | null;
      numberSeq: number | null;
      ulid: string;
    }>) {
      const stem = `orcamentos/${documentFileStem('quote', row)}-v${row.version}`;
      if (row.html !== null) {
        await appendAndWait(archive, row.html, { name: `${stem}.html` });
      }
      if (row.pdfPath !== null) {
        await appendStoredFile(archive, row.pdfPath, `${stem}.pdf`, { log });
      }
    }
  }
  for await (const rows of keyset(
    (after) =>
      tx
        .select({
          id: quoteAcceptances.id,
          ulid: quoteAcceptances.ulid,
          receipt: quoteAcceptances.receiptPdfPath,
          evidence: quoteAcceptances.reportedEvidencePath,
          version: quoteVersions.version,
          numberYear: quotes.numberYear,
          numberSeq: quotes.numberSeq,
          quoteUlid: quotes.ulid,
        })
        .from(quoteAcceptances)
        .innerJoin(quotes, eq(quotes.id, quoteAcceptances.quoteId))
        .innerJoin(quoteVersions, eq(quoteVersions.id, quoteAcceptances.quoteVersionId))
        .where(
          and(
            tenantScope(ctx, quotes.clientId),
            eq(quotes.clientId, clientId),
            gt(quoteAcceptances.id, after),
          ),
        )
        .orderBy(asc(quoteAcceptances.id))
        .limit(BATCH) as unknown as Promise<Row[]>,
  )) {
    for (const row of rows as unknown as Array<{
      ulid: string;
      receipt: string | null;
      evidence: string | null;
      version: number;
      numberYear: number | null;
      numberSeq: number | null;
      quoteUlid: string;
    }>) {
      const stem = `orcamentos/${documentFileStem('quote', { ...row, ulid: row.quoteUlid })}-v${row.version}`;
      if (row.receipt !== null) {
        await appendStoredFile(archive, row.receipt, `${stem}-comprovante.pdf`, { log });
      }
      if (row.evidence !== null) {
        await appendStoredFile(
          archive,
          row.evidence,
          `${stem}-anexo-do-aceite-${row.ulid}.${extensionOf(row.evidence)}`,
          { log },
        );
      }
    }
  }
  for await (const rows of keyset(
    (after) =>
      tx
        .select({
          id: contractVersions.id,
          version: contractVersions.version,
          html: contractVersions.documentHtml,
          finalPdfPath: contractVersions.finalPdfPath,
          numberYear: contracts.numberYear,
          numberSeq: contracts.numberSeq,
          ulid: contracts.ulid,
        })
        .from(contractVersions)
        .innerJoin(contracts, eq(contracts.id, contractVersions.contractId))
        .where(
          and(
            tenantScope(ctx, contracts.clientId),
            eq(contracts.clientId, clientId),
            isNotNull(contractVersions.frozenAt),
            gt(contractVersions.id, after),
          ),
        )
        .orderBy(asc(contractVersions.id))
        .limit(BATCH) as unknown as Promise<Row[]>,
  )) {
    for (const row of rows as unknown as Array<{
      version: number;
      html: string | null;
      finalPdfPath: string | null;
      numberYear: number | null;
      numberSeq: number | null;
      ulid: string;
    }>) {
      const stem = `contratos/${documentFileStem('contract', row)}-v${row.version}`;
      if (row.html !== null) {
        await appendAndWait(archive, row.html, { name: `${stem}.html` });
      }
      if (row.finalPdfPath !== null) {
        await appendStoredFile(archive, row.finalPdfPath, `${stem}-assinado.pdf`, { log });
      }
    }
  }
}
