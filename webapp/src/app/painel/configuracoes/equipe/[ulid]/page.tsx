import type { Metadata } from 'next';
import { mudarPapel, salvarModulos } from '@/app/_actions/users';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Badge, NEUTRAL_BADGE } from '@/components/ui/display';
import { ModulesForm } from '@/components/users/modules-form';
import { RoleForm } from '@/components/users/role-form';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea } from '@/server/modules/shell/navigation';
import { loadUserAccessPage } from '@/server/modules/users/queries';
import { UserType } from '@/shared/enums';
import { MODULES_TEXT } from '@/shared/schemas/users';

type Params = { params: Promise<{ ulid: string }> };

const ACTIVE_BADGE =
  'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30';

/** Título da aba: "Acesso de {nome}", ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => {
      assertCanOpenAgencyArea(ctx, 'settings');
      return loadUserAccessPage(ctx, ulid);
    },
    (access) => MODULES_TEXT.pageTitle(access.name),
  );
}

/**
 * `/painel/configuracoes/equipe/<ulid>` — "Acesso de {nome}" (ESPEC-FASE-5, P.5; trilha P2): papel
 * e módulos de uma pessoa da equipe ou do cliente. Só quem abre Configurações e pode editar módulos
 * dessa pessoa (`getUserAccess`: owner/admin com Configurações; senão 403); ULID malformado ou
 * pessoa inexistente → 404. A própria pessoa e o proprietário abrem só para ler, com o motivo.
 * Celular primeiro: uma coluna; no desktop, papel à esquerda e módulos à direita. O retorno das
 * ações vai para o alerta do topo, que recebe o foco.
 */
export default async function UserAccessPage({ params }: Params) {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  const access = await withPageErrors(async () => {
    assertCanOpenAgencyArea(ctx, 'settings');
    return loadUserAccessPage(ctx, ulid);
  });
  const checked = access.modules.filter((row) => row.checked);
  const readOnlyNote = access.isOwner
    ? MODULES_TEXT.ownerNote
    : access.isSelf
      ? MODULES_TEXT.selfNote
      : access.role === null
        ? MODULES_TEXT.noRoleNote
        : null;

  return (
    <>
      <BackLink href="/painel/configuracoes">{MODULES_TEXT.back}</BackLink>
      <PageHeader
        titleOnMobile
        title={MODULES_TEXT.pageTitle(access.name)}
        subtitle={access.email}
      />
      <div className="mt-4 lg:mt-6">
        <PageFeedbackProvider>
          <div className="space-y-4">
            <section className="card px-4 py-3" aria-label={`Dados de ${access.name}`}>
              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="text-xs text-slate-600 dark:text-slate-300">Papel atual</dt>
                  <dd className="font-medium [overflow-wrap:anywhere]">{access.roleLabel}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-slate-600 dark:text-slate-300">Situação</dt>
                  <dd>
                    <Badge classes={access.isActive ? ACTIVE_BADGE : NEUTRAL_BADGE}>
                      {access.isActive ? 'Ativo' : 'Desativado'}
                    </Badge>
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-slate-600 dark:text-slate-300">Módulos</dt>
                  <dd className="[overflow-wrap:anywhere]" data-testid="access-summary">
                    {access.summary}
                  </dd>
                </div>
                {access.type === UserType.Client && (
                  <div className="min-w-0">
                    <dt className="text-xs text-slate-600 dark:text-slate-300">
                      {access.clientNames.length === 1 ? 'Cliente' : 'Clientes'}
                    </dt>
                    <dd className="[overflow-wrap:anywhere]">
                      {access.clientNames.length > 0
                        ? access.clientNames.join(', ')
                        : 'Sem cliente vinculado'}
                    </dd>
                  </div>
                )}
              </dl>
            </section>

            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:items-start">
              <section className="card min-w-0" aria-labelledby="acesso-papel">
                <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                  <h2 id="acesso-papel" className="text-sm font-semibold">
                    {MODULES_TEXT.rolesHeading}
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    O papel decide o que a pessoa faz dentro de cada área.
                  </p>
                </header>
                <div className="p-4">
                  {access.roleOptions.length > 0 ? (
                    <RoleForm
                      action={mudarPapel.bind(null, access.ulid)}
                      roles={access.roleOptions}
                      current={access.role}
                      personName={access.name}
                    />
                  ) : (
                    <p className="text-sm [overflow-wrap:anywhere]">{access.roleLabel}</p>
                  )}
                </div>
              </section>

              <section className="card min-w-0" aria-labelledby="acesso-modulos">
                <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                  <h2 id="acesso-modulos" className="text-sm font-semibold">
                    {MODULES_TEXT.modulesHeading}
                  </h2>
                  <p className="text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                    {MODULES_TEXT.modulesIntro(access.name)}
                  </p>
                </header>
                <div className="space-y-3 p-4">
                  {access.type === UserType.Client && access.canEdit && (
                    <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-100">
                      {MODULES_TEXT.clientLinksNote}
                    </p>
                  )}
                  {access.canEdit ? (
                    <ModulesForm
                      action={salvarModulos.bind(null, access.ulid)}
                      personName={access.name}
                      rows={access.modules}
                      mode={access.mode}
                      signature={access.signature}
                      canChooseAll={access.canChooseAll}
                    />
                  ) : (
                    <>
                      {readOnlyNote !== null && (
                        <p className="text-sm text-slate-700 dark:text-slate-200">{readOnlyNote}</p>
                      )}
                      {checked.length > 0 && (
                        <ul
                          className="grid gap-1 text-sm sm:grid-cols-2"
                          aria-label={`Módulos de ${access.name}`}
                        >
                          {checked.map((row) => (
                            <li key={row.key} className="min-w-0 [overflow-wrap:anywhere]">
                              {row.label}
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </div>
              </section>
            </div>
          </div>
        </PageFeedbackProvider>
      </div>
    </>
  );
}
