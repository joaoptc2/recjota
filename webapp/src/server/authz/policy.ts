import 'server-only';
import { ForbiddenError } from '@/server/lib/errors';
import type { RequestContext } from './context';
import { type AnyPermission, rolesHavePermission } from './permissions';
import { seesEveryClient as userSeesEveryClient } from './roles';
import { canAccessClient } from './tenancy';

/**
 * Base de toda policy — o trait `TenantAware` do Laravel. Duas perguntas,
 * sempre nesta ordem: (1) quem age alcança ESTE cliente? (2) o papel permite
 * a ação? Responder só à segunda é o erro que vaza dados entre clientes.
 *
 * Policies são funções puras e síncronas `(ctx, registro?) => boolean`: quem
 * chama carrega o registro (sem escopo de tenant, por ULID) e a policy decide.
 * O contexto de sistema (`systemContext()`) passa nas checagens de cliente e
 * de permissão; ações "sempre falso" (histórico imutável) continuam falsas.
 */

/** Usuário ativo que alcança o cliente (`reachesClient`, AUTH-132). */
export function reachesClient(ctx: RequestContext, clientId: number | null | undefined): boolean {
  if (ctx.system) {
    return true;
  }
  if (ctx.user === null || !ctx.user.isActive || clientId === null || clientId === undefined) {
    return false;
  }
  return canAccessClient(ctx, clientId);
}

/** O papel de quem age tem a permissão (do catálogo do Laravel ou do webapp)? */
export function hasPermission(ctx: RequestContext, permission: AnyPermission): boolean {
  return ctx.system || rolesHavePermission(ctx.roles, permission);
}

/** `allows` do TenantAware: alcança o cliente **e** tem a permissão (AUTH-133). */
export function allows(
  ctx: RequestContext,
  permission: AnyPermission,
  clientId: number | null | undefined,
): boolean {
  return reachesClient(ctx, clientId) && hasPermission(ctx, permission);
}

/** Ações sem registro (listar, criar): usuário ativo com a permissão (AUTH-134). */
export function allowsGlobally(ctx: RequestContext, permission: AnyPermission): boolean {
  if (ctx.system) {
    return true;
  }
  return ctx.user?.isActive === true && hasPermission(ctx, permission);
}

/** Usuário da agência (objetos técnicos exigem isso, AUTH-177). */
export function isAgency(ctx: RequestContext): boolean {
  return ctx.system || ctx.user?.type === 'agency';
}

export function isClient(ctx: RequestContext): boolean {
  return !ctx.system && ctx.user?.type === 'client';
}

/** Owner/admin da agência (enxerga todos os clientes). */
export function seesEveryClient(ctx: RequestContext): boolean {
  return ctx.system || (ctx.user !== null && userSeesEveryClient(ctx.user));
}

export function isSelf(ctx: RequestContext, target: { id: number }): boolean {
  return ctx.user !== null && ctx.user.id === target.id;
}

// ---------------------------------------------------------------------------
// Definição e uso das policies

/** Uma checagem: `(ctx) => boolean` ou `(ctx, registro) => boolean`. */
// biome-ignore lint/suspicious/noExplicitAny: os registros variam por ação e são conferidos em `can`.
export type PolicyCheck = (ctx: RequestContext, ...args: any[]) => boolean;

/** As cinco ações que toda policy tem (PolicyCoverageTest, AUTH-135). */
export interface BasicPolicy {
  viewAny: (ctx: RequestContext) => boolean;
  view: (ctx: RequestContext, record: never) => boolean;
  create: (ctx: RequestContext) => boolean;
  update: (ctx: RequestContext, record: never) => boolean;
  delete: (ctx: RequestContext, record: never) => boolean;
}

export const BASIC_POLICY_ACTIONS = Object.freeze([
  'viewAny',
  'view',
  'create',
  'update',
  'delete',
] as const satisfies ReadonlyArray<keyof BasicPolicy>);

/** Declara uma policy garantindo as cinco ações básicas (as extras são livres). */
export function definePolicy<const P extends BasicPolicy & Record<string, PolicyCheck>>(
  policy: P,
): Readonly<P> {
  return Object.freeze(policy);
}

export type PolicyAction<P> = {
  [K in keyof P]: P[K] extends PolicyCheck ? K : never;
}[keyof P] &
  string;

type ActionArgs<F> = F extends (ctx: RequestContext, ...args: infer A) => boolean ? A : never;

/** `true` se a ação é permitida: `can(ctx, postPolicy, 'view', post)`. */
export function can<P extends object, A extends PolicyAction<P>>(
  ctx: RequestContext,
  policy: P,
  action: A,
  ...args: ActionArgs<P[A]>
): boolean {
  const check = policy[action] as unknown as PolicyCheck;
  return check(ctx, ...args);
}

export const FORBIDDEN_MESSAGE =
  'Você não tem acesso a isto: a sua conta não tem permissão para esta ação ou o registro pertence a outro cliente. Se acha que deveria ter acesso, peça a um gestor da agência para revisar o seu papel.';

/** Como `can`, mas lança `ForbiddenError` (403 com página em pt-BR). */
export function assertCan<P extends object, A extends PolicyAction<P>>(
  ctx: RequestContext,
  policy: P,
  action: A,
  ...args: ActionArgs<P[A]>
): void {
  if (!can(ctx, policy, action, ...args)) {
    throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action } });
  }
}
