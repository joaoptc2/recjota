import 'server-only';
import { and, count, desc, eq, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import { clampPage, totalPagesFor } from '@/components/ui/pagination-logic';
import type { RequestContext } from '@/server/authz/context';
import { commercialLeadPolicy, contractPolicy, quotePolicy } from '@/server/authz/policies';
import { assertCan, can, seesEveryClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import {
  clients,
  commercialLeads,
  contractSigners,
  contracts,
  contractVersions,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import {
  type CommercialTab,
  contractNumberLabel,
  quoteNumberLabel,
} from '@/shared/commercial-view';
import { ContractStatus, QuoteStatus, SignerParty, SignerStatus } from '@/shared/enums';
import {
  type ContractHubFilter,
  EXPIRING_SOON_DAYS,
  HUB_PAGE_SIZE,
  likePattern,
  parseDocumentNumberSearch,
  type QuoteHubFilter,
} from '@/shared/rules/commercial/hub';
import { leadDisplayName } from '@/shared/rules/commercial/leads';

/**
 * Hub Comercial (ESPEC-FASES-2-4, G.5.4 `commercialHub` e G.6): as abas Orçamentos e Contratos
 * (consultas simples; o editor e o detalhe chegam no passo C10b) e os quatro atalhos com contagem
 * — "Aguardando aceite", "Vencem em 3 dias", "Aguardando assinatura" e "Falta a sua assinatura".
 *
 * Alcance: orçamento de cliente pelo `tenantScope` (cliente arquivado fora); orçamento de contato
 * (sem cliente) pela regra da policy — quem vê todos os clientes, o responsável pelo orçamento ou
 * o responsável pelo contato — e só sem cliente ativo escolhido (o cliente ativo filtra as listas).
 * Contrato é sempre de cliente: `tenantScope`. 20 por página.
 */

export interface HubCounts {
  awaitingAcceptance: number;
  expiringSoon: number;
  awaitingSignatures: number;
  mineToSign: number;
}

export interface QuoteHubRow {
  ulid: string;
  numberLabel: string;
  version: number;
  title: string;
  status: QuoteStatus;
  partyName: string;
  /** O orçamento é de um contato (ainda não é cliente). */
  isLead: boolean;
  totalOnceCents: number;
  totalMonthlyCents: number;
  expiresAt: Date | null;
}

export interface ContractHubRow {
  ulid: string;
  numberLabel: string;
  title: string;
  status: ContractStatus;
  clientName: string;
  signedAt: Date | null;
  /** Falta a assinatura de quem está vendo (representante da agência). */
  mineToSign: boolean;
}

export interface HubPage<Row> {
  rows: Row[];
  page: number;
  totalPages: number;
  total: number;
  /** Total da aba sem filtro nem busca (o vazio "nenhum ainda" × "nenhum com estes filtros"). */
  unfilteredTotal: number;
}

export interface CommercialHubAccess {
  quotes: boolean;
  contracts: boolean;
  leads: boolean;
  catalog: boolean;
}

/** Quem abre o hub: a agência com `commercial.view` (o criador não vê o Comercial). */
export function commercialHubAccess(ctx: RequestContext): CommercialHubAccess {
  assertCan(ctx, quotePolicy, 'viewAny');
  return {
    quotes: true,
    contracts: can(ctx, contractPolicy, 'viewAny'),
    leads: can(ctx, commercialLeadPolicy, 'viewAny'),
    catalog: true,
  };
}

/** A aba pedida, ou Orçamentos quando a pessoa não alcança a aba. */
export function allowedHubTab(access: CommercialHubAccess, tab: CommercialTab): CommercialTab {
  if (tab === 'contratos' && !access.contracts) return 'orcamentos';
  if (tab === 'contatos' && !access.leads) return 'orcamentos';
  return tab;
}

/** Condição SQL do alcance dos orçamentos (cliente pelo `tenantScope`, contato pela policy). */
export function quoteScope(ctx: RequestContext): SQL {
  const byClient = and(
    isNotNull(quotes.clientId),
    tenantScope(ctx, quotes.clientId),
    isNull(clients.deletedAt),
  ) as SQL;
  if (ctx.activeClientId !== null) {
    return byClient;
  }
  const userId = ctx.user?.id;
  const leadReach = seesEveryClient(ctx)
    ? sql`true`
    : userId === undefined
      ? sql`false`
      : (or(eq(quotes.ownerUserId, userId), eq(commercialLeads.ownerUserId, userId)) as SQL);
  const byLead = and(isNull(quotes.clientId), isNotNull(quotes.leadId), leadReach) as SQL;
  return or(byClient, byLead) as SQL;
}

export function quoteFilterCondition(filter: QuoteHubFilter): SQL | undefined {
  if (filter.kind === 'status') {
    return eq(quotes.status, filter.status);
  }
  if (filter.kind === 'expiring-soon') {
    return and(
      eq(quotes.status, QuoteStatus.Sent),
      sql`${quotes.expiresAt} > now()`,
      sql`${quotes.expiresAt} <= now() + make_interval(days => ${EXPIRING_SOON_DAYS})`,
    );
  }
  return undefined;
}

function quoteSearchCondition(q: string | null | undefined): SQL | undefined {
  if (!q) {
    return undefined;
  }
  const pattern = likePattern(q);
  const number = parseDocumentNumberSearch(q);
  return or(
    sql`${quotes.title} ilike ${pattern}`,
    sql`${clients.name} ilike ${pattern}`,
    sql`${commercialLeads.contactName} ilike ${pattern}`,
    sql`${commercialLeads.organizationName} ilike ${pattern}`,
    number === null
      ? undefined
      : number.year === null
        ? eq(quotes.numberSeq, number.seq)
        : and(eq(quotes.numberYear, number.year), eq(quotes.numberSeq, number.seq)),
  );
}

function quotesFrom(db: ReturnType<typeof getDb>) {
  return {
    count: (where: SQL | undefined) =>
      db
        .select({ total: count() })
        .from(quotes)
        .leftJoin(clients, eq(clients.id, quotes.clientId))
        .leftJoin(commercialLeads, eq(commercialLeads.id, quotes.leadId))
        .where(where),
  };
}

export async function listHubQuotes(
  ctx: RequestContext,
  options: { filter?: QuoteHubFilter; q?: string | null; page?: unknown } = {},
): Promise<HubPage<QuoteHubRow>> {
  assertCan(ctx, quotePolicy, 'viewAny');
  const db = getDb();
  const scope = quoteScope(ctx);
  const where = and(
    scope,
    quoteFilterCondition(options.filter ?? { kind: 'all' }),
    quoteSearchCondition(options.q),
  );
  const [{ total } = { total: 0 }] = await quotesFrom(db).count(where);
  const [{ total: unfilteredTotal } = { total: 0 }] = await quotesFrom(db).count(scope);
  const totalPages = totalPagesFor(total, HUB_PAGE_SIZE);
  const page = clampPage(options.page, totalPages);
  const rows = await db
    .select({
      quote: quotes,
      clientName: clients.name,
      leadContactName: commercialLeads.contactName,
      leadOrganizationName: commercialLeads.organizationName,
      totalOnceCents: quoteVersions.totalOnceCents,
      totalMonthlyCents: quoteVersions.totalMonthlyCents,
    })
    .from(quotes)
    .leftJoin(clients, eq(clients.id, quotes.clientId))
    .leftJoin(commercialLeads, eq(commercialLeads.id, quotes.leadId))
    .leftJoin(
      quoteVersions,
      and(eq(quoteVersions.quoteId, quotes.id), eq(quoteVersions.version, quotes.currentVersion)),
    )
    .where(where)
    .orderBy(desc(quotes.updatedAt), desc(quotes.id))
    .limit(HUB_PAGE_SIZE)
    .offset((page - 1) * HUB_PAGE_SIZE);
  return {
    rows: rows.map((row) => {
      const isLead = row.quote.clientId === null;
      const partyName = isLead
        ? leadDisplayName({
            contactName: row.leadContactName ?? '',
            organizationName: row.leadOrganizationName,
          })
        : (row.clientName ?? '');
      return {
        ulid: row.quote.ulid,
        numberLabel: quoteNumberLabel(row.quote.numberYear, row.quote.numberSeq),
        version: row.quote.currentVersion,
        title: row.quote.title,
        status: row.quote.status,
        partyName,
        isLead,
        totalOnceCents: row.totalOnceCents ?? 0,
        totalMonthlyCents: row.totalMonthlyCents ?? 0,
        expiresAt: row.quote.status === QuoteStatus.Sent ? row.quote.expiresAt : null,
      };
    }),
    page,
    totalPages,
    total,
    unfilteredTotal,
  };
}

/** Contratos aguardando a assinatura de quem está vendo (signatário da contratada, pendente). */
export function mineToSignCondition(ctx: RequestContext): SQL {
  const userId = ctx.user?.id;
  if (userId === undefined) {
    return sql`false`;
  }
  return and(
    eq(contracts.status, ContractStatus.AwaitingSignatures),
    sql`exists (
      select 1 from ${contractVersions}
      join ${contractSigners} on ${contractSigners.contractVersionId} = ${contractVersions.id}
      where ${contractVersions.contractId} = ${contracts.id}
        and ${contractVersions.version} = ${contracts.currentVersion}
        and ${contractSigners.party} = ${SignerParty.Contratada}
        and ${contractSigners.status} = ${SignerStatus.Pending}
        and ${contractSigners.userId} = ${userId}
    )`,
  ) as SQL;
}

export function contractScope(ctx: RequestContext): SQL {
  return and(tenantScope(ctx, contracts.clientId), isNull(clients.deletedAt)) as SQL;
}

function contractFilterCondition(ctx: RequestContext, filter: ContractHubFilter): SQL | undefined {
  if (filter.kind === 'status') {
    return eq(contracts.status, filter.status);
  }
  if (filter.kind === 'mine-to-sign') {
    return mineToSignCondition(ctx);
  }
  return undefined;
}

function contractSearchCondition(q: string | null | undefined): SQL | undefined {
  if (!q) {
    return undefined;
  }
  const pattern = likePattern(q);
  const number = parseDocumentNumberSearch(q);
  return or(
    sql`${contracts.title} ilike ${pattern}`,
    sql`${clients.name} ilike ${pattern}`,
    number === null
      ? undefined
      : number.year === null
        ? eq(contracts.numberSeq, number.seq)
        : and(eq(contracts.numberYear, number.year), eq(contracts.numberSeq, number.seq)),
  );
}

export async function listHubContracts(
  ctx: RequestContext,
  options: { filter?: ContractHubFilter; q?: string | null; page?: unknown } = {},
): Promise<HubPage<ContractHubRow>> {
  assertCan(ctx, contractPolicy, 'viewAny');
  const db = getDb();
  const scope = contractScope(ctx);
  const where = and(
    scope,
    contractFilterCondition(ctx, options.filter ?? { kind: 'all' }),
    contractSearchCondition(options.q),
  );
  const countOf = (condition: SQL | undefined) =>
    db
      .select({ total: count() })
      .from(contracts)
      .innerJoin(clients, eq(clients.id, contracts.clientId))
      .where(condition);
  const [{ total } = { total: 0 }] = await countOf(where);
  const [{ total: unfilteredTotal } = { total: 0 }] = await countOf(scope);
  const totalPages = totalPagesFor(total, HUB_PAGE_SIZE);
  const page = clampPage(options.page, totalPages);
  const rows = await db
    .select({
      contract: contracts,
      clientName: clients.name,
      mineToSign: sql<boolean>`${mineToSignCondition(ctx)}`,
    })
    .from(contracts)
    .innerJoin(clients, eq(clients.id, contracts.clientId))
    .where(where)
    .orderBy(desc(contracts.updatedAt), desc(contracts.id))
    .limit(HUB_PAGE_SIZE)
    .offset((page - 1) * HUB_PAGE_SIZE);
  return {
    rows: rows.map((row) => ({
      ulid: row.contract.ulid,
      numberLabel: contractNumberLabel(row.contract.numberYear, row.contract.numberSeq),
      title: row.contract.title,
      status: row.contract.status,
      clientName: row.clientName,
      signedAt: row.contract.signedAt,
      mineToSign: row.mineToSign === true,
    })),
    page,
    totalPages,
    total,
    unfilteredTotal,
  };
}

/** Os quatro atalhos do hub, com contagem (no alcance de quem vê). */
export async function commercialHubCounts(ctx: RequestContext): Promise<HubCounts> {
  const access = commercialHubAccess(ctx);
  const db = getDb();
  const quoteCount = async (condition: SQL | undefined) => {
    const [{ total } = { total: 0 }] = await quotesFrom(db).count(and(quoteScope(ctx), condition));
    return total;
  };
  const awaitingAcceptance = await quoteCount(eq(quotes.status, QuoteStatus.Sent));
  const expiringSoon = await quoteCount(quoteFilterCondition({ kind: 'expiring-soon' }));
  let awaitingSignatures = 0;
  let mineToSign = 0;
  if (access.contracts) {
    const contractCount = async (condition: SQL) => {
      const [{ total } = { total: 0 }] = await db
        .select({ total: count() })
        .from(contracts)
        .innerJoin(clients, eq(clients.id, contracts.clientId))
        .where(and(contractScope(ctx), condition));
      return total;
    };
    awaitingSignatures = await contractCount(
      eq(contracts.status, ContractStatus.AwaitingSignatures),
    );
    mineToSign = await contractCount(mineToSignCondition(ctx));
  }
  return { awaitingAcceptance, expiringSoon, awaitingSignatures, mineToSign };
}
