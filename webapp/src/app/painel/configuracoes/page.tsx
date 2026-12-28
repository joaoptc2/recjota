import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { salvarMarcaDaguaPadrao, salvarVencimentoDasExtras } from '@/app/_actions/galleries';
import { salvarBranding } from '@/app/_actions/settings';
import {
  alternarUsuario,
  cancelarConvite,
  convidarEquipe,
  mudarPapel,
  reenviarConvite,
} from '@/app/_actions/users';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { GalleryRetentionSettings } from '@/components/galleries/admin/retention-settings';
import { WatermarkForm } from '@/components/galleries/admin/watermark-form';
import { WatermarkLogoForm } from '@/components/galleries/admin/watermark-logo-form';
import { PageHeader } from '@/components/layout/page-header';
import { BrandingForm } from '@/components/settings/branding-form';
import { SystemHealthSection } from '@/components/settings/system-health-section';
import { LinkButton } from '@/components/ui/button';
import { Badge, EmptyState, NEUTRAL_BADGE } from '@/components/ui/display';
import { InviteForm } from '@/components/users/invite-form';
import { RoleForm } from '@/components/users/role-form';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { canSeeCommercialSettings } from '@/server/modules/commercial/pages';
import { financeAccess } from '@/server/modules/finance/pages';
import { loadGalleryWatermarkSettings } from '@/server/modules/galleries/pages';
import { getAgencyBrandingForm } from '@/server/modules/settings/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
import { getSystemHealthPanel } from '@/server/modules/system/queries';
import {
  inviteFormOptions,
  listAgencyUsers,
  listPendingInvitations,
} from '@/server/modules/users/queries';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { FINANCE_ROUTES } from '@/shared/finance-view';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { MODULES_TEXT } from '@/shared/schemas/users';

/** Título da aba: o da página, ou o do 403 para quem não abre a área (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertCanOpenAgencyArea(ctx, 'settings'),
    () => 'Configurações',
  );
}

const ACTIVE_BADGE =
  'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30';

/**
 * `/painel/configuracoes` (CLIENTES-150, TELAS-168): só owner e admin
 * (`viewAny` em Setting; gestor e criador → 403). Seções na ordem do
 * Laravel; "Saúde do sistema" primeiro, porque é o que exige ação (Fase D,
 * passo D3a; ARQUITETURA §29). Retorno das ações (inclusive o "Tentar de
 * novo") no alerta do topo (AUTH-190).
 */
