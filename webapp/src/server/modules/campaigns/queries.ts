import 'server-only';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { campaignPolicy, clientPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { campaigns, clients, posts } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { memoizePerRequest, memoizePerRequestByQuery } from '@/server/lib/request-memo';
import {
  type ClientOption,
  displayTimezone,
  findClientByUlid,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { calendarHref } from '@/shared/calendar-view';
import { CAMPAIGN_ROUTES, type CampaignListItem } from '@/shared/planning-view';
import { parseDayKey } from '@/shared/rules/calendar';
import {
  CAMPAIGN_DEFAULT_COLOR,
  CAMPAIGN_MESSAGES,
  CAMPAIGN_PHASE_CLASSES,
  CAMPAIGN_PHASE_LABELS,
  campaignDayInput,
  campaignPeriodLabel,
  campaignPhase,
  campaignPostsLabel,
} from '@/shared/rules/campaigns';
import { timezoneLabel } from '@/shared/rules/datetime';
import { findCampaignByUlid } from './records';

/**
 * Telas de campanhas (do webapp: no Laravel campanhas só apareciam no
 * seletor do composer e no filtro do calendário, POSTS-113). Ver campanhas é
 * `posts.view` (CampaignPolicy `viewAny`/`view`, POSTS-155); criar e editar,
 * `campaigns.manage` no cliente (owner, admin e gestor). Toda lista passa
 * pelo `tenantScope`, sem os clientes arquivados e as campanhas excluídas.
 */

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export interface CampaignsPage {
  client: { ulid: string; name: string } | null;
  clientOptions: ClientOption[];
  seesEveryClient: boolean;
  campaigns: CampaignListItem[];
  /** "Nova campanha": `campaigns.manage` e ao menos um cliente. */
  createHref: string | null;
}

/** `/painel/campanhas`: campanhas por início decrescente (sem data por último), id como desempate. */
export async function getCampaignsPage(
  ctx: RequestContext,
  params: Readonly<Record<string, string | string[] | undefined>>,
  now: Date = new Date(),
): Promise<CampaignsPage> {
  assertCan(ctx, campaignPolicy, 'viewAny');
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
  const db = getDb();
  const chosen =
    selection.selected ?? (selection.options.length === 1 ? (selection.options[0] ?? null) : null);
  const client = chosen === null ? null : await findClientByUlid(chosen.ulid, db);
  const hasClients = selection.options.length > 0;

  const rows = hasClients
    ? await db
        .select({
          campaign: campaigns,
          clientUlid: clients.ulid,
          clientName: clients.name,
          clientTimezone: clients.timezone,
        })
        .from(campaigns)
        .innerJoin(clients, eq(clients.id, campaigns.clientId))
        .where(
          and(
            tenantScope(ctx, campaigns.clientId),
            isNull(campaigns.deletedAt),
            isNull(clients.deletedAt),
            client === null ? undefined : eq(campaigns.clientId, client.id),
          ),
        )
        .orderBy(sql`${campaigns.startsAt} desc nulls last`, desc(campaigns.id))
    : [];

  const counts = new Map<number, number>();
  if (rows.length > 0) {
    const totals = await db
      .select({ campaignId: posts.campaignId, total: count() })
      .from(posts)
      .where(
        and(
          inArray(
            posts.campaignId,
            rows.map((row) => row.campaign.id),
          ),
          isNull(posts.deletedAt),
        ),
      )
      .groupBy(posts.campaignId);
    for (const row of totals) {
      if (row.campaignId !== null) {
        counts.set(row.campaignId, row.total);
      }
    }
  }

  const items = rows.map(
    ({ campaign, clientUlid, clientName, clientTimezone }): CampaignListItem => {
      const timeZone = displayTimezone(clientTimezone);
      const phase = campaignPhase(campaign.startsAt, campaign.endsAt, now);
      const anchor = parseDayKey(campaignDayInput(campaign.startsAt, timeZone));
      return {
        ulid: campaign.ulid,
        name: campaign.name,
        objective: campaign.objective,
        color: campaign.color,
        clientName,
        periodLabel: campaignPeriodLabel(campaign.startsAt, campaign.endsAt, timeZone),
        phaseLabel: CAMPAIGN_PHASE_LABELS[phase],
        phaseClasses: CAMPAIGN_PHASE_CLASSES[phase],
        postsLabel: campaignPostsLabel(counts.get(campaign.id) ?? 0),
        calendarHref: calendarHref({
          cliente: clientUlid,
          view: 'lista',
          anchor,
          campaignId: campaign.ulid,
        }),
        editHref: can(ctx, campaignPolicy, 'update', campaign)
          ? CAMPAIGN_ROUTES.edit(campaign.ulid)
          : null,
      };
    },
  );

  return {
    client: client === null ? null : { ulid: client.ulid, name: client.name },
    clientOptions: selection.options,
    seesEveryClient: ctx.system === true || ctx.accessibleClientIds === 'all',
    campaigns: items,
    createHref:
      hasClients && can(ctx, campaignPolicy, 'create')
        ? CAMPAIGN_ROUTES.create(client?.ulid ?? null)
        : null,
  };
}

export interface CampaignFormValues {
  name: string;
  objective: string;
  startsOn: string;
  endsOn: string;
  color: string;
}

export interface NewCampaignPage {
  /** Clientes em que a pessoa pode criar campanha (todos os que alcança, com `campaigns.manage`). */
  clientOptions: ClientOption[];
  selectedUlid: string | null;
  form: CampaignFormValues;
}

/** `/painel/campanhas/nova`: `campaigns.manage`; o cliente sugerido pelo `?cliente=`. */
export async function getNewCampaignPage(
  ctx: RequestContext,
  params: Readonly<Record<string, string | string[] | undefined>>,
): Promise<NewCampaignPage> {
  assertCan(ctx, campaignPolicy, 'create');
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
  const selectedUlid =
    selection.selected?.ulid ??
    (selection.options.length === 1 ? (selection.options[0]?.ulid ?? null) : null);
  return {
    clientOptions: selection.options,
    selectedUlid,
    form: { name: '', objective: '', startsOn: '', endsOn: '', color: CAMPAIGN_DEFAULT_COLOR },
  };
}

export interface EditCampaignPage {
  ulid: string;
  client: { ulid: string; name: string };
  timeZoneLabel: string;
  form: CampaignFormValues;
}

/**
 * `/painel/campanhas/<ulid>/editar`: campanha por ULID sem escopo; cliente
 * alheio ou papel sem `campaigns.manage` → 403; inexistente, excluída ou de
 * cliente arquivado → 404.
 */
export async function getEditCampaignPage(
  ctx: RequestContext,
  ulid: string,
): Promise<EditCampaignPage> {
  const { campaign, client } = await findCampaignByUlid(ulid);
  assertCan(ctx, campaignPolicy, 'update', campaign);
  if (client === null) {
    throw new NotFoundError(CAMPAIGN_MESSAGES.clientArchived);
  }
  assertCan(ctx, clientPolicy, 'view', client);
  const timeZone = displayTimezone(client.timezone);
  return {
    ulid: campaign.ulid,
    client: { ulid: client.ulid, name: client.name },
    timeZoneLabel: timezoneLabel(timeZone),
    form: {
      name: campaign.name,
      objective: campaign.objective ?? '',
      startsOn: campaignDayInput(campaign.startsAt, timeZone),
      endsOn: campaignDayInput(campaign.endsAt, timeZone),
      color: campaign.color,
    },
  };
}

/** Leituras das páginas de campanha uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadCampaignsPage = memoizePerRequestByQuery((ctx, query) =>
  getCampaignsPage(ctx, query),
);
export const loadNewCampaignPage = memoizePerRequestByQuery(getNewCampaignPage);
export const loadEditCampaignPage = memoizePerRequest(getEditCampaignPage);
