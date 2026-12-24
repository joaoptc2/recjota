import 'server-only';
import { and, asc, count, eq, gt, gte, inArray, isNotNull, isNull, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { isAgency, seesEveryClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { commercialLinks, contracts, quotes } from '@/server/db/schema';
import { readSequences, type SequenceRow, setSequenceFloor } from '@/server/lib/document-sequences';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import {
  CommercialActorKind,
  CommercialEventType,
  CommercialLinkRevokedReason,
  type DocumentSequenceScope,
} from '@/shared/enums';
import { COMMERCIAL_RESTORE_TEXT, sequencesSkippedLine } from '@/shared/rules/commercial/restore';
import { appendCommercialEvent, contractDocumentKey, quoteDocumentKey, userActor } from './events';
import { documentNumberOf } from './numbering';
import { loadQuoteParty, partyName } from './quote-data';
import { COMMERCIAL_NOT_FOUND, lockContract, lockQuote } from './records';

/**
 * O comercial na guarda de restauração (ESPEC-FASES-2-4, A.15 e G.9; passo C9).
 *
 * - `posts:before-restore` guarda, no banco que esteve no ar, a **numeração** usada
 *   (`document_sequences`, seção `sequences` compartilhada com a Fase 4) e os orçamentos aceitos e
 *   contratos assinados depois do ponto (seção `commercial`, só ULIDs).
 * - `posts:after-restore`, no banco restaurado: (1) sobe cada sequência ao que já tinha sido usado
 *   (`setSequenceFloor`, nunca desce), com a linha de auditoria "Números … pulados pela
 *   restauração" — nenhum documento novo repete um número que o cliente já recebeu; (2) revoga
 *   **todos** os links comerciais válidos (`revoked_reason='restore'`): o link que o banco voltou a
 *   achar válido pode ser de uma versão que o cliente já aceitou, ou ter sido revogado depois do
 *   ponto; (3) marca `restore_attention_at` + evento `restore.attention` nos orçamentos e contratos
 *   da lista que existem no banco restaurado (a tela bloqueia enviar, revisar e gerar contrato até
 *   alguém conferir o comprovante — `clearRestoreAttention`, de owner ou admin) e devolve as linhas
 *   "Reenvie ou confira: 2026/113 (Clínica Sol)".
 *
 * Idempotente: rodar de novo não desce sequência, não revoga o já revogado e não marca de novo.
 */

const SYSTEM_ACTOR = Object.freeze({ kind: CommercialActorKind.System, label: 'Sistema' });

export interface CommercialRestoreDoc {
  ulid: string;
  number: string | null;
  party: string | null;
}

export interface CommercialRestoreSnapshot {
  sequences: SequenceRow[];
  acceptedQuotes: CommercialRestoreDoc[];
  signedContracts: CommercialRestoreDoc[];
}

const sinceCondition = (column: Parameters<typeof gte>[0], since: Date | null): SQL | undefined =>
  since === null ? undefined : gte(column, since);

/**
 * O que o `posts:before-restore` guarda do comercial: a numeração inteira e os documentos aceitos
 * ou assinados desde `since` (a hora do backup; na importação, a marca do importador; `null` =
 * todos).
 */
export async function listCommercialRestore(
  ctx: RequestContext,
  since: Date | null,
): Promise<CommercialRestoreSnapshot> {
  const db = getDb();
  const sequences = await readSequences(db);
  const quoteRows = await db
    .select()
    .from(quotes)
    .where(
      and(
        tenantScope(ctx, quotes.clientId),
        isNotNull(quotes.acceptedAt),
        sinceCondition(quotes.acceptedAt, since),
      ),
    )
    .orderBy(asc(quotes.acceptedAt), asc(quotes.id));
  const acceptedQuotes: CommercialRestoreDoc[] = [];
  for (const quote of quoteRows) {
    const party = await loadQuoteParty(db, quote);
    acceptedQuotes.push({
      ulid: quote.ulid,
      number: documentNumberOf('quote', quote),
      party: partyName(party),
    });
  }
  const contractRows = await db
    .select({
      ulid: contracts.ulid,
      numberYear: contracts.numberYear,
      numberSeq: contracts.numberSeq,
      quoteId: contracts.quoteId,
    })
    .from(contracts)
    .where(
      and(
        tenantScope(ctx, contracts.clientId),
        isNotNull(contracts.signedAt),
        sinceCondition(contracts.signedAt, since),
      ),
    )
    .orderBy(asc(contracts.signedAt), asc(contracts.id));
  const signedContracts: CommercialRestoreDoc[] = [];
  for (const contract of contractRows) {
    const [quote] = await db
      .select({ clientId: quotes.clientId, leadId: quotes.leadId })
      .from(quotes)
      .where(eq(quotes.id, contract.quoteId))
      .limit(1);
    signedContracts.push({
      ulid: contract.ulid,
      number: documentNumberOf('contract', contract),
      party: quote === undefined ? null : partyName(await loadQuoteParty(db, quote)),
    });
  }
  return { sequences, acceptedQuotes, signedContracts };
}

export interface CommercialRestoreList {
  /** Ausentes numa lista gravada antes da Fase 3: nada a fazer. */
  sequences?: ReadonlyArray<{ scope: DocumentSequenceScope; year: number; last: number }>;
  commercial?: { acceptedQuotes: readonly string[]; signedContracts: readonly string[] };
}

export interface AppliedCommercialRestore {
  /** As sequências que subiram (de → até), na ordem da lista. */
  sequencesRaised: Array<{ scope: DocumentSequenceScope; year: number; from: number; to: number }>;
  linksRevoked: number;
  /** Os documentos que existem no banco restaurado (marcados agora ou já marcados antes). */
  marked: Array<CommercialRestoreDoc & { kind: 'quote' | 'contract' }>;
  /** ULIDs da lista que não existem no banco restaurado (feitos depois do ponto). */
  missing: string[];
}

/** Sobe uma sequência e devolve o intervalo pulado (ou `null`, se o banco já estava à frente). */
async function raiseSequence(
  scope: DocumentSequenceScope,
  year: number,
  last: number,
): Promise<{ from: number; to: number } | null> {
  if (last < 1) {
    return null;
  }
  return withTransaction(async (tx) => {
    const current = (await readSequences(tx)).find(
      (row) => row.scope === scope && row.year === year,
    );
    const before = current?.last ?? 0;
    if (before >= last) {
      return null;
    }
    await setSequenceFloor(tx, scope, year, last + 1);
    await recordActivity(
      {
        logName: 'DocumentSequence',
        description: sequencesSkippedLine(scope, year, before + 1, last),
        event: 'restore',
        subject: null,
        causerId: null,
        properties: { scope, year, de: before + 1, ate: last },
      },
      tx,
    );
    return { from: before + 1, to: last };
  });
}

async function markQuote(
  ulid: string,
  pointLabel: string,
  now: Date,
): Promise<CommercialRestoreDoc | null> {
  const [found] = await getDb().select({ id: quotes.id }).from(quotes).where(eq(quotes.ulid, ulid));
  if (found === undefined) {
    return null;
  }
  return withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.id);
    if (quote.restoreAttentionAt === null) {
      await tx.update(quotes).set({ restoreAttentionAt: now }).where(eq(quotes.id, quote.id));
      await appendCommercialEvent(tx, {
        documentKey: quoteDocumentKey(quote.ulid),
        type: CommercialEventType.RestoreAttention,
        actor: SYSTEM_ACTOR,
        data: { point: pointLabel },
        refs: { quoteId: quote.id },
      });
    }
    return {
      ulid: quote.ulid,
      number: documentNumberOf('quote', quote),
      party: partyName(await loadQuoteParty(tx, quote)),
    };
  });
}

