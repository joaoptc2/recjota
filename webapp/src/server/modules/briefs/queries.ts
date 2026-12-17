import 'server-only';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { RequestContext } from '@/server/authz/context';
import { briefPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { briefs, clients, users } from '@/server/db/schema';
import { memoizePerRequestByQuery } from '@/server/lib/request-memo';
import {
  type ClientOption,
  displayTimezone,
  findClientByUlid,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { BriefStatus } from '@/shared/enums';
import { BRIEF_ROUTES, type BriefListItem, type PlanningOption } from '@/shared/planning-view';
import {
  AGENCY_BRIEF_STATUSES,
  BRIEF_FILTER_LABELS,
  BRIEF_FILTER_STATUSES,
  BRIEF_FILTERS,
  BRIEF_STATUS_CLASSES,
  type BriefFilter,
  parseBriefFilter,
} from '@/shared/rules/briefs';
import { formatDateTimeIn } from '@/shared/rules/datetime';

/**
 * Lista de briefings do painel (tela do webapp, POSTS-117): `briefs.view`
 * (BriefPolicy `viewAny`, POSTS-156) e o seletor de cliente com "Todos os
 * clientes". Toda consulta passa pelo `tenantScope`, sem clientes arquivados
 * nem briefings excluídos; o "Rascunho" (do cliente no portal) não aparece.
 * Ordem: enviado mais recente primeiro, id como desempate.
 */

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export interface BriefsPage {
  client: { ulid: string; name: string } | null;
  clientOptions: ClientOption[];
  seesEveryClient: boolean;
  filter: BriefFilter;
  filters: Array<{ value: BriefFilter; label: string; href: string; current: boolean }>;
  briefs: BriefListItem[];
  /** Situações que a agência escolhe (Enviado, Em produção, Atendido, Arquivado). */
  statusOptions: PlanningOption[];
  createHref: string | null;
  clientSelectorKeep: Record<string, string>;
}

const submitter = alias(users, 'submitter');

export async function getBriefsPage(
  ctx: RequestContext,
  params: Readonly<Record<string, string | string[] | undefined>>,
): Promise<BriefsPage> {
  assertCan(ctx, briefPolicy, 'viewAny');
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
  const filter = parseBriefFilter(params.situacao);
  const db = getDb();
  const chosen =
    selection.selected ?? (selection.options.length === 1 ? (selection.options[0] ?? null) : null);
  const client = chosen === null ? null : await findClientByUlid(chosen.ulid, db);
  const hasClients = selection.options.length > 0;

  const rows = hasClients
    ? await db
        .select({
          brief: briefs,
          clientName: clients.name,
          clientTimezone: clients.timezone,
          submitterName: submitter.name,
        })
        .from(briefs)
        .innerJoin(clients, eq(clients.id, briefs.clientId))
        .leftJoin(submitter, and(eq(submitter.id, briefs.submittedBy), isNull(submitter.deletedAt)))
        .where(
          and(
            tenantScope(ctx, briefs.clientId),
            isNull(briefs.deletedAt),
            isNull(clients.deletedAt),
            inArray(briefs.status, [...BRIEF_FILTER_STATUSES[filter]]),
            client === null ? undefined : eq(briefs.clientId, client.id),
          ),
        )
        .orderBy(sql`${briefs.submittedAt} desc nulls last`, desc(briefs.id))
    : [];

  const items = rows.map(({ brief, clientName, clientTimezone, submitterName }): BriefListItem => {
    const timeZone = displayTimezone(clientTimezone);
    const when = brief.submittedAt === null ? null : formatDateTimeIn(brief.submittedAt, timeZone);
    const who = submitterName ?? null;
    return {
      ulid: brief.ulid,
      title: brief.title,
      body: brief.body,
      status: brief.status,
      statusLabel: BriefStatus.label(brief.status),
      statusClasses: BRIEF_STATUS_CLASSES[brief.status],
      clientName,
      submittedLabel:
        who !== null && when !== null
          ? `Enviado por ${who} em ${when}`
          : when !== null
            ? `Enviado em ${when}`
            : 'Envio sem data registrada',
      canChangeStatus: can(ctx, briefPolicy, 'update', brief),
    };
  });

  return {
    client: client === null ? null : { ulid: client.ulid, name: client.name },
    clientOptions: selection.options,
    seesEveryClient: ctx.system === true || ctx.accessibleClientIds === 'all',
    filter,
    filters: BRIEF_FILTERS.map((value) => ({
      value,
      label: BRIEF_FILTER_LABELS[value],
      href: BRIEF_ROUTES.list({ cliente: client?.ulid ?? null, situacao: value }),
      current: value === filter,
    })),
    briefs: items,
    statusOptions: AGENCY_BRIEF_STATUSES.map((value) => ({
      value,
      label: BriefStatus.label(value),
    })),
    createHref:
      hasClients && can(ctx, briefPolicy, 'create')
        ? BRIEF_ROUTES.create(client?.ulid ?? null)
        : null,
    clientSelectorKeep: filter === 'abertos' ? {} : { situacao: filter },
  };
}

export interface NewBriefPage {
  clientOptions: ClientOption[];
  selectedUlid: string | null;
}

/** `/painel/briefings/novo`: `briefs.create`; o cliente sugerido pelo `?cliente=`. */
export async function getNewBriefPage(
  ctx: RequestContext,
  params: Readonly<Record<string, string | string[] | undefined>>,
): Promise<NewBriefPage> {
  assertCan(ctx, briefPolicy, 'create');
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
  return {
    clientOptions: selection.options,
    selectedUlid:
      selection.selected?.ulid ??
      (selection.options.length === 1 ? (selection.options[0]?.ulid ?? null) : null),
  };
}

/** Leituras das páginas de briefing uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadBriefsPage = memoizePerRequestByQuery(getBriefsPage);
export const loadNewBriefPage = memoizePerRequestByQuery(getNewBriefPage);
