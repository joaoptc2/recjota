import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy, contractPolicy, quotePolicy } from '@/server/authz/policies';
import { assertCan, can, isAgency } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { contracts, quotes, quoteVersions } from '@/server/db/schema';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { contractNumberLabel, quoteNumberLabel } from '@/shared/commercial-view';
import type { ContractStatus, QuoteStatus } from '@/shared/enums';

/**
 * Seção "Comercial" da página do cliente (ESPEC-FASES-2-4, G.5.4 `clientCommercialSection`;
 * G.6): os orçamentos e contratos mais recentes do cliente. Só para quem vê o comercial
 * (`commercial.view`); o cliente é carregado por ULID e autorizado pela policy do cliente.
 * Devolve `null` para quem não vê o comercial (a seção some, sem erro).
 */

export const CLIENT_SECTION_LIMIT = 5;

export interface ClientCommercialSection {
  quotes: {
    ulid: string;
    numberLabel: string;
    version: number;
    title: string;
    status: QuoteStatus;
    totalOnceCents: number;
    totalMonthlyCents: number;
  }[];
  contracts: {
    ulid: string;
    numberLabel: string;
    title: string;
    status: ContractStatus;
  }[];
}

export async function clientCommercialSection(
  ctx: RequestContext,
  clientUlid: string,
): Promise<ClientCommercialSection | null> {
  if (!isAgency(ctx) || !can(ctx, quotePolicy, 'viewAny')) {
    return null;
  }
  const db = getDb();
  const client = await findClientByUlid(clientUlid, db);
  assertCan(ctx, clientPolicy, 'view', client);
  const quoteRows = await db
    .select({
      quote: quotes,
      totalOnceCents: quoteVersions.totalOnceCents,
      totalMonthlyCents: quoteVersions.totalMonthlyCents,
    })
    .from(quotes)
    .leftJoin(
      quoteVersions,
      and(eq(quoteVersions.quoteId, quotes.id), eq(quoteVersions.version, quotes.currentVersion)),
    )
    .where(eq(quotes.clientId, client.id))
    .orderBy(desc(quotes.updatedAt), desc(quotes.id))
    .limit(CLIENT_SECTION_LIMIT);
  const contractRows = can(ctx, contractPolicy, 'viewAny')
    ? await db
        .select()
        .from(contracts)
        .where(eq(contracts.clientId, client.id))
        .orderBy(desc(contracts.updatedAt), desc(contracts.id))
        .limit(CLIENT_SECTION_LIMIT)
    : [];
  return {
    quotes: quoteRows.map((row) => ({
      ulid: row.quote.ulid,
      numberLabel: quoteNumberLabel(row.quote.numberYear, row.quote.numberSeq),
      version: row.quote.currentVersion,
      title: row.quote.title,
      status: row.quote.status,
      totalOnceCents: row.totalOnceCents ?? 0,
      totalMonthlyCents: row.totalMonthlyCents ?? 0,
    })),
    contracts: contractRows.map((contract) => ({
      ulid: contract.ulid,
      numberLabel: contractNumberLabel(contract.numberYear, contract.numberSeq),
      title: contract.title,
      status: contract.status,
    })),
  };
}
