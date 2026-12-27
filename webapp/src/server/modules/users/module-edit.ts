import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { hasModule } from '@/server/authz/modules';
import { Permission } from '@/server/authz/permissions';
import { userPolicy } from '@/server/authz/policies';
import type { UserTarget } from '@/server/authz/policies/records';
import { allowsGlobally, can, isAgency, seesEveryClient } from '@/server/authz/policy';
import { ValidationError } from '@/server/lib/errors';
import { AppModule, RoleName, UserType } from '@/shared/enums';
import {
  effectiveModules,
  grantableChange,
  joinLabels,
  MODULE_AUDIENCE,
  MODULE_DEPENDENCIES,
  type ModuleChangeError,
  moduleCeiling,
  normalizeModules,
  withDependencies,
} from '@/shared/rules/modules';
import { MODULES_TEXT, type ModulesMode, userAccessPath } from '@/shared/schemas/users';
import { MESSAGES } from './rules';

/**
 * Quem edita os módulos de quem, e como a tela e o convite mostram os módulos (ESPEC-FASE-5, P-D9,
 * P-D10 e P.5; trilha P2). As regras puras (teto, dependências, sem escalada) estão em
 * `src/shared/rules/modules.ts` (trilha P1); aqui ficam a autorização e os textos.
 */

/** Público dos rótulos: a equipe vê "Calendário e posts"; a pessoa do cliente, "Calendário". */
export type ModuleAudience = 'agency' | 'portal';

export function audienceOf(type: UserType): ModuleAudience {
  return type === UserType.Client ? 'portal' : 'agency';
}

/** Os módulos que quem age abre agora (sistema: todos). */
export function actorModules(ctx: RequestContext): AppModule[] {
  if (ctx.system || ctx.modules === 'all') {
    return [...AppModule.values];
  }
  return normalizeModules([...ctx.modules]);
}

/**
 * Quem age pode escolher módulos (no convite e na tela "Editar acesso")? Agência que vê todos os
 * clientes (owner e admin), com `users.manage` na área Configurações e o módulo Configurações
 * (P-D9). Gestor e `client_admin` não.
 */
export function canEditModules(ctx: RequestContext): boolean {
  return (
    isAgency(ctx) &&
    seesEveryClient(ctx) &&
    hasModule(ctx, AppModule.Configuracoes) &&
    allowsGlobally(ctx, Permission.UsersManage, AppModule.Configuracoes)
  );
}

/**
 * `canEditModulesOf` (P-D9): pode escolher módulos **e** `userPolicy.update` no alvo. O próprio
 * usuário e o proprietário passam aqui; o caso de uso os recusa com 422 e a tela explica.
 */
export function canEditModulesOf(ctx: RequestContext, target: UserTarget): boolean {
  return canEditModules(ctx) && can(ctx, userPolicy, 'update', target);
}

/** Endereço de "Editar acesso" (`null` = sem link: sem permissão ou a própria linha). */
export function userAccessHref(
  ctx: RequestContext,
  target: UserTarget & { ulid: string },
): string | null {
  if (ctx.user !== null && ctx.user.id === target.id) {
    return null;
  }
  return canEditModulesOf(ctx, target) ? userAccessPath(target.ulid) : null;
}

export interface ModuleSubjectRow {
  type: UserType;
  role: RoleName | null;
  modules: readonly string[] | null;
}

/** "Todos os módulos" (lista nula ou proprietário), "4 de 12 módulos" ou "Nenhum módulo". */
export function modulesSummary(subject: ModuleSubjectRow): string {
  const ceiling = moduleCeiling(subject.type, subject.role);
  if (ceiling.length === 0) {
    return MODULES_TEXT.noModules;
  }
  if (subject.role === RoleName.Owner || subject.modules === null) {
    return MODULES_TEXT.allModules;
  }
  return MODULES_TEXT.someModules(effectiveModules(subject).length, ceiling.length);
}

/** Rótulos de uma lista de módulos, juntos ("Aprovações e Fotos"). */
export function moduleLabels(list: readonly AppModule[], audience: ModuleAudience): string {
  return joinLabels(list.map((module) => AppModule.labelFor(module, audience)));
}

/** Rótulo do papel para as mensagens ("Sem papel" quando não há). */
function roleLabelOf(role: RoleName | null): string {
  return role === null ? 'Sem papel' : RoleName.label(role);
}

/** Mensagens das recusas de `grantableChange` (P.5), na ordem em que vieram. */
export function moduleErrorMessages(
  errors: readonly ModuleChangeError[],
  audience: ModuleAudience,
  role: RoleName | null,
): string[] {
  const label = (module: AppModule) => AppModule.labelFor(module, audience);
  const messages = errors.map((error): string => {
    switch (error.code) {
      case 'empty':
        return MESSAGES.modulesEmpty(audience);
      case 'dependency':
        return MESSAGES.modulesDependency(label(error.module), label(error.requires));
      case 'outside_role':
        return MESSAGES.modulesOutsideRole(roleLabelOf(role), label(error.module));
      case 'actor_lacks':
        return MESSAGES.modulesActorLacks(label(error.module));
      default:
        return MESSAGES.modulesAllWithoutAll;
    }
  });
  return [...new Set(messages)];
}

/** Erro de campo (`modules`) com as mensagens; a primeira vira o alerta do formulário. */
export function moduleValidationError(messages: readonly string[]): ValidationError {
  return new ValidationError({ modules: [...messages] }, messages[0]);
}

export type ModuleRowState = 'livre' | 'fora-do-papel' | 'autor-nao-tem' | 'precisa-de';

