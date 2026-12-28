import type { Metadata } from 'next';
import NextLink from 'next/link';
import type { ReactNode } from 'react';
import { PageHeader } from '@/components/layout/page-header';
import { PushToggle } from '@/components/notifications/push-toggle';
import { LinkButton } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Badge, Card, EmptyState, Stat } from '@/components/ui/display';
import {
  type CommercialDashboardBlock,
  loadCommercialDashboardBlock,
} from '@/server/modules/commercial/queries/dashboard';
import { getAgencyDashboard } from '@/server/modules/dashboard/queries';
import {
  type FinanceDashboardBlock,
  loadFinanceDashboardBlock,
} from '@/server/modules/finance/dashboard';
import {
  type GalleryDashboardItem,
  loadGalleryDashboardBlock,
} from '@/server/modules/galleries/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import type { DashboardPostRow } from '@/shared/dashboard-view';
import { FINANCE_SCREEN_TEXT } from '@/shared/finance-screens';
import {
  COMMERCIAL_DASHBOARD_TEXT,
  dashboardGroupHeading,
} from '@/shared/rules/commercial/dashboard';
import { DASHBOARD_MESSAGES } from '@/shared/rules/dashboard';
import { MODULE_MESSAGES } from '@/shared/rules/modules';

export const metadata: Metadata = { title: 'Painel' };

/**
 * `/painel` — painel inicial da agência (TELAS-112 a TELAS-117,
 * CLIENTES-159 a CLIENTES-164): os quatro indicadores, "Travado com o
 * cliente", "Publicações com falha", "Contas que vão parar de publicar" (no modo
 * organizador, com a publicação automática desligada, "Para publicar hoje" e "Atrasados" no lugar
 * desses dois; ARQUITETURA §34),
 * "Minhas tarefas", "Próximas publicações" e "Volume publicado no mês", mais
 * os atalhos. Como no Laravel, não chama policy (AUTH-318, TELAS-419): toda
 * consulta passa pelo escopo do usuário (`getAgencyDashboard`). Sem cliente
 * nenhum, só o aviso com o próximo passo, sem indicadores zerados (não há
 * dado para contar; a mesma decisão do portal, TELAS-404). Texto do usuário
 * (legenda, nome do cliente, erro, título da tarefa, conta) quebra em
 * qualquer ponto: a 390 px a página não ganha rolagem lateral. Disposição do
 * Blade (TELAS-117): as quatro seções do Laravel numa grade de 2 colunas a
 * partir de 1024 px e "Volume publicado no mês" em largura inteira abaixo
 * dela; "Próximas publicações" (acréscimo) também em largura inteira, entre
 * as duas. A linha de "Publicações com falha" é a do Blade: legenda e erro
 * (TELAS-114, CLIENTES-161).
 *
 * Módulos (ESPEC-FASE-5, P-D6 e P.5): os blocos de posts só com Calendário e posts, "Minhas tarefas"
 * só com Tarefas; galerias, comercial e financeiro cortam pelas próprias policies. Sem nenhum bloco,
 * o aviso diz quais áreas abrir pelo menu; sem nenhum módulo, a quem pedir.
 */
