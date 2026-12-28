import type { Metadata } from 'next';
import Link from 'next/link';
import { salvarContatoDeCobranca } from '@/app/_actions/finance';
import {
  cancelarConvite,
  convidar,
  darAcesso,
  mudarPapel,
  reenviarConvite,
  removerAcesso,
} from '@/app/_actions/users';
import { ApprovalPeopleSection } from '@/components/clients/approval-people-section';
import { ClientDataSection } from '@/components/clients/client-data-section';
import { ClientCommercialSection } from '@/components/commercial/client-section';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { ClientFinanceSection } from '@/components/finance/client-finance-section';
import { GalleryCard } from '@/components/galleries/admin/gallery-card';
import { CloudConnectionsSection } from '@/components/integrations/cloud-connections-section';
import { InstagramAccountsSection } from '@/components/integrations/instagram-accounts-section';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { Badge, EmptyState, NEUTRAL_BADGE } from '@/components/ui/display';
import { InviteForm } from '@/components/users/invite-form';
import { LinkMemberForm } from '@/components/users/link-member-form';
import { RoleForm } from '@/components/users/role-form';
import { formatCalendarDate } from '@/server/lib/dates';
import { instagramEnabled } from '@/server/lib/features';
import { FLASH_PARAM, takeFlash } from '@/server/lib/flash';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { getApprovalPeopleSection } from '@/server/modules/approvals/queries';
import { loadClientDetailPage } from '@/server/modules/clients/queries';
import { getClientCloudSection } from '@/server/modules/cloud/queries';
import { clientCommercialSection } from '@/server/modules/commercial/queries/client-section';
import { loadClientFinanceSection } from '@/server/modules/finance/pages';
import { loadClientGalleriesSection } from '@/server/modules/galleries/pages';
import { getClientInstagramSection } from '@/server/modules/instagram/queries';
import { retainedFinanceForErase, signedContractsForErase } from '@/server/modules/lgpd/queries';
import { getClientRecentPosts } from '@/server/modules/posts/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { clientInitial } from '@/server/modules/shell/queries';
import { getClientPeople } from '@/server/modules/users/queries';
import { MESSAGES as USER_MESSAGES } from '@/server/modules/users/rules';
import { ClientStatus } from '@/shared/enums/client-status';
import { CLIENT_ROUTES, panelErrorText, panelNoticeText } from '@/shared/panel-notices';
import { POST_ROUTES } from '@/shared/posts-view';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import { autoPublishOnApprovalLabels } from '@/shared/rules/instagram-mode';