/** Uma caixa da tela "Editar acesso" ou do convite. */
export interface ModuleRow {
  key: AppModule;
  label: string;
  description: string;
  checked: boolean;
  state: ModuleRowState;
  /** Por que a caixa está travada (`aria-describedby`); `null` = livre. */
  reason: string | null;
  /** Módulos de que este depende (desmarcar um desmarca os que dependem dele, na tela). */
  requires: AppModule[];
}

/**
 * As caixas do público da pessoa, com o estado e o motivo (P.5): fora do teto do papel, módulo que
 * quem edita não tem (sem escalada, P-D9) ou dependência sem marcar. `checked` = o que a pessoa
 * abre hoje (ou o que o convite daria).
 */
export function moduleRows(input: {
  type: UserType;
  role: RoleName | null;
  checked: readonly AppModule[];
  actor: readonly AppModule[];
}): ModuleRow[] {
  const audience = audienceOf(input.type);
  const ceiling = new Set(moduleCeiling(input.type, input.role));
  const checked = new Set(input.checked);
  const actor = new Set(input.actor);
  return MODULE_AUDIENCE[input.type].map((module) => {
    const label = AppModule.labelFor(module, audience);
    const requires = [...(MODULE_DEPENDENCIES[module] ?? [])];
    let state: ModuleRowState = 'livre';
    let reason: string | null = null;
    if (!ceiling.has(module)) {
      state = 'fora-do-papel';
      reason =
        input.role === null
          ? MODULES_TEXT.noRoleNote
          : MODULES_TEXT.outsideRole(RoleName.label(input.role), label);
    } else if (!actor.has(module)) {
      state = 'autor-nao-tem';
      reason = MODULES_TEXT.actorLacks;
    } else if (requires.some((required) => !checked.has(required))) {
      state = 'precisa-de';
      reason = MODULES_TEXT.requires(moduleLabels(requires, audience));
    }
    return {
      key: module,
      label,
      description: AppModule.description(module, audience),
      checked: checked.has(module),
      state,
      reason,
      requires,
    };
  });
}

/** O padrão do convite (P-D10): o teto do papel ∩ os módulos de quem convida, com as dependências. */
function defaultInviteModules(ceiling: readonly AppModule[], actor: ReadonlySet<AppModule>) {
  return withDependencies(normalizeModules(ceiling.filter((module) => actor.has(module))));
}

/** Quem convida tem todos os módulos do teto do papel convidado? */
export function coversRole(ctx: RequestContext, type: UserType, role: RoleName): boolean {
  const actor = new Set(actorModules(ctx));
  return moduleCeiling(type, role).every((module) => actor.has(module));
}

/** As caixas do convite para um papel, marcadas com o padrão de quem convida. */
export function inviteModuleRows(ctx: RequestContext, role: RoleName): ModuleRow[] {
  const type = RoleName.userType(role);
  const actor = actorModules(ctx);
  return moduleRows({
    type,
    role,
    checked: defaultInviteModules(moduleCeiling(type, role), new Set(actor)),
    actor,
  });
}

/**
 * Os módulos com que o convite nasce (P-D10), gravados em `invitations.modules` e copiados no
 * aceite:
 * - convite de proprietário: sempre nulo (P-D8);
 * - quem pode escolher módulos e escolheu ("Escolher módulos"): a lista, sem escalada — só módulos
 *   do teto do papel que quem convida tem, com as dependências, ao menos um (422 no campo);
 * - senão (o padrão, ou quem não escolhe, como o gestor): quem convida tem todo o teto do papel ⇒
 *   nulo; senão o teto ∩ os módulos de quem convida (vazio ⇒ 422 no papel).
 */
export function invitationModules(
  ctx: RequestContext,
  role: RoleName,
  requested: { mode: ModulesMode; modules: readonly string[] },
): AppModule[] | null {
  if (role === RoleName.Owner) {
    return null;
  }
  const type = RoleName.userType(role);
  const audience = audienceOf(type);
  const ceiling = moduleCeiling(type, role);
  const actor = actorModules(ctx);
  if (canEditModules(ctx) && requested.mode === 'custom') {
    const result = grantableChange({
      actorEffective: actor,
      targetCurrent: [],
      requested: { mode: 'custom', modules: requested.modules },
      ceiling,
    });
    if (!result.ok) {
      throw moduleValidationError(
        moduleErrorMessages(result.errors, audience, role).map((message) =>
          message === MESSAGES.modulesEmpty(audience) ? INVITE_EMPTY_MESSAGE : message,
        ),
      );
    }
    return result.modules;
  }
  const actorSet = new Set(actor);
  if (ceiling.every((module) => actorSet.has(module))) {
    return null;
  }
  const modules = defaultInviteModules(ceiling, actorSet);
  if (modules.length === 0) {
    throw ValidationError.field('role', MESSAGES.inviteNoGrantableModules(RoleName.label(role)));
  }
  return modules;
}

const INVITE_EMPTY_MESSAGE =
  'Escolha pelo menos um módulo, ou marque "Todos os módulos que o papel permite".';

/** Resumo de um convite com lista ("Aprovações e Fotos"); nulo = o padrão do papel (sem resumo). */
export function invitationModulesSummary(
  role: RoleName,
  modules: readonly string[] | null,
): string | null {
  if (modules === null || role === RoleName.Owner) {
    return null;
  }
  const type = RoleName.userType(role);
  const ceiling = new Set(moduleCeiling(type, role));
  return moduleLabels(
    normalizeModules(modules).filter((module) => ceiling.has(module)),
    audienceOf(type),
  );
}
