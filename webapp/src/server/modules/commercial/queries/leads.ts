import 'server-only';
import { and, asc, count, desc, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import { clampPage, totalPagesFor } from '@/components/ui/pagination-logic';
import type { RequestContext } from '@/server/authz/context';
import { WebappPermission } from '@/server/authz/permissions';
import { clientPolicy, commercialLeadPolicy } from '@/server/authz/policies';
import { assertCan, can, seesEveryClient } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { clients, commercialLeads, quotes, quoteVersions, users } from '@/server/db/schema';
import { listClientOptions } from '@/server/modules/clients/queries';
import { quoteNumberLabel } from '@/shared/commercial-view';
import { AppModule, LeadStatus, QuoteStatus } from '@/shared/enums';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import { formatBrDocument } from '@/shared/rules/br-document';
import { HUB_PAGE_SIZE, type LeadHubFilter, likePattern } from '@/shared/rules/commercial/hub';
import {
  type LeadConversionDefaults,
  leadConversionDefaults,
  leadDisplayName,
  leadLabel,
} from '@/shared/rules/commercial/leads';
import { effectiveModules } from '@/shared/rules/modules';
import { findLeadByUlid, leadRecord } from '../lead-records';

/**
 * Contatos em negociação (ESPEC-FASES-2-4, G.2.2, item 1; G.2.3; G.6): a aba "Contatos" do hub e a
 * página do contato (dados, orçamentos, conversão em cliente e exclusão). O contato não é dado de
 * cliente (não tem `client_id`): o alcance é o da policy, que a lista repete em SQL — quem vê
 * todos os clientes (owner e admin) vê todos; o gestor vê os de que é responsável ou que cadastrou.
 */

export interface LeadListRow {
  ulid: string;
  label: string;
  displayName: string;
  status: LeadStatus;
  email: string | null;
  phone: string | null;
  ownerName: string | null;
  convertedClientName: string | null;
  quotesCount: number;
}

export interface LeadListResult {
  rows: LeadListRow[];
  page: number;
  totalPages: number;
  total: number;
  /** Quantos contatos em negociação a pessoa alcança (o vazio da aba sem filtro). */
  openTotal: number;
  canCreate: boolean;
}

export interface PersonOption {
  ulid: string;
  name: string;
}

export interface LeadQuoteRow {
  ulid: string;
  numberLabel: string;
  title: string;
  status: QuoteStatus;
}

export interface LeadDetail {
  ulid: string;
  lockVersion: number;
  status: LeadStatus;
  displayName: string;
  label: string;
  lostReason: string | null;
  convertedClient: { ulid: string; name: string } | null;
  fields: {
    contactName: string;
    organizationName: string;
    document: string;
    email: string;
    phone: string;
    city: string;
    source: string;
    notes: string;
    ownerUserUlid: string;
  };
  ownerName: string | null;
  /** O responsável é gestor ou criador (owner e admin já veem todos os clientes). */
  ownerNeedsAccess: boolean;
  quotes: LeadQuoteRow[];
  can: {
    update: boolean;
    markLost: boolean;
    reopen: boolean;
    convert: boolean;
    /** Gestor: não cadastra cliente, pede a quem cadastra. */
    requestConversion: boolean;
    erase: boolean;
  };
  conversion: LeadConversionDefaults;
  linkableClients: PersonOption[];
  ownerCandidates: PersonOption[];
}

/** Condição SQL do alcance da policy (`commercialLeadPolicy.view`). */
function leadScope(ctx: RequestContext): SQL | undefined {
  if (seesEveryClient(ctx)) {
    return undefined;
  }
  const userId = ctx.user?.id;
  if (userId === undefined) {
    return sql`false`;
  }
  return or(eq(commercialLeads.ownerUserId, userId), eq(commercialLeads.createdBy, userId));
}

function filterCondition(filter: LeadHubFilter): SQL | undefined {
  return filter.kind === 'status' ? eq(commercialLeads.status, filter.status) : undefined;
}

function searchCondition(q: string | null | undefined): SQL | undefined {
  if (!q) {
    return undefined;
  }
  const pattern = likePattern(q);
  const digits = q.replace(/\D+/g, '');
  return or(
    sql`${commercialLeads.contactName} ilike ${pattern}`,
    sql`${commercialLeads.organizationName} ilike ${pattern}`,
    sql`${commercialLeads.email} ilike ${pattern}`,
    digits.length >= 4 ? sql`${commercialLeads.phone} like ${`%${digits}%`}` : undefined,
    digits.length >= 4 ? sql`${commercialLeads.document} like ${`%${digits}%`}` : undefined,
  );
}

export async function listLeads(
  ctx: RequestContext,
  options: { filter?: LeadHubFilter; q?: string | null; page?: unknown } = {},
): Promise<LeadListResult> {
  assertCan(ctx, commercialLeadPolicy, 'viewAny');
  const db = getDb();
  const filter = options.filter ?? { kind: 'status', status: LeadStatus.Open };
  const scope = leadScope(ctx);
  const where = and(scope, filterCondition(filter), searchCondition(options.q));
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(commercialLeads)
    .where(where);
  const [{ open } = { open: 0 }] = await db
    .select({ open: count() })
    .from(commercialLeads)
    .where(and(scope, eq(commercialLeads.status, LeadStatus.Open)));
  const totalPages = totalPagesFor(total, HUB_PAGE_SIZE);
  const page = clampPage(options.page, totalPages);
  const rows = await db
    .select({
      lead: commercialLeads,
      ownerName: users.name,
      convertedClientName: clients.name,
    })
    .from(commercialLeads)
    .leftJoin(users, eq(users.id, commercialLeads.ownerUserId))
    .leftJoin(clients, eq(clients.id, commercialLeads.convertedClientId))
    .where(where)
    .orderBy(desc(commercialLeads.updatedAt), desc(commercialLeads.id))
    .limit(HUB_PAGE_SIZE)
    .offset((page - 1) * HUB_PAGE_SIZE);
  const ids = rows.map((row) => row.lead.id);
  const counts = new Map<number, number>();
  if (ids.length > 0) {
    const grouped = await db
      .select({ leadId: quotes.leadId, total: count() })
      .from(quotes)
      .where(inArray(quotes.leadId, ids))
      .groupBy(quotes.leadId);
    for (const row of grouped) {
      if (row.leadId !== null) {
        counts.set(row.leadId, row.total);
      }
    }
  }
  return {
    rows: rows.map(({ lead, ownerName, convertedClientName }) => ({
      ulid: lead.ulid,
      label: leadLabel(lead),
      displayName: leadDisplayName(lead),
      status: lead.status,
      email: lead.email,
      phone: lead.phone,
      ownerName: ownerName ?? null,
      convertedClientName: convertedClientName ?? null,
      quotesCount: counts.get(lead.id) ?? 0,
    })),
    page,
    totalPages,
    total,
    openTotal: open,
    canCreate: can(ctx, commercialLeadPolicy, 'create'),
  };
}

/**
 * Pessoas da agência que podem ser responsáveis por contato (quem faz orçamentos), ativas e com o
 * módulo Comercial (ESPEC-FASE-5, P-D14).
 */
export async function leadOwnerCandidates(): Promise<PersonOption[]> {
  const rows = await getDb()
    .select({
      ulid: users.ulid,
      name: users.name,
      type: users.type,
      role: users.role,
      modules: users.modules,
    })
    .from(users)
    .where(and(eq(users.type, 'agency'), eq(users.isActive, true), isNull(users.deletedAt)))
    .orderBy(asc(users.name), asc(users.id));
  return rows
    .filter(
      (row) =>
        row.role !== null &&
        WebappPermission.roleHas(row.role, WebappPermission.CommercialManage) &&
        effectiveModules(row).includes(AppModule.Comercial),
    )
    .map((row) => ({ ulid: row.ulid, name: row.name }));
}

/** Contratante da versão aceita (ou da versão viva mais recente) dos orçamentos do contato. */
async function contratanteOfLead(leadId: number) {
  const [accepted] = await getDb()
    .select({ contratante: quoteVersions.contratante })
    .from(quotes)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.quoteId, quotes.id),
        sql`${quoteVersions.version} = coalesce(${quotes.acceptedVersion}, ${quotes.currentVersion})`,
      ),
    )
    .where(eq(quotes.leadId, leadId))
    .orderBy(
      sql`case when ${quotes.status} = ${QuoteStatus.Accepted} then 0 else 1 end`,
      desc(quotes.updatedAt),
      desc(quotes.id),
    )
    .limit(1);
  return accepted?.contratante ?? null;
}