export default async function SettingsPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'settings')) {
    forbidden();
  }
  const [health, branding, agencyUsers, invitations, galleries] = await withPageErrors(() =>
    Promise.all([
      getSystemHealthPanel(ctx),
      getAgencyBrandingForm(ctx),
      listAgencyUsers(ctx),
      listPendingInvitations(ctx),
      loadGalleryWatermarkSettings(ctx),
    ]),
  );
  const invite = inviteFormOptions(ctx, 'agency');

  return (
    <>
      <PageHeader title="Configurações" subtitle="Agência, equipe e saúde do sistema" />
      <div className="mt-4 lg:mt-6">
        <PageFeedbackProvider>
          <div className="space-y-4">
            {health !== null && <SystemHealthSection panel={health} />}

            <section className="card" aria-labelledby="branding">
              <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 id="branding" className="text-sm font-semibold">
                  Dados e branding da agência
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Aparecem no painel, nos e-mails e nos relatórios.
                </p>
              </header>
              <div className="p-4">
                <BrandingForm action={salvarBranding} initial={branding} />
              </div>
            </section>

            {galleries !== null && (
              <section className="card" aria-labelledby="galerias" data-testid="settings-galleries">
                <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                  <h2 id="galerias" className="text-sm font-semibold">
                    Galerias
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Marca d'água padrão, fotos extras e tempo de guarda das fotos.
                  </p>
                </header>
                <div className="flex min-w-0 flex-col gap-6 p-4">
                  <div className="flex min-w-0 flex-col gap-2">
                    <h3 className="text-sm font-semibold">Logo da marca d'água</h3>
                    <WatermarkLogoForm hasLogo={galleries.logo !== null} />
                  </div>
                  <div className="flex min-w-0 flex-col gap-2">
                    <h3 className="text-sm font-semibold">Marca d'água padrão</h3>
                    <WatermarkForm
                      action={salvarMarcaDaguaPadrao}
                      initial={galleries.watermark}
                      onGrid={null}
                      logo={galleries.logo}
                      logoUrl={galleries.logoUrl}
                      preview={null}
                      submitLabel="Salvar marca d'água padrão"
                      note={GALLERY_MESSAGES.watermarkDefaultNote}
                    />
                  </div>
                  <GalleryRetentionSettings
                    extrasAction={salvarVencimentoDasExtras}
                    rawMonths={galleries.retention.rule.rawMonths}
                    deliveredMonths={galleries.retention.rule.deliveredMonths}
                    dueDays={galleries.retention.dueDays}
                    canEditRetention={galleries.retention.canEditRetention}
                    canEditExtras={galleries.retention.canEditExtras}
                    upcoming={galleries.retention.upcoming.map((row) => ({
                      galleryUlid: row.galleryUlid,
                      title: row.title,
                      clientName: row.clientName,
                      purgeLabel: row.purgeLabel,
                      href: GALLERY_ROUTES.show(row.galleryUlid, 'configuracoes'),
                    }))}
                  />
                </div>
              </section>
            )}

            {/* Comercial (ESPEC-FASES-2-4, G.6; passo C10a): a tela própria em /configuracoes/comercial. */}
            {canSeeCommercialSettings(ctx) && (
              <section
                className="card"
                aria-labelledby="comercial"
                data-testid="settings-commercial"
              >
                <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                  <h2 id="comercial" className="text-sm font-semibold">
                    Comercial
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {COMMERCIAL_SCREEN_MESSAGES.settings.settingsLinkHint}
                  </p>
                </header>
                <div className="p-4">
                  <LinkButton
                    href={COMMERCIAL_ROUTES.settings}
                    variant="secondary"
                    prefetch={false}
                  >
                    {COMMERCIAL_SCREEN_MESSAGES.settings.settingsLink}
                  </LinkButton>
                </div>
              </section>
            )}

            {/* Financeiro (ESPEC-FASES-2-4, H.7 e A.18; passo F4-10): contas, categorias, Pix,
                imposto e lembretes ficam em /painel/financeiro/configuracoes. */}
            {financeAccess(ctx).canViewAll && (
              <section className="card" aria-labelledby="financeiro" data-testid="settings-finance">
                <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                  <h2 id="financeiro" className="text-sm font-semibold">
                    Financeiro
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Contas, categorias, chave Pix, imposto e lembretes de cobrança.
                  </p>
                </header>
                <div className="p-4">
                  <LinkButton href={FINANCE_ROUTES.settings} variant="secondary" prefetch={false}>
                    Abrir configurações do financeiro
                  </LinkButton>
                </div>
              </section>
            )}

            <section className="card" aria-labelledby="usuarios">
              <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 id="usuarios" className="text-sm font-semibold">
                  Usuários da agência
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Desativar bloqueia o acesso sem apagar histórico.
                </p>
              </header>
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {agencyUsers.map((member) => (
                  <li
                    key={member.ulid}
                    className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    data-testid="agency-user"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {member.name}
                        {member.isSelf && (
                          <span className="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400">
                            (você)
                          </span>
                        )}
                      </p>
                      {/* E-mail (e nome do cliente no convite) sem espaço: quebra em qualquer ponto. */}
                      <p className="text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
                        {member.email} · {member.roleLabel}
                      </p>
                      {/* Módulos (ESPEC-FASE-5, P.5): "Todos os módulos" ou "4 de 12 módulos". */}
                      <p
                        className="text-xs text-slate-600 dark:text-slate-300"
                        data-testid="agency-user-modules"
                      >
                        {member.modulesSummary}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Badge classes={member.isActive ? ACTIVE_BADGE : NEUTRAL_BADGE}>
                        {member.isActive ? 'Ativo' : 'Desativado'}
                      </Badge>
                      {member.roleOptions.length > 0 && (
                        <RoleForm
                          action={mudarPapel.bind(null, member.ulid)}
                          roles={member.roleOptions}
                          current={member.role}
                          personName={member.name}
                        />
                      )}
                      {member.accessHref !== null && (
                        <LinkButton
                          href={member.accessHref}
                          variant="secondary"
                          className="px-3 py-1.5 text-xs"
                          aria-label={`Editar acesso de ${member.name}`}
                          prefetch={false}
                        >
                          Editar acesso
                        </LinkButton>
                      )}
                      {member.canToggle &&
                        (member.isActive ? (
                          <ActionButton
                            action={alternarUsuario.bind(null, member.ulid, false)}
                            confirm={`Desativar ${member.name}? A pessoa perde o acesso imediatamente.`}
                            confirmLabel="Desativar"
                          >
                            Desativar
                          </ActionButton>
                        ) : (
                          <ActionButton action={alternarUsuario.bind(null, member.ulid, true)}>
                            Ativar
                          </ActionButton>
                        ))}
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <section className="card" aria-labelledby="convites">
              <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 id="convites" className="text-sm font-semibold">
                  Convites pendentes
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Registro público é desabilitado: toda pessoa entra por convite.
                </p>
              </header>
              {invite.canInvite && (
                <div className="border-b border-slate-100 p-4 dark:border-slate-800">
                  <InviteForm
                    action={convidarEquipe}
                    roles={invite.roles}
                    defaultRole={invite.defaultRole}
                    modules={invite.modules}
                  />
                  <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                    Para convidar quem aprova pelo cliente, abra a página do cliente em Clientes.
                  </p>
                </div>
              )}
              {invitations.length === 0 ? (
                <EmptyState title="Nenhum convite pendente">
                  Preencha o e-mail e o papel acima para convidar alguém da equipe. O link chega por
                  e-mail e vale por 7 dias.
                </EmptyState>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {invitations.map((invitation) => (
                    <li
                      key={invitation.ulid}
                      className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                      data-testid="pending-invitation"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">
                          {invitation.name ?? invitation.email}
                        </p>
                        <p className="text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
                          {invitation.email} · {invitation.roleLabel}
                          {invitation.clientName !== null ? ` · ${invitation.clientName}` : ''} ·
                          expira {invitation.expiresOn}
                        </p>
                        {invitation.modulesSummary !== null && (
                          <p className="text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                            {MODULES_TEXT.invitePendingAccess(invitation.modulesSummary)}
                          </p>
                        )}
                      </div>
                      {invitation.canRevoke && (
                        <div className="flex gap-2">
                          <ActionButton
                            action={reenviarConvite.bind(null, invitation.ulid)}
                            pendingLabel="Reenviando…"
                          >
                            Reenviar
                          </ActionButton>
                          <ActionButton
                            action={cancelarConvite.bind(null, invitation.ulid)}
                            confirm={`Cancelar o convite de ${invitation.email}?`}
                            confirmLabel="Cancelar convite"
                          >
                            Cancelar
                          </ActionButton>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </PageFeedbackProvider>
      </div>
    </>
  );
}
