import { AppModule } from '../enums/app-module';
import { RoleName } from '../enums/role-name';
import { UserType } from '../enums/user-type';

/**
 * Regras puras dos módulos por usuário (ESPEC-FASE-5, P-D1 a P-D11 e A.1/A.2; trilha P1). Código
 * puro, sem `server-only`: roda no servidor, nas telas e nos testes.
 *
 * - O **papel** diz o que a pessoa faz; o **módulo** só corta (P-D1). O efetivo é papel ∩ módulos.
 * - Lista nula no banco = todos os módulos que o papel permite (P-D7): quem já usa o sistema não
 *   perde nada, e um módulo novo de uma fase futura chega sozinho a quem nunca foi restringido.
 * - O proprietário sempre tem todos e nunca é restringido (P-D8; CHECK `users_modules_owner_check`).
 */

/** Módulos que cada público pode ter (o CHECK `users_modules_audience_check`). */
export const MODULE_AUDIENCE: Readonly<Record<UserType, readonly AppModule[]>> = Object.freeze({
  [UserType.Agency]: Object.freeze([...AppModule.values]),
  [UserType.Client]: Object.freeze<AppModule[]>([
    AppModule.Conteudo,
    AppModule.Aprovacoes,
    AppModule.Galerias,
    AppModule.Briefings,
    AppModule.Comercial,
    AppModule.Financeiro,
    AppModule.Relatorios,
  ]),
});

/**
 * Dependências (P-D3): Aprovações e Campanhas são listas de posts e exigem Calendário e posts, na
 * agência e no portal. As mesmas do CHECK `users_modules_valid_check`.
 */
export const MODULE_DEPENDENCIES: Readonly<Partial<Record<AppModule, readonly AppModule[]>>> =
  Object.freeze({
    [AppModule.Aprovacoes]: Object.freeze([AppModule.Conteudo]),
    [AppModule.Campanhas]: Object.freeze([AppModule.Conteudo]),
  });

/**
 * Teto de módulos por papel (P-D4, revisto na A.2): o que cada papel **abre hoje**. O teste
 * `tests/unit/ui/shell-navigation.test.ts` deriva o teto rodando o menu com todos os módulos e
 * compara com esta tabela.
 */
export const ROLE_MODULE_CEILING: Readonly<Record<RoleName, readonly AppModule[]>> = Object.freeze({
  [RoleName.Owner]: Object.freeze([...AppModule.values]),
  [RoleName.Admin]: Object.freeze([...AppModule.values]),
  [RoleName.Gestor]: Object.freeze(AppModule.values.filter((m) => m !== AppModule.Configuracoes)),
  [RoleName.Criador]: Object.freeze<AppModule[]>([
    AppModule.Clientes,
    AppModule.Conteudo,
    AppModule.Aprovacoes,
    AppModule.Biblioteca,
    AppModule.Galerias,
    AppModule.Tarefas,
    AppModule.Campanhas,
    AppModule.Briefings,
    AppModule.Relatorios,
  ]),
  [RoleName.ClientAdmin]: Object.freeze<AppModule[]>([
    AppModule.Conteudo,
    AppModule.Aprovacoes,
    AppModule.Galerias,
    AppModule.Briefings,
    AppModule.Comercial,
    AppModule.Financeiro,
    AppModule.Relatorios,
  ]),
  [RoleName.ClientViewer]: Object.freeze<AppModule[]>([
    AppModule.Conteudo,
    AppModule.Aprovacoes,
    AppModule.Galerias,
    AppModule.Briefings,
    AppModule.Relatorios,
  ]),
});

/** Quem tem os módulos: tipo, papel e a lista gravada (nula = padrão). */
export interface ModuleSubject {
  type: UserType;
  role: RoleName | null;
  modules: readonly string[] | null;
}

/** Ordem do catálogo, sem repetição e sem valor desconhecido. */
export function normalizeModules(list: readonly string[]): AppModule[] {
  const wanted = new Set(list);
  return AppModule.values.filter((module) => wanted.has(module));
}

/** Teto do papel para o público da pessoa (sem papel: nenhum). */
export function moduleCeiling(type: UserType, role: RoleName | null): AppModule[] {
  if (role === null) {
    return [];
  }
  const audience = new Set<AppModule>(MODULE_AUDIENCE[type]);
  return ROLE_MODULE_CEILING[role].filter((module) => audience.has(module));
}