async function markContract(
  ulid: string,
  pointLabel: string,
  now: Date,
): Promise<CommercialRestoreDoc | null> {
  const [found] = await getDb()
    .select({ id: contracts.id, quoteId: contracts.quoteId })
    .from(contracts)
    .where(eq(contracts.ulid, ulid));
  if (found === undefined) {
    return null;
  }
  return withTransaction(async (tx) => {
    // Ordem global: o orçamento antes do contrato.
    const quote = await lockQuote(tx, found.quoteId);
    const contract = await lockContract(tx, found.id);
    if (contract.restoreAttentionAt === null) {
      await tx
        .update(contracts)
        .set({ restoreAttentionAt: now })
        .where(eq(contracts.id, contract.id));
      await appendCommercialEvent(tx, {
        documentKey: contractDocumentKey(contract.ulid),
        type: CommercialEventType.RestoreAttention,
        actor: SYSTEM_ACTOR,
        data: { point: pointLabel },
        refs: { contractId: contract.id },
      });
    }
    return {
      ulid: contract.ulid,
      number: documentNumberOf('contract', contract),
      party: partyName(await loadQuoteParty(tx, quote)),
    };
  });
}

/** Revoga todos os links comerciais ainda válidos (`restore`), em lotes. */
async function revokeAllCommercialLinks(now: Date): Promise<number> {
  let total = 0;
  for (;;) {
    const batch = getDb()
      .select({ id: commercialLinks.id })
      .from(commercialLinks)
      .where(and(isNull(commercialLinks.revokedAt), gt(commercialLinks.expiresAt, now)))
      .limit(1_000);
    const revoked = await getDb()
      .update(commercialLinks)
      .set({ revokedAt: now, revokedReason: CommercialLinkRevokedReason.Restore })
      .where(
        and(
          inArray(commercialLinks.id, batch),
          isNull(commercialLinks.revokedAt),
          gt(commercialLinks.expiresAt, now),
        ),
      )
      .returning({ id: commercialLinks.id });
    total += revoked.length;
    if (revoked.length < 1_000) {
      return total;
    }
  }
}