export default async function DashboardPage() {
  const ctx = await requireAgencyContext();
  const [dashboard, galleries, commercial, finance] = await Promise.all([
    getAgencyDashboard(ctx),
    loadGalleryDashboardBlock(ctx),
    loadCommercialDashboardBlock(ctx),
    loadFinanceDashboardBlock(ctx),
  ]);

  const noBlocks =
    !dashboard.showsPosts &&
    !dashboard.showsTasks &&
    galleries === null &&
    commercial === null &&
    finance === null;

  return (
    <>
      <PageHeader title={DASHBOARD_MESSAGES.title} subtitle={DASHBOARD_MESSAGES.subtitle} />

      {dashboard.shortcuts.length > 0 && (
        <nav
          aria-label={DASHBOARD_MESSAGES.shortcutsLabel}
          className="mt-4 flex flex-wrap gap-2 lg:mt-6"
          data-testid="dashboard-shortcuts"
        >
          {dashboard.shortcuts.map((shortcut) => (
            <LinkButton
              key={shortcut.href}
              href={shortcut.href}
              prefetch={false}
              variant={shortcut.primary ? 'primary' : 'secondary'}
              className="px-3 py-1.5 text-sm"
            >
              {shortcut.label}
            </LinkButton>
          ))}
        </nav>
      )}

      {dashboard.areaLabels.length === 0 ? (
        <Card className="mt-4" data-testid="dashboard-no-modules">
          <EmptyState title={MODULE_MESSAGES.dashboardNoModulesTitle}>
            {MODULE_MESSAGES.dashboardNoModules}
          </EmptyState>
        </Card>
      ) : !dashboard.hasClients ? (
        <Card className="mt-4" data-testid="dashboard-no-client">
          {dashboard.seesEveryClient ? (
            <EmptyState
              title={DASHBOARD_MESSAGES.noClientsAgency}
              action={
                dashboard.clientsHref === null
                  ? undefined
                  : { label: 'Ir para Clientes', href: dashboard.clientsHref }
              }
            >
              {DASHBOARD_MESSAGES.noClientsAgencyHint}
            </EmptyState>
          ) : (
            <EmptyState title={DASHBOARD_MESSAGES.noClientsMember}>
              {DASHBOARD_MESSAGES.noClientsMemberHint}
            </EmptyState>
          )}
        </Card>
      ) : (
        <>
          {noBlocks && (
            <Card className="mt-4" data-testid="dashboard-no-blocks">
              <EmptyState title={MODULE_MESSAGES.dashboardNoBlocksTitle}>
                {MODULE_MESSAGES.dashboardNoBlocks(dashboard.areaLabels)}
              </EmptyState>
            </Card>
          )}
          {dashboard.showsPosts && (
            <div
              className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"
              data-testid="dashboard-stats"
            >
              {dashboard.stats.map((stat) =>
                stat.href === null ? (
                  <Stat
                    key={stat.label}
                    label={stat.label}
                    value={stat.value}
                    hint={stat.hint}
                    tone={stat.tone}
                    className="min-w-0 [overflow-wrap:anywhere]"
                  />
                ) : (
                  <NextLink
                    key={stat.label}
                    href={stat.href}
                    prefetch={false}
                    className="block min-w-0 rounded-xl [overflow-wrap:anywhere] hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                  >
                    <Stat label={stat.label} value={stat.value} hint={stat.hint} tone={stat.tone} />
                  </NextLink>
                ),
              )}
            </div>
          )}

          {!noBlocks && (
            <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
              {dashboard.showsPosts && (
                <DashboardSection
                  id="travado"
                  title={DASHBOARD_MESSAGES.stuckTitle}
                  testId="dashboard-stuck"
                  empty={
                    dashboard.stuck.length === 0 && (
                      <EmptyState title={DASHBOARD_MESSAGES.stuckEmpty}>
                        {DASHBOARD_MESSAGES.stuckEmptyHint}
                      </EmptyState>
                    )
                  }
                >
                  {dashboard.stuck.map((post) => (
                    <PostLine key={post.ulid} post={post} />
                  ))}
                </DashboardSection>
              )}

              {!dashboard.showsPosts ? null : dashboard.mode === 'automatic' ? (
                <>
                  <DashboardSection
                    id="falhas"
                    title={DASHBOARD_MESSAGES.failedTitle}
                    testId="dashboard-failed"
                    empty={
                      dashboard.failed.length === 0 && (
                        <EmptyState title={DASHBOARD_MESSAGES.failedEmpty}>
                          {DASHBOARD_MESSAGES.failedEmptyHint}
                        </EmptyState>
                      )
                    }
                  >
                    {dashboard.failed.map((post) => (
                      <li key={post.ulid} className={ROW_BORDER}>
                        <NextLink href={post.href} prefetch={false} className={ROW_LINK}>
                          <span className="block min-w-0">
                            <span className="block text-sm font-medium">{post.caption}</span>
                            <span className="block text-xs text-rose-700 dark:text-rose-400">
                              {post.error}
                            </span>
                          </span>
                        </NextLink>
                      </li>
                    ))}
                  </DashboardSection>

                  <DashboardSection
                    id="tokens"
                    title={DASHBOARD_MESSAGES.tokensTitle}
                    testId="dashboard-tokens"
                    empty={
                      dashboard.expiringAccounts.length === 0 && (
                        <EmptyState title={DASHBOARD_MESSAGES.tokensEmpty}>
                          {DASHBOARD_MESSAGES.tokensEmptyHint}
                        </EmptyState>
                      )
                    }
                  >
                    {dashboard.expiringAccounts.map((account) => (
                      <li
                        key={account.ulid}
                        className={cn(
                          ROW_BORDER,
                          'flex min-w-0 items-center justify-between gap-3 px-4 py-3',
                        )}
                      >
                        <span className="block min-w-0 [overflow-wrap:anywhere]">
                          <span className="block text-sm font-medium">{account.handle}</span>
                          <span className="block text-xs text-slate-600 dark:text-slate-400">
                            {account.clientName}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs font-medium text-amber-700 dark:text-amber-400">
                          {account.expiryLabel}
                        </span>
                      </li>
                    ))}
                  </DashboardSection>
                </>
              ) : (
                <>
                  <DashboardSection
                    id="para-publicar-hoje"
                    title={DASHBOARD_MESSAGES.todayTitle}
                    testId="dashboard-today"
                    empty={
                      dashboard.today.length === 0 && (
                        <EmptyState title={DASHBOARD_MESSAGES.todayEmpty}>
                          {DASHBOARD_MESSAGES.todayEmptyHint}
                        </EmptyState>
                      )
                    }
                  >
                    {dashboard.today.map((post) => (
                      <PostLine key={post.ulid} post={post} />
                    ))}
                  </DashboardSection>

                  <DashboardSection
                    id="atrasados"
                    title={DASHBOARD_MESSAGES.overdueTitle}
                    testId="dashboard-overdue"
                    empty={
                      dashboard.overdue.length === 0 && (
                        <EmptyState title={DASHBOARD_MESSAGES.overdueEmpty}>
                          {DASHBOARD_MESSAGES.overdueEmptyHint}
                        </EmptyState>
                      )
                    }
                  >
                    {dashboard.overdue.map((post) => (
                      <PostLine key={post.ulid} post={post} />
                    ))}
                  </DashboardSection>
                </>
              )}

              {galleries !== null && (
                <DashboardSection
                  id="galerias-acao"
                  title="Galerias pedindo ação"
                  subtitle="Escolhas para entregar, galerias paradas e prazos perto do fim"
                  testId="dashboard-galleries"
                  empty={
                    galleries.empty && (
                      <EmptyState
                        title="Nenhuma galeria pedindo ação hoje."
                        action={{ label: 'Ver galerias', href: galleries.listHref }}
                      >
                        Quando um cliente enviar a escolha, uma galeria ficar 7 dias sem atividade
                        ou um prazo de escolha estiver nos próximos 3 dias, ela aparece aqui.
                      </EmptyState>
                    )
                  }
                >
                  <GalleryGroup
                    title="Escolha recebida: falta entregar"
                    items={galleries.toDeliver}
                  />
                  <GalleryGroup title="Paradas há 7 dias ou mais" items={galleries.stalled} />
                  <GalleryGroup
                    title="Prazo de escolha nos próximos 3 dias"
                    items={galleries.dueSoon}
                  />
                </DashboardSection>
              )}

              {commercial !== null && <CommercialSection block={commercial} />}

              {finance !== null && <FinanceSection block={finance} />}

              {dashboard.showsTasks && (
                <DashboardSection
                  id="minhas-tarefas"
                  title={DASHBOARD_MESSAGES.tasksTitle}
                  testId="dashboard-tasks"
                  empty={
                    dashboard.myTasks.length === 0 && (
                      <EmptyState title={DASHBOARD_MESSAGES.tasksEmpty}>
                        {DASHBOARD_MESSAGES.tasksEmptyHint}
                      </EmptyState>
                    )
                  }
                >
                  {dashboard.myTasks.map((task) => {
                    const content = (
                      <>
                        <span className="block min-w-0 [overflow-wrap:anywhere]">
                          <span className="block text-sm font-medium">{task.title}</span>
                          <span className="block text-xs text-slate-600 dark:text-slate-400">
                            {task.clientName}
                          </span>
                        </span>
                        <span
                          className={cn(
                            'shrink-0 text-xs',
                            task.overdue
                              ? 'font-semibold text-rose-700 dark:text-rose-400'
                              : 'text-slate-600 dark:text-slate-400',
                          )}
                        >
                          {task.dueLabel}
                        </span>
                      </>
                    );
                    return (
                      <li key={task.ulid} className={ROW_BORDER}>
                        {task.href === null ? (
                          <div className="flex min-w-0 items-center justify-between gap-3 px-4 py-3">
                            {content}
                          </div>
                        ) : (
                          <NextLink
                            href={task.href}
                            prefetch={false}
                            className={cn(ROW_LINK, 'flex items-center justify-between gap-3')}
                          >
                            {content}
                          </NextLink>
                        )}
                      </li>
                    );
                  })}
                </DashboardSection>
              )}
            </div>
          )}

          {/* Como no Blade, "Volume publicado no mês" é um cartão de largura inteira abaixo da
              grade de 2 colunas; "Próximas publicações" (acréscimo do webapp, seção 23) também
              fica abaixo dela, em largura inteira, antes do volume. */}
          {dashboard.showsPosts && (
            <div className="mt-4 space-y-4">
              <DashboardSection
                id="proximas"
                title={DASHBOARD_MESSAGES.upcomingTitle}
                testId="dashboard-upcoming"
                empty={
                  dashboard.upcoming.length === 0 && (
                    <EmptyState title={DASHBOARD_MESSAGES.upcomingEmpty}>
                      {DASHBOARD_MESSAGES.upcomingEmptyHint}
                    </EmptyState>
                  )
                }
              >
                {dashboard.upcoming.map((post) => (
                  <PostLine key={post.ulid} post={post} />
                ))}
              </DashboardSection>

              <DashboardSection
                id="volume"
                title={DASHBOARD_MESSAGES.volumeTitle}
                subtitle={dashboard.monthLabel}
                testId="dashboard-volume"
              >
                {dashboard.volume.map((row) => (
                  <li
                    key={row.clientUlid}
                    className={cn(
                      ROW_BORDER,
                      'flex min-w-0 items-center justify-between gap-3 px-4 py-2.5',
                    )}
                  >
                    <div className="min-w-0">
                      {row.href === null ? (
                        <span className="block text-sm font-medium [overflow-wrap:anywhere]">
                          {row.clientName}
                        </span>
                      ) : (
                        <NextLink
                          href={row.href}
                          prefetch={false}
                          className="text-sm font-medium [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-brand-600"
                        >
                          {row.clientName}
                        </NextLink>
                      )}
                      {row.monthLabel !== null && (
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          {DASHBOARD_MESSAGES.volumeClientMonth(row.monthLabel)}
                        </p>
                      )}
                    </div>
                    <span className="shrink-0 text-sm tabular-nums text-slate-700 dark:text-slate-300">
                      {row.published}
                    </span>
                  </li>
                ))}
              </DashboardSection>
            </div>
          )}

          {dashboard.push !== null && (
            <PushToggle publicKey={dashboard.push.publicKey} area="agency" className="mt-4" />
          )}
        </>
      )}
    </>
  );
}