/** Tira os módulos que perderam a dependência (Aprovações e Campanhas sem Calendário e posts). */
export function withDependencies(list: readonly AppModule[]): AppModule[] {
  const present = new Set(list);
  return list.filter((module) =>
    (MODULE_DEPENDENCIES[module] ?? []).every((required) => present.has(required)),
  );
}

/**
 * Módulos que a pessoa abre agora (P-D1, P-D7, P-D8): o proprietário tem o teto inteiro; lista nula
 * = o teto do papel; lista gravada = lista ∩ teto, sem os que perderam a dependência.
 */
export function effectiveModules(subject: ModuleSubject): AppModule[] {
  const ceiling = moduleCeiling(subject.type, subject.role);
  if (subject.role === RoleName.Owner || subject.modules === null) {
    return ceiling;
  }
  const allowed = new Set(ceiling);
  return withDependencies(normalizeModules(subject.modules).filter((m) => allowed.has(m)));
}

/**
 * Assinatura de uma lista gravada (o `expected` da tela "Editar acesso", P.4 passo 6): `'*'` para a
 * lista nula; senão as chaves na ordem do catálogo, separadas por vírgula.
 */
export function modulesSignature(list: readonly string[] | null): string {
  return list === null ? '*' : normalizeModules(list).join(',');
}

/** Módulos que estavam antes e não estão depois (na ordem do catálogo). */
export function removedModules(
  before: readonly AppModule[],
  after: readonly AppModule[],
): AppModule[] {
  const kept = new Set(after);
  return normalizeModules(before).filter((module) => !kept.has(module));
}

/**
 * Chave de uma mudança de módulos para a guarda de restauração (P-D17; usada pela trilha X1): o
 * usuário, a lista no ponto restaurado e a lista atual.
 */
export function moduleChangeKey(
  userUlid: string,
  atPoint: readonly string[] | null,
  current: readonly string[] | null,
): string {
  return `${userUlid}:${modulesSignature(atPoint)}>${modulesSignature(current)}`;
}

/** O que foi pedido na tela: todos que o papel permite (nulo) ou uma lista escolhida. */
export type RequestedModules = { mode: 'all' } | { mode: 'custom'; modules: readonly string[] };

export type ModuleChangeError =
  | { code: 'empty' }
  | { code: 'dependency'; module: AppModule; requires: AppModule }
  | { code: 'outside_role'; module: AppModule }
  | { code: 'actor_lacks'; module: AppModule }
  | { code: 'all_without_all' };

export type ModuleChangeResult =
  | { ok: true; modules: AppModule[] | null }
  | { ok: false; errors: ModuleChangeError[] };

/**
 * Pode gravar esta mudança (P-D9)? Sem escalada: quem edita só liga ou desliga módulos que ele mesmo
 * tem — os outros ficam como estão; "Todos que o papel permite" (nulo) só se quem edita tem todos os
 * do teto do alvo. A lista precisa de ao menos um módulo, dentro do teto do papel do alvo e com as
 * dependências. O CHECK do banco é a última barreira.
 */
