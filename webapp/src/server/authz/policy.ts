import 'server-only';
import { ForbiddenError } from '@/server/lib/errors';
import type { AppModule } from '@/shared/enums';
import type { RequestContext } from './context';
import {
  type AreasOf,
  type ExclusivePermission,
  moduleAllows,
  type SharedPermission,
} from './modules';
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

/**
 * **Ponto único de decisão** (ESPEC-FASE-5, P-D5): o papel de quem age tem a permissão (do catálogo
 * do Laravel ou do webapp) **e** a pessoa tem o módulo dela. O módulo só corta: nunca dá o que o
 * papel não dá (P-D1). As 7 permissões compartilhadas exigem a área (`PERMISSION_MODULE`,
 * `./modules.ts`); o tipo recusa a chamada sem ela. O contexto de sistema passa em tudo.
 */
export function hasPermission(ctx: RequestContext, permission: ExclusivePermission): boolean;
export function hasPermission<P extends SharedPermission>(
  ctx: RequestContext,
  permission: P,
  area: AreasOf<P> & AppModule,
): boolean;
export function hasPermission(
  ctx: RequestContext,
  permission: AnyPermission,
  area?: string,
): boolean {
  if (ctx.system) {
    return true;
  }
  return (
    rolesHavePermission(ctx.roles, permission) &&
    moduleAllows(ctx, permission, area as AppModule | undefined)
  );
}

/** `allows` do TenantAware: alcança o cliente **e** tem a permissão (AUTH-133), com a área. */
export function allows(
  ctx: RequestContext,
  permission: ExclusivePermission,
  clientId: number | null | undefined,
): boolean;
export function allows<P extends SharedPermission>(
  ctx: RequestContext,
  permission: P,
  clientId: number | null | undefined,
  area: AreasOf<P> & AppModule,
): boolean;
export function allows(
  ctx: RequestContext,
  permission: AnyPermission,
  clientId: number | null | undefined,
  area?: string,
): boolean {
  return reachesClient(ctx, clientId) && decide(ctx, permission, area);
}

/** Ações sem registro (listar, criar): usuário ativo com a permissão (AUTH-134), com a área. */
export function allowsGlobally(ctx: RequestContext, permission: ExclusivePermission): boolean;
export function allowsGlobally<P extends SharedPermission>(
  ctx: RequestContext,
  permission: P,
  area: AreasOf<P> & AppModule,
): boolean;
export function allowsGlobally(
  ctx: RequestContext,
  permission: AnyPermission,
  area?: string,
): boolean {
  if (ctx.system) {
    return true;
  }
  return ctx.user?.isActive === true && decide(ctx, permission, area);
}

/** `hasPermission` sem as sobrecargas (as públicas já conferiram o tipo). */
function decide(ctx: RequestContext, permission: AnyPermission, area: string | undefined) {
  return (hasPermission as (c: RequestContext, p: AnyPermission, a?: string) => boolean)(
    ctx,
    permission,
    area,
  );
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

/**
 * Texto do 403 (P-D19): cita o módulo. A página de acesso negado do portal troca por
 * `PORTAL_FORBIDDEN_MESSAGE`, sem "módulo" nem "permissão" (o portal nunca mostra tela técnica).
 */
export const FORBIDDEN_MESSAGE =
  'Você não tem acesso a isto: a sua conta não tem permissão para esta ação, este módulo não está liberado para você ou o registro pertence a outro cliente. Se acha que deveria ter acesso, peça a quem cuida da equipe na agência para revisar o seu papel e os seus módulos.';

/** Texto do 403 para o usuário do cliente (P-D19, revisão adversarial). */
export const PORTAL_FORBIDDEN_MESSAGE =
  'Você não tem acesso a esta área. Se acha que deveria ter, fale com a agência.';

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