type Params = { params: Promise<{ ulid: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  // No 403, o título da página de acesso negado (não o do not-found raiz).
  return titleOrHttpInterrupt(
    () => loadClientDetailPage(ctx, ulid),
    (detail) => detail.name,
  );
}

const INACTIVE_BADGE = NEUTRAL_BADGE;

function YesNo({ value }: { value: boolean }) {
  return <>{value ? 'Sim' : 'Não'}</>;
}

/**
 * `/painel/clientes/<ulid>` (CLIENTES-022, CLIENTES-138 a CLIENTES-149,
 * TELAS-120 a TELAS-125): `view` no cliente (403 para cliente alheio).
 * "Dados do cliente (LGPD)" (exportar o .zip e excluir de vez, seção 30) aparece para quem pode
 * editar o cliente; a exclusão, só para quem pode excluí-lo (o proprietário).
 * "Contas conectadas" (Instagram, seção 24) e "Arquivos na nuvem" (Google Drive e
 * OneDrive, seção 26) são blocos reais desde a Fase C, com o retorno do OAuth no
 * alerta do topo (`?retorno=`); com a publicação automática desligada (Fase 1, §34), só
 * "Arquivos na nuvem", na largura toda. "Últimos posts" (CLIENTES-145, TELAS-123): os
 * 10 últimos por data decrescente, os sem data por último, com "Novo post".
 */
export default async function ClientPage({
  params,
  searchParams,
}: Params & { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  const detail = await withPageErrors(() => loadClientDetailPage(ctx, ulid));
  const people = await withPageErrors(() => getClientPeople(ctx, ulid));
  // Pessoas da aprovação (ESPEC-FASE-5, trilha A1): quem decide, revisa ou acompanha.
  const approvalPeople = await withPageErrors(() => getApprovalPeopleSection(ctx, ulid));
  const recent = await withPageErrors(() => getClientRecentPosts(ctx, ulid));
  // Publicação automática desligada (Fase 1, ARQUITETURA §34): sem a seção do Instagram (nem a
  // consulta dela); Google Drive e OneDrive continuam.
  const showInstagram = instagramEnabled();
  const instagram = showInstagram
    ? await withPageErrors(() => getClientInstagramSection(ctx, ulid))
    : null;
  const cloud = await withPageErrors(() => getClientCloudSection(ctx, ulid));
  const galleries = await withPageErrors(() => loadClientGalleriesSection(ctx, ulid));
  const commercial = await withPageErrors(() => clientCommercialSection(ctx, ulid));
  // Financeiro (Fase 4, ESPEC-FASES-2-4 H.7; passo F4-11): a seção some para quem não vê o a receber.
  const finance = await withPageErrors(() => loadClientFinanceSection(ctx, ulid));
  // Tela LGPD (Fase 3, C-D6): contratos assinados pedem aviso e caixa antes de excluir.
  const signedContracts = detail.permissions.delete
    ? await withPageErrors(() => signedContractsForErase(ctx, ulid))
    : 0;
  // Tela LGPD (Fase 4, H.9): recebimentos e notas ficam guardados sem o nome (retenção fiscal).
  const retainedFinance = detail.permissions.delete
    ? await withPageErrors(() => retainedFinanceForErase(ctx, ulid))
    : false;
  const query = await searchParams;
  // Retorno do OAuth (Instagram e nuvem): aviso de leitura única do usuário (`?retorno=`, seção 24).
  const flash = ctx.user === null ? null : await takeFlash(ctx.user.id, query[FLASH_PARAM]);
  const notice = flash?.tone === 'success' ? flash.message : panelNoticeText(query.aviso);
  const errorNotice = flash?.tone === 'error' ? flash.message : panelErrorText(query.erro);
  const { approval } = detail;

  return (
    <>
      <BackLink href={CLIENT_ROUTES.list}>Clientes</BackLink>
      <PageHeader
        titleOnMobile
        title={detail.name}
        subtitle={detail.legalName || 'Perfil do cliente'}
        actions={
          detail.permissions.update ? (
            <LinkButton href={CLIENT_ROUTES.edit(detail.ulid)} variant="secondary">
              Editar cliente
            </LinkButton>
          ) : undefined
        }
      />
      <div className="mt-4 lg:mt-6">
        <PageFeedbackProvider initial={notice} initialError={errorNotice}>
          {/* grid-cols-1 (minmax(0, 1fr)) também no celular: sem trilha definida, a
              coluna implícita crescia até o min-content do maior texto (um nome
              com truncate, um e-mail longo) e alargava todos os cartões. Textos com
              dado do usuário quebram em qualquer ponto ([overflow-wrap:anywhere]). */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <section className="card p-4 lg:col-span-1" aria-labelledby="aprovacao">
              <div className="flex items-center justify-between gap-2">
                <h2 id="aprovacao" className="text-sm font-semibold">
                  Configuração de aprovação
                </h2>
                {detail.permissions.editSettings && (
                  <LinkButton
                    href={`${CLIENT_ROUTES.edit(detail.ulid)}#aprovacao`}
                    variant="secondary"
                    className="shrink-0 whitespace-nowrap px-3 py-1.5 text-xs"
                  >
                    Editar configuração
                  </LinkButton>
                )}
              </div>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Aprovação obrigatória</dt>
                  <dd>
                    <YesNo value={approval.approvalRequired} />
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Revisão interna antes</dt>
                  <dd>
                    <YesNo value={approval.internalReviewRequired} />
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Prazo de decisão</dt>
                  <dd>{approval.approvalDeadlineHours} h</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">
                    {autoPublishOnApprovalLabels(showInstagram).short}
                  </dt>
                  <dd>
                    <YesNo value={approval.autoPublishOnApproval} />
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Fuso de exibição</dt>
                  <dd>{detail.timezone}</dd>
                </div>
              </dl>
              {/* "Aprovadores mínimos" saiu (ESPEC-FASE-5, A-D5): a primeira decisão vale. */}
              <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">
                {APPROVAL_ROLE_MESSAGES.anyDeciderApproves}
              </p>
              {!approval.configured && (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                  Ainda sem configuração salva: os posts novos deste cliente pedem aprovação com
                  prazo de 48 h.
                  {detail.permissions.editSettings
                    ? ' Use "Editar configuração" para ajustar.'
                    : ' Peça a um gestor de contas para ajustar.'}
                </p>
              )}
              {approval.brandGuidelines !== null && (
                <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <h3 className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Diretrizes da marca
                  </h3>
                  <p className="mt-1 whitespace-pre-line text-sm [overflow-wrap:anywhere]">
                    {approval.brandGuidelines}
                  </p>
                </div>
              )}
            </section>

            <section className="card p-4 lg:col-span-2" aria-labelledby="dados">
              <h2 id="dados" className="text-sm font-semibold">
                Dados do cliente
              </h2>
              <div className="mt-3 flex items-start gap-4">
                {detail.logoUrl === null ? (
                  <span
                    aria-hidden="true"
                    className="flex size-14 shrink-0 items-center justify-center rounded-lg text-lg font-semibold text-white"
                    style={{ backgroundColor: detail.primaryColor ?? 'var(--color-brand-600)' }}
                  >
                    {clientInitial(detail.name)}
                  </span>
                ) : (
                  // biome-ignore lint/performance/noImgElement: imagem privada servida pela rota com a policy
                  <img
                    src={detail.logoUrl}
                    alt={`Logo de ${detail.name}`}
                    className="size-14 shrink-0 rounded-lg border border-slate-200 bg-white object-contain dark:border-slate-700"
                  />
                )}
                <dl className="grid min-w-0 flex-1 grid-cols-1 gap-x-6 gap-y-2 text-sm [overflow-wrap:anywhere] sm:grid-cols-2">
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Situação</dt>
                    <dd className="mt-0.5">
                      <Badge classes={ClientStatus.badgeClasses(detail.status)}>
                        {ClientStatus.label(detail.status)}
                      </Badge>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">CNPJ ou CPF</dt>
                    <dd className="mt-0.5">{detail.document ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Início do contrato</dt>
                    <dd className="mt-0.5">{formatCalendarDate(detail.contractStart)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Cor</dt>
                    <dd className="mt-0.5 flex items-center gap-2">
                      {detail.primaryColor === null ? (
                        'a da agência'
                      ) : (
                        <>
                          <span
                            aria-hidden="true"
                            className="size-4 rounded border border-slate-300 dark:border-slate-600"
                            style={{ backgroundColor: detail.primaryColor }}
                          />
                          <span className="font-mono">{detail.primaryColor}</span>
                        </>
                      )}
                    </dd>
                  </div>
                  {detail.notes !== null && (
                    <div className="sm:col-span-2">
                      <dt className="text-slate-500 dark:text-slate-400">Observações</dt>
                      <dd className="mt-0.5 whitespace-pre-line">{detail.notes}</dd>
                    </div>
                  )}
                </dl>
              </div>
            </section>

            {instagram !== null && (
              <InstagramAccountsSection section={instagram} clientName={detail.name} />
            )}

            <CloudConnectionsSection
              section={cloud}
              wide={!showInstagram}
              automaticPublishing={showInstagram}
            />

            {recent.canView && (
              <section className="card min-w-0 lg:col-span-3" aria-labelledby="ultimos-posts">
                <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                  <h2 id="ultimos-posts" className="text-sm font-semibold">
                    Últimos posts
                  </h2>
                  {recent.canCreate && (
                    <LinkButton
                      href={POST_ROUTES.create(detail.ulid)}
                      className="shrink-0 whitespace-nowrap px-3 py-1.5 text-xs"
                    >
                      Novo post
                    </LinkButton>
                  )}
                </header>
                {recent.items.length === 0 ? (
                  <EmptyState title="Nenhum post ainda">
                    {recent.canCreate
                      ? 'Crie o primeiro post em "Novo post". Ele aparece aqui assim que for salvo.'
                      : 'Quando a equipe criar posts para este cliente, eles aparecem aqui.'}
                  </EmptyState>
                ) : (
                  <ul data-testid="recent-posts">
                    {recent.items.map((item) => (
                      <li
                        key={item.ulid}
                        className="border-b border-slate-100 last:border-0 dark:border-slate-800"
                      >
                        <Link
                          href={POST_ROUTES.show(item.ulid)}
                          className="flex min-w-0 items-start justify-between gap-3 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                        >
                          <span className="min-w-0">
                            <span className="block text-sm font-medium [overflow-wrap:anywhere]">
                              {item.captionLabel}
                            </span>
                            <span className="block text-xs text-slate-500 dark:text-slate-400">
                              {item.typeLabel} · {item.scheduledLabel}
                            </span>
                          </span>
                          <Badge classes={item.statusClasses} className="shrink-0">
                            {item.statusLabel}
                          </Badge>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {galleries !== null && (
              <section
                className="card min-w-0 lg:col-span-3"
                aria-labelledby="galerias"
                data-testid="client-galleries"
              >
                <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                  <h2 id="galerias" className="text-sm font-semibold">
                    Galerias
                  </h2>
                  <div className="flex shrink-0 items-center gap-2">
                    {galleries.rows.length > 0 && (
                      <Link
                        href={galleries.listHref}
                        className="text-xs font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
                      >
                        Ver todas
                      </Link>
                    )}
                    {galleries.createHref !== null && (
                      <LinkButton
                        href={galleries.createHref}
                        className="shrink-0 whitespace-nowrap px-3 py-1.5 text-xs"
                      >
                        Nova galeria
                      </LinkButton>
                    )}
                  </div>
                </header>
                {galleries.rows.length === 0 ? (
                  <EmptyState title="Nenhuma galeria ainda">
                    {galleries.createHref !== null
                      ? 'Crie a primeira em "Nova galeria" e envie as fotos da sessão. O cliente escolhe pelo link, com marca d\'água nas prévias.'
                      : 'Quando a equipe criar uma galeria para este cliente, ela aparece aqui.'}
                  </EmptyState>
                ) : (
                  <ul className="grid grid-cols-1 gap-3 p-4 lg:grid-cols-2">
                    {galleries.rows.map((row) => (
                      <li key={row.ulid} className="min-w-0">
                        <GalleryCard gallery={row} showClient={false} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* Comercial (ESPEC-FASES-2-4, G.6; passo C10a): orçamentos e contratos do cliente. */}
            {commercial !== null && <ClientCommercialSection data={commercial} />}

            {/* Financeiro (ESPEC-FASES-2-4, H.7; passo F4-11): a receber, fees e contato de cobrança. */}
            {finance !== null && (
              <ClientFinanceSection
                data={finance}
                saveContact={salvarContatoDeCobranca.bind(null, detail.ulid)}
              />
            )}

            {detail.permissions.update && (
              <ClientDataSection
                clientUlid={detail.ulid}
                clientName={detail.name}
                exportUrl={CLIENT_ROUTES.exportData(detail.ulid)}
                canDelete={detail.permissions.delete}
                canExport={detail.permissions.export}
                signedContracts={signedContracts}
                retainedFinance={retainedFinance}
              />
            )}

            <ApprovalPeopleSection section={approvalPeople} />

            <section className="card lg:col-span-3" aria-labelledby="pessoas">
              <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 id="pessoas" className="text-sm font-semibold">
                  Pessoas com acesso
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Quem enxerga este cliente. Proprietários e administradores da agência enxergam
                  todos os clientes sem aparecer aqui.
                </p>
              </header>
              {people.members.length === 0 ? (
                <EmptyState title="Ninguém vinculado a este cliente">
                  {people.invite.canInvite
                    ? 'Convide quem aprova os posts pelo formulário abaixo, ou dê acesso a alguém da equipe.'
                    : 'Peça a um administrador para dar acesso à equipe e convidar quem aprova os posts.'}
                </EmptyState>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {people.members.map((member) => (
                    <li
                      key={member.ulid}
                      className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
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
                        <p className="text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
                          {member.email} · {member.roleLabel}
                          {member.isPrimaryContact ? ' · contato principal' : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {!member.isActive && <Badge classes={INACTIVE_BADGE}>Desativado</Badge>}
                        {member.roleOptions.length > 0 && (
                          <RoleForm
                            action={mudarPapel.bind(null, member.ulid)}
                            roles={member.roleOptions}
                            current={member.role}
                            personName={member.name}
                          />
                        )}
                        {member.canUnlink && (
                          <ActionButton
                            action={removerAcesso.bind(null, detail.ulid, member.ulid)}
                            confirm={USER_MESSAGES.memberUnlinkConfirm(
                              member.name,
                              detail.name,
                              member.isAgency,
                            )}
                            confirmLabel="Remover acesso"
                          >
                            Remover acesso
                          </ActionButton>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {people.canManageTeam && people.linkable.length > 0 && (
                <div className="border-t border-slate-100 p-4 dark:border-slate-800">
                  <h3 className="mb-2 text-sm font-medium">Dar acesso a alguém da equipe</h3>
                  <LinkMemberForm
                    action={darAcesso.bind(null, detail.ulid)}
                    candidates={people.linkable}
                  />
                </div>
              )}

              {people.invite.canInvite && (
                <div className="border-t border-slate-100 p-4 dark:border-slate-800">
                  <h3 className="mb-2 text-sm font-medium">Convidar pessoa</h3>
                  <InviteForm
                    action={convidar}
                    roles={people.invite.roles}
                    defaultRole={people.invite.defaultRole}
                    clientUlid={detail.ulid}
                  />
                </div>
              )}

              <div className="border-t border-slate-100 dark:border-slate-800">
                <h3 className="px-4 pt-3 text-sm font-medium">Convites pendentes deste cliente</h3>
                {people.invitations.length === 0 ? (
                  <EmptyState title="Nenhum convite pendente">
                    {people.invite.canInvite
                      ? 'Convide pelo formulário acima: o link chega por e-mail e vale por 7 dias.'
                      : 'Quando alguém da agência convidar uma pessoa para este cliente, o convite aparece aqui até ser aceito.'}
                  </EmptyState>
                ) : (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {people.invitations.map((invitation) => (
                      <li
                        key={invitation.ulid}
                        className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {invitation.name ?? invitation.email}
                          </p>
                          <p className="text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
                            {invitation.email} · {invitation.roleLabel} · expira{' '}
                            {invitation.expiresOn}
                          </p>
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
              </div>
            </section>
          </div>
        </PageFeedbackProvider>
      </div>
    </>
  );
}