export function grantableChange(input: {
  actorEffective: readonly AppModule[];
  targetCurrent: readonly string[] | null;
  requested: RequestedModules;
  ceiling: readonly AppModule[];
}): ModuleChangeResult {
  const actor = new Set(input.actorEffective);
  const ceiling = new Set(input.ceiling);
  const currentEffective =
    input.targetCurrent === null
      ? [...input.ceiling]
      : withDependencies(normalizeModules(input.targetCurrent).filter((m) => ceiling.has(m)));

  if (input.requested.mode === 'all') {
    const missing = input.ceiling.some((module) => !actor.has(module));
    return missing
      ? { ok: false, errors: [{ code: 'all_without_all' }] }
      : { ok: true, modules: null };
  }

  const requested = normalizeModules(input.requested.modules);
  const errors: ModuleChangeError[] = [];
  if (requested.length === 0) {
    return { ok: false, errors: [{ code: 'empty' }] };
  }
  for (const module of requested) {
    if (!ceiling.has(module)) {
      errors.push({ code: 'outside_role', module });
    }
  }
  const present = new Set(requested);
  for (const module of requested) {
    for (const required of MODULE_DEPENDENCIES[module] ?? []) {
      if (!present.has(required)) {
        errors.push({ code: 'dependency', module, requires: required });
      }
    }
  }
  const before = new Set(currentEffective);
  for (const module of AppModule.values) {
    const toggled = before.has(module) !== present.has(module);
    if (toggled && ceiling.has(module) && !actor.has(module)) {
      errors.push({ code: 'actor_lacks', module });
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, modules: requested };
}

/**
 * Troca de papel sem escalada (P-D11, revisão adversarial; usada pela trilha P2 em `changeUserRole`).
 * O efetivo depois da troca não pode ganhar módulo que quem troca não tem.
 *
 * - Virar proprietário: grava nulo na mesma atualização (CHECK `users_modules_owner_check`).
 * - Lista já explícita: fica como está (o ∩ teto basta; a lista não cresce).
 * - Lista nula e quem troca tem todos os módulos do teto novo: fica nula.
 * - Lista nula e quem troca não tem todos: grava `teto novo ∩ (efetivo antes ∪ efetivo de quem
 *   troca)`, sem os que perderam a dependência — a lista explícita, nunca nula. Vazia: a troca
 *   deixaria a pessoa sem nenhum módulo (o CHECK recusa lista vazia); quem chama recusa com
 *   mensagem.
 */
export type RoleChangeModules =
  | { kind: 'keep' }
  | { kind: 'clear' }
  | { kind: 'explicit'; modules: AppModule[] };

export function grantableRoleChange(input: {
  actorEffective: readonly AppModule[];
  targetModules: readonly string[] | null;
  targetEffectiveBefore: readonly AppModule[];
  newRole: RoleName;
  newCeiling: readonly AppModule[];
}): RoleChangeModules {
  if (input.newRole === RoleName.Owner) {
    return { kind: 'clear' };
  }
  if (input.targetModules !== null) {
    return { kind: 'keep' };
  }
  const actor = new Set(input.actorEffective);
  if (input.newCeiling.every((module) => actor.has(module))) {
    return { kind: 'keep' };
  }
  const reachable = new Set<AppModule>([...input.targetEffectiveBefore, ...input.actorEffective]);
  return {
    kind: 'explicit',
    modules: withDependencies(normalizeModules(input.newCeiling.filter((m) => reachable.has(m)))),
  };
}

/** Junta rótulos em pt-BR: "A", "A e B", "A, B e C". */
export function joinLabels(labels: readonly string[]): string {
  if (labels.length <= 1) {
    return labels[0] ?? '';
  }
  return `${labels.slice(0, -1).join(', ')} e ${labels.at(-1)}`;
}

/** Textos das telas que mudam com os módulos (P.5; trilha P1). O portal nunca diz "módulo". */
export const MODULE_MESSAGES = Object.freeze({
  /** Painel sem nenhum bloco, com áreas abertas no menu. */
  dashboardNoBlocksTitle: 'Nada para resumir aqui',
  dashboardNoBlocks: (areas: readonly string[]) =>
    `Seu acesso não inclui nenhuma área com resumo aqui. Use o menu para abrir ${joinLabels(areas)}.`,
  /** Painel de quem não tem nenhum módulo. */
  dashboardNoModulesTitle: 'Nenhum módulo liberado',
  dashboardNoModules:
    'Você ainda não tem nenhum módulo liberado. Peça a quem cuida da equipe na agência.',
  /** "Seu painel" do portal sem nenhuma área liberada (sem "módulo" nem "permissão"). */
  portalNoAreasTitle: 'Nenhuma área liberada',
  portalNoAreas: 'A agência ainda não liberou nenhuma área para você. Fale com a agência.',
});

/** O efetivo é o teto inteiro do papel (sem restrição)? Usada por `hasFullCeiling` (X1, LGPD). */
export function coversCeiling(
  effective: readonly AppModule[] | ReadonlySet<AppModule>,
  ceiling: readonly AppModule[],
): boolean {
  const has = effective instanceof Set ? effective : new Set(effective as readonly AppModule[]);
  return ceiling.every((module) => has.has(module));
}