/** O after-restore do comercial (o banco restaurado; depois dos posts e dos clientes). */
export async function applyCommercialRestore(
  list: CommercialRestoreList,
  pointLabel: string,
  now: Date,
): Promise<AppliedCommercialRestore> {
  const sequencesRaised: AppliedCommercialRestore['sequencesRaised'] = [];
  for (const row of list.sequences ?? []) {
    const raised = await raiseSequence(row.scope, row.year, row.last);
    if (raised !== null) {
      sequencesRaised.push({ scope: row.scope, year: row.year, ...raised });
    }
  }
  const linksRevoked = await revokeAllCommercialLinks(now);
  const marked: AppliedCommercialRestore['marked'] = [];
  const missing: string[] = [];
  for (const ulid of list.commercial?.acceptedQuotes ?? []) {
    const doc = await markQuote(ulid, pointLabel, now);
    if (doc === null) missing.push(ulid);
    else marked.push({ ...doc, kind: 'quote' });
  }
  for (const ulid of list.commercial?.signedContracts ?? []) {
    const doc = await markContract(ulid, pointLabel, now);
    if (doc === null) missing.push(ulid);
    else marked.push({ ...doc, kind: 'contract' });
  }
  return { sequencesRaised, linksRevoked, marked, missing };
}

/** Quantos orçamentos e contratos o banco atual tem (o aviso do `posts:laravel-rollback`). */
export async function countCommercialDocuments(
  ctx: RequestContext,
): Promise<{ quotes: number; contracts: number }> {
  const [quoteCount] = await getDb()
    .select({ total: count() })
    .from(quotes)
    .where(tenantScope(ctx, quotes.clientId));
  const [contractCount] = await getDb()
    .select({ total: count() })
    .from(contracts)
    .where(tenantScope(ctx, contracts.clientId));
  return { quotes: Number(quoteCount?.total ?? 0), contracts: Number(contractCount?.total ?? 0) };
}

const clearSchema = z.object({
  kind: z.enum(['quote', 'contract']),
  ulid: z.string().trim().min(1).max(40),
});

/**
 * "Conferi o comprovante" (G.9): tira a marca da restauração do orçamento ou do contrato, com o
 * evento `restore.cleared`. Só owner ou admin (quem alcança todos os clientes na agência).
 */
export async function clearRestoreAttention(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; cleared: boolean }> {
  const data = parseInput(clearSchema, input);
  if (ctx.system || ctx.user === null || !isAgency(ctx) || !seesEveryClient(ctx)) {
    throw new ForbiddenError(COMMERCIAL_RESTORE_TEXT.clearForbidden);
  }
  const ulid = data.ulid.toUpperCase();
  if (data.kind === 'quote') {
    const [found] = await getDb()
      .select({ id: quotes.id })
      .from(quotes)
      .where(eq(quotes.ulid, ulid));
    if (found === undefined) {
      throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
    }
    return withTransaction(async (tx) => {
      const quote = await lockQuote(tx, found.id);
      if (quote.restoreAttentionAt === null) {
        return { message: COMMERCIAL_RESTORE_TEXT.notMarked, cleared: false };
      }
      await tx.update(quotes).set({ restoreAttentionAt: null }).where(eq(quotes.id, quote.id));
      await appendCommercialEvent(tx, {
        documentKey: quoteDocumentKey(quote.ulid),
        type: CommercialEventType.RestoreCleared,
        actor: userActor(ctx),
        refs: { quoteId: quote.id },
      });
      return { message: COMMERCIAL_RESTORE_TEXT.cleared, cleared: true };
    });
  }
  const [found] = await getDb()
    .select({ id: contracts.id, quoteId: contracts.quoteId })
    .from(contracts)
    .where(eq(contracts.ulid, ulid));
  if (found === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.contract);
  }
  return withTransaction(async (tx) => {
    await lockQuote(tx, found.quoteId);
    const contract = await lockContract(tx, found.id);
    if (contract.restoreAttentionAt === null) {
      return { message: COMMERCIAL_RESTORE_TEXT.notMarked, cleared: false };
    }
    await tx
      .update(contracts)
      .set({ restoreAttentionAt: null })
      .where(eq(contracts.id, contract.id));
    await appendCommercialEvent(tx, {
      documentKey: contractDocumentKey(contract.ulid),
      type: CommercialEventType.RestoreCleared,
      actor: userActor(ctx),
      refs: { contractId: contract.id },
    });
    return { message: COMMERCIAL_RESTORE_TEXT.cleared, cleared: true };
  });
}
