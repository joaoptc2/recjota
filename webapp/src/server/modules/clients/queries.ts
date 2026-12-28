import 'server-only';
import { and, asc, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { RequestContext } from '@/server/authz/context';
import { hasFullCeiling } from '@/server/authz/modules';
import { clientPolicy, clientSettingPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clientSettings, clients, posts, socialAccounts } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { NotFoundError, ValidationError } from '@/server/lib/errors';
import { memoizeOncePerRequest, memoizePerRequest } from '@/server/lib/request-memo';
import { isUlid } from '@/server/lib/ulid';
import type { ClientStatus } from '@/shared/enums';
import { readLogoFile } from './logo-storage';
import {
  type ApprovalSettingsView,
  approvalSettingsFormDefaults,
  approvalSettingsView,
  CLIENT_MESSAGES,
  clientDocumentFormValue,
  clientDocumentView,
  clientLogoUrl,
  storedPrimaryColor,
} from './rules';

/**
 * Leituras do módulo de clientes para as telas. Lista sempre pelo escopo de
 * tenant; detalhe e edição carregam por ULID **sem** escopo (respeitando o
 * soft delete) e a policy responde 403 para cliente alheio (CLIENTES-009).
 */

export type ClientRow = typeof clients.$inferSelect;

/** Ordem por nome sem diferenciar maiúsculas nem acentos (collation do MySQL, CLIENTES-189). */
export function byName(column: AnyPgColumn): SQL {
  return sql`${column} collate "und-x-icu"`;
}

/** Fuso de exibição do cliente: o dele ou, vazio, o padrão da agência (CLIENTES-005). */
export function displayTimezone(timezone: string | null | undefined): string {
  return timezone && timezone.trim() !== '' ? timezone : getEnv().AGENCY_DEFAULT_TIMEZONE;
}

/**
 * Cliente por ULID, sem escopo de tenant e sem os excluídos (soft delete).
 * ULID malformado, inexistente ou excluído → 404.
 */
export async function findClientByUlid(ulid: string, db: DbOrTx = getDb()): Promise<ClientRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
  }
  const [client] = await db
    .select()
    .from(clients)
    .where(and(eq(clients.ulid, ulid), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
  }
  return client;
}

/**
 * Cliente por ULID, sem escopo de tenant e **também o arquivado** (soft delete): só para a
 * exclusão definitiva (LGPD, ARQUITETURA §30), que apaga de vez o cliente arquivado no meio do
 * caminho em vez de dizer que ele "já tinha sido excluído". ULID malformado ou inexistente → 404.
 */
export async function findClientByUlidWithArchived(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<ClientRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
  }
  const [client] = await db.select().from(clients).where(eq(clients.ulid, ulid)).limit(1);
  if (client === undefined) {
    throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
  }
  return client;
}

/**
 * Cliente escolhido num formulário (tarefa, campanha, briefing, evento), por
 * ULID e sem escopo: malformado (até com NUL), inexistente ou arquivado vira
 * erro **no campo** (`field`), não página de 404; o cliente que existe e a
 * pessoa não alcança continua sendo 403, pela policy de quem chama.
 */
