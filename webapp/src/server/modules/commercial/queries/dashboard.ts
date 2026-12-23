import 'server-only';
import { and, asc, count, desc, eq, not, type SQL, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { contractPolicy, quotePolicy } from '@/server/authz/policies';
import { can, isAgency } from '@/server/authz/policy';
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
import { COMMERCIAL_ROUTES, contractNumberLabel, quoteNumberLabel } from '@/shared/commercial-view';
import { ContractStatus, QuoteStatus, SignerParty, SignerStatus } from '@/shared/enums';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import {
  COMMERCIAL_DASHBOARD_LIMIT,
  type CommercialDashboardGroupKey,
  COMMERCIAL_DASHBOARD_TEXT as TEXT,
} from '@/shared/rules/commercial/dashboard';
import { leadDisplayName } from '@/shared/rules/commercial/leads';
import { formatIn } from '@/shared/rules/datetime';
import { contractScope, mineToSignCondition, quoteFilterCondition, quoteScope } from './hub';

/**
 * Bloco "Comercial" do painel inicial (ESPEC-FASES-2-4, A.18; passo C12). Só para quem abre o
 * Comercial (`quotePolicy.viewAny`: owner, admin e gestor); os grupos de contrato só para quem vê
 * contratos. O alcance é o mesmo do hub (`quoteScope` e `contractScope`): orçamento de cliente pelo
 * `tenantScope`, orçamento de contato pela regra da policy, contrato sempre de cliente. Cada grupo
 * traz até 5 itens e a contagem; "Aguardando aceite" não repete os que vencem em 3 dias e
 * "Aguardando assinatura" não repete os que esperam a assinatura de quem está vendo. Sem nada
 * pedindo ação, devolve `null` (o bloco não aparece).
 */

export interface CommercialDashboardItem {
  ulid: string;
  href: string;
  title: string;
  /** "2026/112 · Clínica Sol". */
  meta: string;
  detail: string;
}

export interface CommercialDashboardGroup {
  key: CommercialDashboardGroupKey;
  title: string;
  total: number;
  items: CommercialDashboardItem[];
  /** O filtro do hub com a lista inteira (quando há mais que os mostrados). */
  moreHref: string | null;
}

export interface CommercialDashboardBlock {
  groups: CommercialDashboardGroup[];
  hubHref: string;
}

function quoteParty(row: {
  clientName: string | null;
  leadContactName: string | null;
  leadOrganizationName: string | null;
}): string {
  return (
    row.clientName ??
    leadDisplayName({
      contactName: row.leadContactName ?? '',
      organizationName: row.leadOrganizationName,
    })
  );
}

async function quoteGroup(
  ctx: RequestContext,
  condition: SQL | undefined,
  order: 'expires' | 'updated',
): Promise<{
  total: number;
  rows: Array<{
    ulid: string;
    title: string;
    numberYear: number | null;
    numberSeq: number | null;
    expiresAt: Date | null;
    clientId: number | null;
    party: string;
  }>;
}> {
  const db = getDb();
  const where = and(quoteScope(ctx), condition);
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(quotes)
    .leftJoin(clients, eq(clients.id, quotes.clientId))
    .leftJoin(commercialLeads, eq(commercialLeads.id, quotes.leadId))
    .where(where);
  if (total === 0) {
    return { total, rows: [] };
  }
  const rows = await db
    .select({
      ulid: quotes.ulid,
      title: quotes.title,
      numberYear: quotes.numberYear,
      numberSeq: quotes.numberSeq,
      expiresAt: quotes.expiresAt,
      clientId: quotes.clientId,
      clientName: clients.name,
      leadContactName: commercialLeads.contactName,
      leadOrganizationName: commercialLeads.organizationName,
    })
    .from(quotes)
    .leftJoin(clients, eq(clients.id, quotes.clientId))
    .leftJoin(commercialLeads, eq(commercialLeads.id, quotes.leadId))
    .where(where)
    .orderBy(
      ...(order === 'expires'
        ? [asc(quotes.expiresAt), asc(quotes.id)]
        : [desc(quotes.updatedAt), desc(quotes.id)]),
    )
    .limit(COMMERCIAL_DASHBOARD_LIMIT);
  return { total, rows: rows.map((row) => ({ ...row, party: quoteParty(row) })) };
}

/** A versão vigente do contrato tem a assinatura da RecJota pendente? */
const agencyPendingSql = sql<boolean>`exists (
  select 1 from ${contractVersions}
  join ${contractSigners} on ${contractSigners.contractVersionId} = ${contractVersions.id}
  where ${contractVersions.contractId} = ${contracts.id}
    and ${contractVersions.version} = ${contracts.currentVersion}
    and ${contractSigners.party} = ${SignerParty.Contratada}
    and ${contractSigners.status} = ${SignerStatus.Pending}
)`;

async function contractGroup(ctx: RequestContext, condition: SQL) {
  const db = getDb();
  const where = and(contractScope(ctx), condition);
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(contracts)
    .innerJoin(clients, eq(clients.id, contracts.clientId))
    .where(where);
  if (total === 0) {
    return { total, rows: [] };
  }
  const rows = await db
    .select({
      ulid: contracts.ulid,
      title: contracts.title,
      numberYear: contracts.numberYear,
      numberSeq: contracts.numberSeq,
      clientName: clients.name,
      agencyPending: agencyPendingSql,
    })
    .from(contracts)
    .innerJoin(clients, eq(clients.id, contracts.clientId))
    .where(where)
    .orderBy(desc(contracts.updatedAt), desc(contracts.id))
    .limit(COMMERCIAL_DASHBOARD_LIMIT);
  return { total, rows };
}

function group(
  key: CommercialDashboardGroupKey,
  total: number,
  items: CommercialDashboardItem[],
  listHref: string,
): CommercialDashboardGroup {
  return {
    key,
    title: TEXT.groups[key],
    total,
    items,
    moreHref: total > items.length ? listHref : null,
  };
}

export async function loadCommercialDashboardBlock(
  ctx: RequestContext,
): Promise<CommercialDashboardBlock | null> {
  if (!isAgency(ctx) || !can(ctx, quotePolicy, 'viewAny')) {
    return null;
  }
  const expiresLabel = (date: Date | null) =>
    date === null ? TEXT.sent : TEXT.expiresOn(formatIn(date, 'dd/MM', AGENCY_TIMEZONE));
  const quoteItem = (
    row: Awaited<ReturnType<typeof quoteGroup>>['rows'][number],
    detail: string,
  ): CommercialDashboardItem => ({
    ulid: row.ulid,
    href: COMMERCIAL_ROUTES.quote(row.ulid),
    title: row.title,
    meta: `${quoteNumberLabel(row.numberYear, row.numberSeq)} · ${row.party}`,
    detail,
  });

  const expiringCondition = quoteFilterCondition({ kind: 'expiring-soon' });
  const expiring = await quoteGroup(ctx, expiringCondition, 'expires');
  const awaiting = await quoteGroup(
    ctx,
    and(
      eq(quotes.status, QuoteStatus.Sent),
      // `coalesce`: sem validade gravada a condição dá NULL, e o orçamento sumiria dos dois grupos.
      expiringCondition ? sql`not coalesce(${expiringCondition}, false)` : undefined,
    ),
    'expires',
  );
  const withoutContract = await quoteGroup(
    ctx,
    and(
      eq(quotes.status, QuoteStatus.Accepted),
      sql`exists (
        select 1 from ${quoteVersions}
        where ${quoteVersions.quoteId} = ${quotes.id}
          and ${quoteVersions.version} = ${quotes.acceptedVersion}
          and ${quoteVersions.contractRequired}
      )`,
      sql`not exists (
        select 1 from ${contracts}
        where ${contracts.quoteId} = ${quotes.id} and ${contracts.status} <> ${ContractStatus.Canceled}
      )`,
    ),
    'updated',
  );

  const groups: CommercialDashboardGroup[] = [
    group(
      'awaitingAcceptance',
      awaiting.total,
      awaiting.rows.map((row) => quoteItem(row, expiresLabel(row.expiresAt))),
      COMMERCIAL_ROUTES.hub({ status: 'aguardando-aceite' }),
    ),
    group(
      'expiringSoon',
      expiring.total,
      expiring.rows.map((row) => quoteItem(row, expiresLabel(row.expiresAt))),
      COMMERCIAL_ROUTES.hub({ status: 'vencem-em-3-dias' }),
    ),
  ];

  if (can(ctx, contractPolicy, 'viewAny')) {
    const mine = mineToSignCondition(ctx);
    const awaitingSignatures = await contractGroup(
      ctx,
      and(eq(contracts.status, ContractStatus.AwaitingSignatures), not(mine)) as SQL,
    );
    const mineToSign = await contractGroup(ctx, mine);
    const contractItem = (
      row: (typeof awaitingSignatures.rows)[number],
      detail: string,
    ): CommercialDashboardItem => ({
      ulid: row.ulid,
      href: COMMERCIAL_ROUTES.contract(row.ulid),
      title: row.title,
      meta: `${contractNumberLabel(row.numberYear, row.numberSeq)} · ${row.clientName}`,
      detail,
    });
    groups.push(
      group(
        'awaitingSignatures',
        awaitingSignatures.total,
        awaitingSignatures.rows.map((row) =>
          contractItem(row, row.agencyPending ? TEXT.awaitingAgency : TEXT.awaitingClient),
        ),
        COMMERCIAL_ROUTES.hub({ aba: 'contratos', status: 'aguardando-assinatura' }),
      ),
      group(
        'mineToSign',
        mineToSign.total,
        mineToSign.rows.map((row) => contractItem(row, TEXT.mineToSign)),
        COMMERCIAL_ROUTES.hub({ aba: 'contratos', status: 'falta-a-sua-assinatura' }),
      ),
    );
  }

  groups.push(
    group(
      'acceptedWithoutContract',
      withoutContract.total,
      withoutContract.rows.map((row) =>
        quoteItem(row, row.clientId === null ? TEXT.convertFirst : TEXT.createContract),
      ),
      COMMERCIAL_ROUTES.hub({ status: 'aceito' }),
    ),
  );

  const visible = groups.filter((item) => item.total > 0);
  return visible.length === 0 ? null : { groups: visible, hubHref: COMMERCIAL_ROUTES.hub() };
}