const ROW_BORDER = 'border-b border-slate-100 last:border-0 dark:border-slate-800';
const ROW_LINK =
  'block min-w-0 px-4 py-3 [overflow-wrap:anywhere] hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 dark:hover:bg-slate-800/50';

function DashboardSection({
  id,
  title,
  subtitle,
  testId,
  empty,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  testId: string;
  /** Estado vazio (com o próximo passo) no lugar da lista. */
  empty?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card min-w-0" aria-labelledby={id} data-testid={testId}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id={id} className="text-sm font-semibold">
          {title}
        </h2>
        {subtitle !== undefined && (
          <p className="text-xs text-slate-600 dark:text-slate-400">{subtitle}</p>
        )}
      </header>
      {empty ? empty : <ul>{children}</ul>}
    </section>
  );
}

/** Um grupo do bloco "Galerias pedindo ação" (sem itens, nada aparece). */
function GalleryGroup({ title, items }: { title: string; items: GalleryDashboardItem[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <li className={ROW_BORDER}>
      <p className="px-4 pt-3 text-xs font-semibold tracking-wide text-slate-600 uppercase dark:text-slate-400">
        {title}
      </p>
      <ul>
        {items.map((item) => (
          <li key={item.ulid}>
            <NextLink
              href={item.href}
              prefetch={false}
              className={cn(ROW_LINK, 'flex items-start justify-between gap-3')}
            >
              <span className="block min-w-0 [overflow-wrap:anywhere]">
                <span className="block text-sm font-medium">{item.title}</span>
                <span className="block text-xs text-slate-600 dark:text-slate-400">
                  {item.clientName}
                </span>
              </span>
              <span className="shrink-0 text-right text-xs text-slate-600 dark:text-slate-400">
                {item.detail}
              </span>
            </NextLink>
          </li>
        ))}
      </ul>
    </li>
  );
}

/**
 * Bloco "Comercial" (ESPEC A.18, passo C12): só aparece com algo pedindo ação (sem estado vazio).
 * Cada grupo diz a contagem no título e leva ao filtro do hub quando há mais que os mostrados.
 */
function CommercialSection({ block }: { block: CommercialDashboardBlock }) {
  return (
    <DashboardSection
      id="comercial-acao"
      title={COMMERCIAL_DASHBOARD_TEXT.title}
      subtitle={COMMERCIAL_DASHBOARD_TEXT.subtitle}
      testId="dashboard-commercial"
    >
      {block.groups.map((group) => (
        <li
          key={group.key}
          className={ROW_BORDER}
          data-testid={`dashboard-commercial-${group.key}`}
        >
          <p className="px-4 pt-3 text-xs font-semibold tracking-wide text-slate-600 uppercase dark:text-slate-400">
            {dashboardGroupHeading(group.key, group.total)}
          </p>
          <ul>
            {group.items.map((item) => (
              <li key={item.ulid}>
                <NextLink
                  href={item.href}
                  prefetch={false}
                  className={cn(ROW_LINK, 'flex items-start justify-between gap-3')}
                >
                  <span className="block min-w-0 [overflow-wrap:anywhere]">
                    <span className="block text-sm font-medium">{item.title}</span>
                    <span className="block text-xs text-slate-600 dark:text-slate-400">
                      {item.meta}
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-xs text-slate-600 dark:text-slate-400">
                    {item.detail}
                  </span>
                </NextLink>
              </li>
            ))}
          </ul>
          {group.moreHref !== null && (
            <NextLink
              href={group.moreHref}
              prefetch={false}
              className="block px-4 pb-3 text-xs font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brand-600"
            >
              {COMMERCIAL_DASHBOARD_TEXT.seeAll(group.total)}
            </NextLink>
          )}
        </li>
      ))}
    </DashboardSection>
  );
}

const FINANCE_GROUP_TITLES: Readonly<
  Record<FinanceDashboardBlock['groups'][number]['key'], string>
> = Object.freeze({
  'due-today': FINANCE_SCREEN_TEXT.dashboardDueToday,
  overdue: FINANCE_SCREEN_TEXT.dashboardOverdue,
});

/**
 * Bloco "Financeiro hoje" (ESPEC A.18, passo F4-11): só `finance.view` e só com algo vencendo hoje
 * ou vencido (sem estado vazio). "Vencidos"/"Cobranças vencidas", nunca "Atrasados" (é dos posts).
 */
function FinanceSection({ block }: { block: FinanceDashboardBlock }) {
  return (
    <DashboardSection
      id="financeiro-hoje"
      title={FINANCE_SCREEN_TEXT.dashboardTitle}
      subtitle={FINANCE_SCREEN_TEXT.dashboardSubtitle}
      testId="dashboard-finance"
    >
      {block.groups.map((group) => (
        <li key={group.key} className={ROW_BORDER} data-testid={`dashboard-finance-${group.key}`}>
          <p className="px-4 pt-3 text-xs font-semibold tracking-wide text-slate-600 uppercase dark:text-slate-400">
            {FINANCE_GROUP_TITLES[group.key]} ({group.total})
          </p>
          <ul>
            {group.items.map((item) => (
              <li key={item.ulid}>
                <NextLink
                  href={item.href}
                  prefetch={false}
                  className={cn(ROW_LINK, 'flex items-start justify-between gap-3')}
                >
                  <span className="block min-w-0 [overflow-wrap:anywhere]">
                    <span className="block text-sm font-medium">{item.title}</span>
                    <span className="block text-xs text-slate-600 dark:text-slate-400">
                      {item.meta}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'shrink-0 text-right text-xs tabular-nums',
                      group.key === 'overdue'
                        ? 'font-medium text-brand-700 dark:text-brand-300'
                        : 'text-slate-600 dark:text-slate-400',
                    )}
                  >
                    {item.detail}
                  </span>
                </NextLink>
              </li>
            ))}
          </ul>
          {group.moreHref !== null && (
            <NextLink
              href={group.moreHref}
              prefetch={false}
              className="block px-4 pb-3 text-xs font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brand-600"
            >
              {FINANCE_SCREEN_TEXT.dashboardSeeAll(group.total)}
            </NextLink>
          )}
        </li>
      ))}
    </DashboardSection>
  );
}

function PostLine({ post }: { post: DashboardPostRow }) {
  return (
    <li className={ROW_BORDER}>
      <NextLink
        href={post.href}
        prefetch={false}
        className={cn(ROW_LINK, 'flex items-start justify-between gap-3')}
      >
        <span className="block min-w-0">
          <span className="block text-sm font-medium">{post.caption}</span>
          <span className="block text-xs text-slate-600 dark:text-slate-400">{post.metaLine}</span>
          {post.deadline !== null && (
            <span
              className={cn(
                'block text-xs',
                post.deadline.overdue
                  ? 'font-semibold text-rose-700 dark:text-rose-400'
                  : 'text-slate-600 dark:text-slate-400',
              )}
            >
              {post.deadline.text}
            </span>
          )}
        </span>
        <Badge classes={post.statusClasses} className="shrink-0">
          {post.statusLabel}
        </Badge>
      </NextLink>
    </li>
  );
}