export async function findClientForForm(
  ulid: string,
  field: string,
  message: string,
  db: DbOrTx = getDb(),
): Promise<ClientRow> {
  try {
    return await findClientByUlid(ulid, db);
  } catch (error) {
    if (error instanceof NotFoundError) {
      throw ValidationError.field(field, message);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Lista

export interface ClientListItem {
  ulid: string;
  name: string;
  status: ClientStatus;
  timezone: string;
  approvalRequired: boolean;
  accountsCount: number;
  postsCount: number;
}

export interface ClientListPage {
  items: ClientListItem[];
  canCreate: boolean;
  /** Owner/admin: o estado vazio convida a cadastrar, não a pedir vínculo (CLIENTES-281). */
  seesEveryClient: boolean;
}

/**
 * `/painel/clientes` (CLIENTES-021, CLIENTES-307): os clientes do contexto,
 * por nome, de qualquer situação (pausados e encerrados aparecem), sem os
 * excluídos; contas sociais e posts de qualquer status, sem os excluídos.
 * Sem paginação nem busca, como no Laravel (CLIENTES-282).
 */
export async function listClients(ctx: RequestContext): Promise<ClientListPage> {
  assertCan(ctx, clientPolicy, 'viewAny');
  const rows = await getDb()
    .select({
      ulid: clients.ulid,
      name: clients.name,
      status: clients.status,
      timezone: clients.timezone,
      approvalRequired: clientSettings.approvalRequired,
      accountsCount: sql<number>`(select count(*)::int from ${socialAccounts} where ${socialAccounts.clientId} = ${clients.id} and ${socialAccounts.deletedAt} is null)`,
      postsCount: sql<number>`(select count(*)::int from ${posts} where ${posts.clientId} = ${clients.id} and ${posts.deletedAt} is null)`,
    })
    .from(clients)
    .leftJoin(clientSettings, eq(clientSettings.clientId, clients.id))
    .where(and(tenantScope(ctx, clients.id), isNull(clients.deletedAt)))
    .orderBy(byName(clients.name), asc(clients.id));
  return {
    items: rows.map((row) => ({
      ...row,
      timezone: displayTimezone(row.timezone),
      approvalRequired: row.approvalRequired === true,
    })),
    canCreate: can(ctx, clientPolicy, 'create'),
    seesEveryClient: ctx.accessibleClientIds === 'all',
  };
}

// ---------------------------------------------------------------------------
// Detalhe

export interface ClientDetail {
  ulid: string;
  name: string;
  legalName: string | null;
  /**
   * Para mostrar: formatado quando válido ("12.345.678/0001-95"; gravado normalizado desde a
   * ESPEC-FASE-5, D-D3); o valor antigo que não fecha, como está gravado.
   */
  document: string | null;
  /**
   * ESPEC-FASE-5, D-D12 (a linha na página é da X2): "Pessoa jurídica · CNPJ 12.345.678/0001-95";
   * sem documento, "—"; valor antigo que não fecha, cru.
   */
  documentLine: string;
  documentMissing: boolean;
  /** O que fazer sem documento ou com o antigo que não fecha; `null` com documento válido. */
  documentWarning: string | null;
  status: ClientStatus;
  timezone: string;
  contractStart: string | null;
  notes: string | null;
  primaryColor: string | null;
  logoUrl: string | null;
  approval: ApprovalSettingsView;
  permissions: {
    update: boolean;
    /** Exclusão definitiva (LGPD, §30): só o proprietário (`delete` na ClientPolicy). */
    delete: boolean;
    /**
     * Exportação LGPD (ESPEC-FASE-5, A.4 e X1): `update` **e** todos os módulos do papel
     * (`hasFullCeiling`). Com `update` sem o teto inteiro, o botão aparece desabilitado com o motivo.
     */
    export: boolean;
    editSettings: boolean;
    manageTeam: boolean;
  };
}

/**
 * `/painel/clientes/<ulid>` (CLIENTES-022, CLIENTES-125): `open` no cliente — `view` (gestor/criador
 * sem vínculo → 403; owner/admin abrem qualquer um) **e** o módulo Clientes (ESPEC-FASE-5, P-D6:
 * quem tem Galerias sem Clientes escolhe o cliente pelo nome e recebe 403 aqui).
 */
export async function getClientDetail(ctx: RequestContext, ulid: string): Promise<ClientDetail> {
  const db = getDb();
  const client = await findClientByUlid(ulid, db);
  assertCan(ctx, clientPolicy, 'open', client);
  const [settingsRow] = await db
    .select()
    .from(clientSettings)
    .where(eq(clientSettings.clientId, client.id))
    .limit(1);
  const canUpdate = can(ctx, clientPolicy, 'update', client);
  const documentView = clientDocumentView(client.document, canUpdate);
  return {
    ulid: client.ulid,
    name: client.name,
    legalName: client.legalName,
    document: client.document === null ? null : clientDocumentFormValue(client.document),
    documentLine: documentView.line,
    documentMissing: documentView.missing,
    documentWarning: documentView.warning,
    status: client.status,
    timezone: displayTimezone(client.timezone),
    contractStart: client.contractStart,
    notes: client.notes,
    primaryColor: storedPrimaryColor(client.brandColors),
    logoUrl: clientLogoUrl(client),
    approval: approvalSettingsView(settingsRow ?? null),
    permissions: {
      update: canUpdate,
      delete: can(ctx, clientPolicy, 'delete', client),
      export: canUpdate && hasFullCeiling(ctx),
      editSettings: canEditSettings(ctx, client.id, settingsRow !== undefined),
      manageTeam: can(ctx, clientPolicy, 'manageTeam', client),
    },
  };
}

/** Editar a configuração: `update` na linha; sem linha, também `create` (ClientSettingPolicy). */
function canEditSettings(ctx: RequestContext, clientId: number, hasRow: boolean): boolean {
  return (
    can(ctx, clientSettingPolicy, 'update', { clientId }) &&
    (hasRow || can(ctx, clientSettingPolicy, 'create'))
  );
}

// ---------------------------------------------------------------------------
// Edição

export interface ClientEditData {
  ulid: string;
  name: string;
  logoUrl: string | null;
  form: {
    name: string;
    legalName: string;
    document: string;
    timezone: string;
    contractStart: string;
    status: ClientStatus;
    notes: string;
    primaryColor: string;
  };
  settings: ReturnType<typeof approvalSettingsFormDefaults>;
  canEditSettings: boolean;
}

/** `/painel/clientes/<ulid>/editar`: exige `update` no cliente. */
export async function getClientForEdit(ctx: RequestContext, ulid: string): Promise<ClientEditData> {
  const db = getDb();
  const client = await findClientByUlid(ulid, db);
  assertCan(ctx, clientPolicy, 'update', client);
  const [settingsRow] = await db
    .select()
    .from(clientSettings)
    .where(eq(clientSettings.clientId, client.id))
    .limit(1);
  return {
    ulid: client.ulid,
    name: client.name,
    logoUrl: clientLogoUrl(client),
    form: {
      name: client.name,
      legalName: client.legalName ?? '',
      // Válido sai formatado; o antigo que não fecha, como está (ESPEC-FASE-5, D-D3).
      document: clientDocumentFormValue(client.document),
      timezone: displayTimezone(client.timezone),
      contractStart: client.contractStart ?? '',
      status: client.status,
      notes: client.notes ?? '',
      primaryColor: storedPrimaryColor(client.brandColors) ?? '',
    },
    settings: approvalSettingsFormDefaults(settingsRow ?? null),
    canEditSettings: canEditSettings(ctx, client.id, settingsRow !== undefined),
  };
}

/** Valores iniciais do cadastro: fuso padrão da agência, situação Ativo. */
export function newClientFormDefaults(): ClientEditData['form'] {
  return {
    name: '',
    legalName: '',
    document: '',
    timezone: getEnv().AGENCY_DEFAULT_TIMEZONE,
    contractStart: '',
    status: 'active',
    notes: '',
    primaryColor: '',
  };
}

// ---------------------------------------------------------------------------
// Logo

/**
 * Logo para o route handler (CLIENTES-011): `view` no cliente; sem logo ou
 * arquivo ausente → 404.
 */
export async function getClientLogo(ctx: RequestContext, ulid: string): Promise<Buffer> {
  const client = await findClientByUlid(ulid);
  assertCan(ctx, clientPolicy, 'view', client);
  if (client.logoPath === null || client.logoPath === '') {
    throw new NotFoundError(CLIENT_MESSAGES.logoMissing);
  }
  const content = await readLogoFile(client.logoPath);
  if (content === null) {
    throw new NotFoundError(CLIENT_MESSAGES.logoMissing);
  }
  return content;
}

// ---------------------------------------------------------------------------
// Seletor de cliente das telas por cliente (TELAS-053, TELAS-054)

export interface ClientOption {
  ulid: string;
  name: string;
}

/** Clientes que o contexto alcança, por nome (a lista do seletor `?cliente=`). */
export async function listClientOptions(ctx: RequestContext): Promise<ClientOption[]> {
  return getDb()
    .select({ ulid: clients.ulid, name: clients.name })
    .from(clients)
    .where(and(tenantScope(ctx, clients.id), isNull(clients.deletedAt)))
    .orderBy(byName(clients.name), asc(clients.id));
}

export type ClientSelectionMode =
  /** Aprovações, Calendário, Tarefas: sem cliente = visão agregada ("Todos os clientes"). */
  | 'optional'
  /** Biblioteca, Relatórios, Novo post: sempre um cliente; padrão = o primeiro por nome. */
  | 'required';

export interface ClientSelection {
  options: ClientOption[];
  /** Cliente escolhido (nulo = todos, no modo `optional`, ou nenhum cliente acessível). */
  selected: ClientOption | null;
}

/**
 * Resolve o `?cliente=<ulid>` de uma tela por cliente. Valor ausente (ou só
 * espaços, o `filled()` do Laravel): agregado (`optional`) ou o primeiro por
 * nome (`required`). Valor malformado: agregado no `optional` (o Laravel
 * mostra todos quando o ULID não está na lista, TELAS-053) e **404** no
 * `required` (o `firstWhere` do Laravel dá nulo e `abort_if` 404, MIDIA-029,
 * TELAS-054), como o ULID inexistente.
 * ULID de um cliente que existe mas o usuário não alcança → 403 pela
 * policy, como manda a regra do projeto (no Laravel: visão agregada nas
 * telas com "Todos" e 404 nas outras, TELAS-053, TELAS-054, AUTH-332);
 * ULID inexistente ou de cliente excluído → 404. No modo `required` sem
 * nenhum cliente acessível, `selected` é nulo e a tela manda para
 * `/painel/clientes` com o aviso do Laravel.
 */
export async function resolveClientSelection(
  ctx: RequestContext,
  requested: unknown,
  mode: ClientSelectionMode,
): Promise<ClientSelection> {
  const options = await listClientOptions(ctx);
  const ulid = typeof requested === 'string' && requested.trim() !== '' ? requested : null;
  if (ulid === null) {
    return { options, selected: mode === 'required' ? (options[0] ?? null) : null };
  }
  if (!isUlid(ulid)) {
    if (mode === 'required') {
      throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
    }
    return { options, selected: null };
  }
  const found = options.find((option) => option.ulid === ulid);
  if (found !== undefined) {
    return { options, selected: found };
  }
  const client = await findClientByUlid(ulid);
  assertCan(ctx, clientPolicy, 'view', client);
  // Alcança, mas o filtro de cliente ativo a tirou da lista: segue o padrão do modo.
  return { options, selected: mode === 'required' ? (options[0] ?? null) : null };
}

/** `getClientDetail` uma vez por requisição (página e `generateMetadata`; mesma autorização). */
export const loadClientDetailPage = memoizePerRequest(getClientDetail);

/** `getClientForEdit` uma vez por requisição (página e `generateMetadata`; mesma autorização). */
export const loadClientEditPage = memoizePerRequest(getClientForEdit);

/** A lista de clientes uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadClientsPage = memoizeOncePerRequest(listClients);
