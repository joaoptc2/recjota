import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import {
  commercialLeadPolicy,
  commercialSettingsPolicy,
  serviceCatalogItemPolicy,
} from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import {
  memoizePerRequest,
  memoizePerRequestByQuery,
  type PageQuery,
} from '@/server/lib/request-memo';
import { assertCanOpenAgencyArea } from '@/server/modules/shell/navigation';
import { type CommercialTab, parseCommercialTab } from '@/shared/commercial-view';
import {
  CATALOG_FILTER_OPTIONS,
  CONTRACT_FILTER_OPTIONS,
  type HubFilterOption,
  hubStatusValue,
  LEAD_FILTER_OPTIONS,
  parseCatalogFilter,
  parseContractFilter,
  parseHubSearch,
  parseLeadFilter,
  parseQuoteFilter,
  QUOTE_FILTER_OPTIONS,
} from '@/shared/rules/commercial/hub';
import { defaultLicenseTerms, type LicenseTerms } from '@/shared/rules/commercial/license';
import {
  type CatalogItemForm,
  type CatalogListResult,
  catalogItemForm,
  listCatalog,
} from './queries/catalog';
import {
  allowedHubTab,
  type CommercialHubAccess,
  type ContractHubRow,
  commercialHubAccess,
  commercialHubCounts,
  type HubCounts,
  type HubPage,
  listHubContracts,
  listHubQuotes,
  type QuoteHubRow,
} from './queries/hub';
import {
  type LeadDetail,
  type LeadListResult,
  leadDetail,
  listLeads,
  newLeadForm,
  type PersonOption,
} from './queries/leads';
import { type CommercialSettingsView, commercialSettingsView } from './queries/settings';

/**
 * Leituras das páginas do Comercial no painel (ESPEC-FASES-2-4, G.6; passo C10a): juntam as
 * consultas de `queries/*` com a área do menu (`assertCanOpenAgencyArea(ctx, 'commercial')`) e o
 * que a tela precisa saber (aba, filtro, busca). Uma leitura por requisição (`memoizePerRequest*`:
 * o `generateMetadata` e a página dividem a mesma promessa). A autorização fina é a das consultas
 * (policy); aqui só a área.
 */

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// ---------------------------------------------------------------------------
// Hub `/painel/comercial?aba=&status=&q=&pagina=`

export type CommercialHubData =
  | { tab: 'orcamentos'; list: HubPage<QuoteHubRow> }
  | { tab: 'contratos'; list: HubPage<ContractHubRow> }
  | { tab: 'contatos'; list: LeadListResult }
  | { tab: 'catalogo'; list: CatalogListResult };

export interface CommercialHubPage {
  tab: CommercialTab;
  access: CommercialHubAccess;
  /** Valor do filtro de situação na URL (`''` = o padrão da aba). */
  status: string;
  q: string | null;
  counts: HubCounts;
  filterOptions: readonly HubFilterOption[];
  data: CommercialHubData;
}

const FILTER_OPTIONS: Readonly<Record<CommercialTab, readonly HubFilterOption[]>> = Object.freeze({
  orcamentos: QUOTE_FILTER_OPTIONS,
  contratos: CONTRACT_FILTER_OPTIONS,
  contatos: LEAD_FILTER_OPTIONS,
  catalogo: CATALOG_FILTER_OPTIONS,
});

async function getCommercialHubPage(
  ctx: RequestContext,
  query: PageQuery,
): Promise<CommercialHubPage> {
  assertCanOpenAgencyArea(ctx, 'commercial');
  const access = commercialHubAccess(ctx);
  const tab = allowedHubTab(access, parseCommercialTab(first(query.aba)));
  const status = hubStatusValue(tab, first(query.status));
  const q = parseHubSearch(first(query.q));
  const page = first(query.pagina);
  const counts = await commercialHubCounts(ctx);
  let data: CommercialHubData;
  switch (tab) {
    case 'contratos':
      data = {
        tab,
        list: await listHubContracts(ctx, { filter: parseContractFilter(status), q, page }),
      };
      break;
    case 'contatos':
      data = { tab, list: await listLeads(ctx, { filter: parseLeadFilter(status), q, page }) };
      break;
    case 'catalogo':
      data = { tab, list: await listCatalog(ctx, { filter: parseCatalogFilter(status), q, page }) };
      break;
    default:
      data = {
        tab: 'orcamentos',
        list: await listHubQuotes(ctx, { filter: parseQuoteFilter(status), q, page }),
      };
  }
  return { tab, access, status, q, counts, filterOptions: FILTER_OPTIONS[tab], data };
}

export const loadCommercialHubPage = memoizePerRequestByQuery(getCommercialHubPage);

// ---------------------------------------------------------------------------
// Catálogo

export interface NewCatalogItemPage {
  licenseDefaults: LicenseTerms;
}

export async function loadNewCatalogItemPage(ctx: RequestContext): Promise<NewCatalogItemPage> {
  assertCanOpenAgencyArea(ctx, 'commercial');
  assertCan(ctx, serviceCatalogItemPolicy, 'create');
  return { licenseDefaults: defaultLicenseTerms() };
}

export const loadCatalogItemPage = memoizePerRequest(
  async (ctx: RequestContext, ulid: string): Promise<CatalogItemForm> => {
    assertCanOpenAgencyArea(ctx, 'commercial');
    return catalogItemForm(ctx, ulid);
  },
);

// ---------------------------------------------------------------------------
// Contatos

export interface NewLeadPage {
  ownerCandidates: PersonOption[];
  /** O responsável sugerido: quem cadastra. */
  ownerUserUlid: string;
}

export async function loadNewLeadPage(ctx: RequestContext): Promise<NewLeadPage> {
  assertCanOpenAgencyArea(ctx, 'commercial');
  assertCan(ctx, commercialLeadPolicy, 'create');
  const { ownerCandidates } = await newLeadForm(ctx);
  return { ownerCandidates, ownerUserUlid: ctx.user?.ulid ?? '' };
}

export const loadLeadPage = memoizePerRequest(
  async (ctx: RequestContext, ulid: string): Promise<LeadDetail> => {
    assertCanOpenAgencyArea(ctx, 'commercial');
    return leadDetail(ctx, ulid);
  },
);

// ---------------------------------------------------------------------------
// Configurações → Comercial

export async function loadCommercialSettingsPage(
  ctx: RequestContext,
): Promise<CommercialSettingsView> {
  assertCanOpenAgencyArea(ctx, 'commercial');
  return commercialSettingsView(ctx);
}

/** O card "Comercial" de Configurações: só para quem lê as configurações comerciais. */
export function canSeeCommercialSettings(ctx: RequestContext): boolean {
  return can(ctx, commercialSettingsPolicy, 'view', undefined);
}