export async function leadDetail(ctx: RequestContext, leadUlid: string): Promise<LeadDetail> {
  const db = getDb();
  const lead = await findLeadByUlid(leadUlid, db);
  const record = leadRecord(lead);
  assertCan(ctx, commercialLeadPolicy, 'view', record);
  const [owner] =
    lead.ownerUserId === null
      ? []
      : await db
          .select({ ulid: users.ulid, name: users.name, role: users.role })
          .from(users)
          .where(eq(users.id, lead.ownerUserId))
          .limit(1);
  const [converted] =
    lead.convertedClientId === null
      ? []
      : await db
          .select({ ulid: clients.ulid, name: clients.name })
          .from(clients)
          .where(eq(clients.id, lead.convertedClientId))
          .limit(1);
  const leadQuotes = await db
    .select({
      ulid: quotes.ulid,
      numberYear: quotes.numberYear,
      numberSeq: quotes.numberSeq,
      title: quotes.title,
      status: quotes.status,
    })
    .from(quotes)
    .where(eq(quotes.leadId, lead.id))
    .orderBy(desc(quotes.updatedAt), desc(quotes.id))
    .limit(50);
  const update = can(ctx, commercialLeadPolicy, 'update', record);
  const convert = can(ctx, commercialLeadPolicy, 'convert', record);
  const open = lead.status === LeadStatus.Open;
  const contratante = open ? await contratanteOfLead(lead.id) : null;
  const canCreateClient = convert && can(ctx, clientPolicy, 'create');
  return {
    ulid: lead.ulid,
    lockVersion: lead.lockVersion,
    status: lead.status,
    displayName: leadDisplayName(lead),
    label: leadLabel(lead),
    lostReason: lead.lostReason,
    convertedClient: converted ?? null,
    fields: {
      contactName: lead.contactName,
      organizationName: lead.organizationName ?? '',
      document: lead.document === null ? '' : formatBrDocument(lead.document),
      email: lead.email ?? '',
      phone: lead.phone ?? '',
      city: lead.city ?? '',
      source: lead.source ?? '',
      notes: lead.notes ?? '',
      ownerUserUlid: owner?.ulid ?? '',
    },
    ownerName: owner?.name ?? null,
    ownerNeedsAccess:
      owner !== undefined &&
      owner.role !== 'owner' &&
      owner.role !== 'admin' &&
      owner.role !== null,
    quotes: leadQuotes.map((quote) => ({
      ulid: quote.ulid,
      numberLabel: quoteNumberLabel(quote.numberYear, quote.numberSeq),
      title: quote.title,
      status: quote.status,
    })),
    can: {
      update,
      markLost: update && open,
      reopen: update && lead.status === LeadStatus.Lost,
      convert: canCreateClient,
      requestConversion: open && !canCreateClient && can(ctx, commercialLeadPolicy, 'view', record),
      erase: can(ctx, commercialLeadPolicy, 'delete', record),
    },
    conversion: leadConversionDefaults({
      lead,
      contratante,
      defaultTimezone: AGENCY_TIMEZONE,
    }),
    linkableClients: canCreateClient ? await listClientOptions(ctx) : [],
    ownerCandidates: update ? await leadOwnerCandidates() : [],
  };
}

/** Título da aba do contato, para `generateMetadata`. */
export async function leadTitle(ctx: RequestContext, leadUlid: string): Promise<string> {
  const lead = await findLeadByUlid(leadUlid);
  assertCan(ctx, commercialLeadPolicy, 'view', leadRecord(lead));
  return leadDisplayName(lead);
}

/** Opções do formulário "Novo contato": quem pode ser responsável. */
export async function newLeadForm(
  ctx: RequestContext,
): Promise<{ ownerCandidates: PersonOption[] }> {
  assertCan(ctx, commercialLeadPolicy, 'create');
  return { ownerCandidates: await leadOwnerCandidates() };
}
