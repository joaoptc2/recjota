import 'server-only';
import { and, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { DbOrTx } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { AppModule, Permission, RoleName, type UserType, WebappPermission } from '@/shared/enums';
import { coversCeiling, MODULE_DEPENDENCIES, moduleCeiling } from '@/shared/rules/modules';
import type { RequestContext } from './context';
import type { AnyPermission } from './permissions';
import { rolesHavePermission } from './permissions';

/**
 * Módulo de cada permissão (ESPEC-FASE-5, P-D5 e A.3; trilha P1). O mapa é **exaustivo pelo tipo**:
 * permissão nova sem regra não compila.
 *
 * - `'base'`: sem corte por módulo (`clients.view` responde "alcança e vê o nome" em todas as áreas;
 *   `media.view` decide a entrega de qualquer arquivo). A área Clientes e a Biblioteca exigem o
 *   módulo de forma explícita na policy (`clientPolicy.viewAny`/`open`, `mediaAssetPolicy.browse`).
 * - um módulo: as exclusivas, inclusive as 4 da Fase 5.
 * - lista: as 7 compartilhadas; quem chama **diz a área** (`hasPermission(ctx, p, área)`). Sem área,
 *   ou com área fora da lista, é erro de programação (o tipo recusa; em execução lança `Error`).
 *
 * Não existe "basta ter um dos módulos": um aprovador só com Fotos aprovaria todos os posts pelo
 * "Aprovar todos" (P-D5).
 */
export const PERMISSION_MODULE = Object.freeze({
  [Permission.ClientsView]: 'base',
  [Permission.ClientsCreate]: [AppModule.Clientes, AppModule.Comercial],
  [Permission.ClientsUpdate]: AppModule.Clientes,
  [Permission.ClientsDelete]: AppModule.Clientes,
  [Permission.ClientsManageTeam]: [AppModule.Clientes, AppModule.Comercial],
  [Permission.PostsView]: AppModule.Conteudo,
  [Permission.PostsCreate]: AppModule.Conteudo,
  [Permission.PostsUpdate]: AppModule.Conteudo,
  [Permission.PostsDelete]: AppModule.Conteudo,
  [Permission.PostsSchedule]: AppModule.Conteudo,
  [Permission.PostsPublish]: AppModule.Conteudo,
  [Permission.PostsReviewInternal]: AppModule.Conteudo,
  [Permission.ApprovalsDecide]: [AppModule.Aprovacoes, AppModule.Galerias],
  [Permission.ApprovalsRequest]: AppModule.Aprovacoes,
  [Permission.MediaView]: 'base',
  [Permission.MediaUpload]: [
    AppModule.Biblioteca,
    AppModule.Conteudo,
    AppModule.Galerias,
    AppModule.Briefings,
  ],
  [Permission.MediaDelete]: AppModule.Biblioteca,
  [Permission.CampaignsManage]: AppModule.Campanhas,
  [Permission.TasksView]: AppModule.Tarefas,
  [Permission.TasksManage]: AppModule.Tarefas,
  [Permission.CalendarManage]: AppModule.Conteudo,
  [Permission.BriefsView]: AppModule.Briefings,
  [Permission.BriefsCreate]: AppModule.Briefings,
  [Permission.BriefsManage]: AppModule.Briefings,
  [Permission.CommentsCreate]: [AppModule.Conteudo, AppModule.Galerias],
  [Permission.CommentsInternal]: AppModule.Conteudo,
  [Permission.ReportsView]: AppModule.Relatorios,
  [Permission.IntegrationsManage]: AppModule.Integracoes,
  [Permission.SettingsManage]: AppModule.Configuracoes,
  [Permission.BillingManage]: AppModule.Financeiro,
  [Permission.UsersInvite]: [AppModule.Configuracoes, AppModule.Clientes],
  [Permission.UsersManage]: [AppModule.Configuracoes, AppModule.Clientes],
  [WebappPermission.GalleriesView]: AppModule.Galerias,
  [WebappPermission.GalleriesManage]: AppModule.Galerias,
  [WebappPermission.GalleriesShare]: AppModule.Galerias,
  [WebappPermission.GalleriesDeliver]: AppModule.Galerias,
  [WebappPermission.CommercialView]: AppModule.Comercial,
  [WebappPermission.CommercialManage]: AppModule.Comercial,
  [WebappPermission.CommercialConfigure]: AppModule.Comercial,
  [WebappPermission.ContractsSignForAgency]: AppModule.Comercial,
  [WebappPermission.CommercialPortal]: AppModule.Comercial,
  [WebappPermission.FinanceView]: AppModule.Financeiro,
  [WebappPermission.FinanceManage]: AppModule.Financeiro,
  [WebappPermission.FinanceReceivables]: AppModule.Financeiro,
  [WebappPermission.FinancePortal]: AppModule.Financeiro,
  [WebappPermission.GalleriesPurge]: AppModule.Galerias,
  [WebappPermission.ComplianceCheck]: AppModule.Conteudo,
  [WebappPermission.ConsentsView]: AppModule.Conteudo,
  [WebappPermission.ConsentsManage]: AppModule.Conteudo,
} as const satisfies Record<AnyPermission, 'base' | AppModule | readonly AppModule[]>);

type ModuleRule = (typeof PERMISSION_MODULE)[AnyPermission];

/** As 7 permissões compartilhadas: quem chama diz a área. */
export type SharedPermission = {
  [P in AnyPermission]: (typeof PERMISSION_MODULE)[P] extends readonly AppModule[] ? P : never;
}[AnyPermission];

/** As demais (base e de um módulo só): sem área. */
export type ExclusivePermission = Exclude<AnyPermission, SharedPermission>;

/** As áreas aceitas por uma permissão compartilhada. */
export type AreasOf<P extends SharedPermission> =
  (typeof PERMISSION_MODULE)[P] extends readonly (infer A)[] ? A : never;

/** Áreas do envio de arquivos (`?origem=`, P-D6 e A.3). */
export type MediaUploadArea = AreasOf<typeof Permission.MediaUpload>;

/** O contexto tem o módulo? Sistema passa; o contexto do link público não tem nenhum. */
export function hasModule(ctx: RequestContext, module: AppModule): boolean {
  return ctx.system || ctx.modules === 'all' || ctx.modules.has(module);
}

/**
 * A permissão passa pelo módulo? `base` sempre; exclusiva pelo módulo dela; compartilhada pela área
 * dita por quem chama — sem área ou com área fora da lista, `Error` (erro de programação).
 */
export function moduleAllows(
  ctx: RequestContext,
  permission: AnyPermission,
  area?: AppModule,
): boolean {
  const rule: ModuleRule = PERMISSION_MODULE[permission];
  if (rule === 'base') {
    return true;
  }
  if (typeof rule === 'string') {
    return hasModule(ctx, rule);
  }
  if (area === undefined || !(rule as readonly AppModule[]).includes(area)) {
    throw new Error(
      `A permissão compartilhada "${permission}" precisa da área (uma de: ${(rule as readonly AppModule[]).join(', ')}); veio ${area ?? 'nenhuma'}.`,
    );
  }
  return hasModule(ctx, area);
}

/**
 * O efetivo de quem age é o teto inteiro do papel (sem restrição de módulos)? A exportação LGPD
 * junta dados de todas as áreas, então exige todos os módulos do teto (revisão adversarial; usada
 * pela trilha X1). Sistema passa.
 */
export function hasFullCeiling(ctx: RequestContext): boolean {
  if (ctx.system || ctx.modules === 'all') {
    return true;
  }
  if (ctx.user === null) {
    return false;
  }
  return coversCeiling(ctx.modules, moduleCeiling(ctx.user.type, ctx.user.role));
}

/**
 * Condição SQL "a pessoa tem o módulo" (P-D14): lista nula (o padrão do papel) ou o módulo **e as
 * dependências dele** na lista (Aprovações e Campanhas sem Calendário e posts não valem, como em
 * `effectiveModules`). O proprietário tem sempre lista nula (CHECK), então nunca é cortado. Não olha
 * o teto do papel: quem chama junta com o papel (`peopleWhoCan` faz isso).
 */
export function moduleGrantedSql(column: AnyPgColumn, module: AppModule): SQL {
  const required = [module, ...(MODULE_DEPENDENCIES[module] ?? [])];
  const inList = sql.join(
    required.map((key) => sql`${key} = ANY(${column})`),
    sql` AND `,
  );
  return sql`(${column} IS NULL OR (${inList}))`;
}

/** Papéis que têm a permissão na matriz (Laravel ou webapp), na ordem do catálogo. */
export function rolesWithPermission(permission: AnyPermission): RoleName[] {
  return RoleName.values.filter((role) => rolesHavePermission([role], permission));
}

export interface PersonWhoCan {
  id: number;
  ulid: string;
  name: string;
  email: string;
  type: UserType;
  role: RoleName;
}

/**
 * Ponto único para "outras pessoas" (P-D14): usuários ativos, não excluídos, com papel que tem a
 * permissão **e** com o módulo dela (a área, se compartilhada). Toda consulta de destinatário ou
 * candidato passa por aqui ou por `moduleGrantedSql`. O alcance do cliente (vínculo) é de quem chama.
 */
export async function peopleWhoCan<P extends AnyPermission>(
  db: DbOrTx,
  permission: P,
  ...area: P extends SharedPermission ? [area: AreasOf<P>] : []
): Promise<PersonWhoCan[]> {
  const rule: ModuleRule = PERMISSION_MODULE[permission];
  let module: AppModule | null = null;
  if (typeof rule !== 'string') {
    module = (area[0] as AppModule | undefined) ?? null;
    if (module === null || !(rule as readonly AppModule[]).includes(module)) {
      throw new Error(`A permissão compartilhada "${permission}" precisa da área.`);
    }
  } else if (rule !== 'base') {
    module = rule;
  }
  // Papel com a permissão na matriz e com o módulo no teto (o `client_admin` tem `users.invite`, mas
  // nenhuma das áreas dela cabe no portal: P-D20).
  const roles = rolesWithPermission(permission).filter(
    (role) => module === null || moduleCeiling(RoleName.userType(role), role).includes(module),
  );
  if (roles.length === 0) {
    return [];
  }
  const conditions: SQL[] = [
    eq(users.isActive, true),
    isNull(users.deletedAt),
    inArray(users.role, roles),
  ];
  if (module !== null) {
    conditions.push(moduleGrantedSql(users.modules, module));
  }
  const rows = await db
    .select({
      id: users.id,
      ulid: users.ulid,
      name: users.name,
      email: users.email,
      type: users.type,
      role: users.role,
    })
    .from(users)
    .where(and(...conditions))
    .orderBy(users.id);
  return rows.flatMap((row) => (row.role === null ? [] : [{ ...row, role: row.role }]));
}
