import type { Metadata } from 'next';
import Link from 'next/link';
import { forbidden } from 'next/navigation';
import { ClientSelector } from '@/components/clients/client-selector';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { Badge, Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadCampaignsPage } from '@/server/modules/campaigns/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
import { CLIENT_ROUTES, panelNoticeText } from '@/shared/panel-notices';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    async () => {
      assertCanOpenAgencyArea(ctx, 'campaigns');
      return loadCampaignsPage(ctx, query);
    },
    () => 'Campanhas',
  );
}

/**
 * `/painel/campanhas` (tela do webapp: no Laravel campanhas só apareciam no
 * seletor do composer e no filtro do calendário, POSTS-113): `posts.view`
 * para ver (CampaignPolicy `viewAny`); "Nova campanha" e "Editar" com
 * `campaigns.manage`. Seletor de cliente com "Todos os clientes".
 */
export default async function CampaignsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'campaigns')) {
    forbidden();
  }
  const params = await searchParams;
  const page = await withPageErrors(() => loadCampaignsPage(ctx, params));
  const notice = panelNoticeText(params.aviso);
  const aggregated = page.client === null;

  return (
    <>
      <PageHeader
        title="Campanhas"
        subtitle={page.client?.name ?? 'Todos os clientes'}
        actions={
          <>
            <ClientSelector
              options={page.clientOptions}
              selectedUlid={page.client?.ulid ?? null}
              allowAll
            />
            {page.createHref !== null && (
              <LinkButton href={page.createHref} prefetch={false}>
                Nova campanha
              </LinkButton>
            )}
          </>
        }
      />
      <div className="mt-4 lg:mt-6">
        <PageFeedbackProvider initial={notice} consumeUrlNotice>
          {page.clientOptions.length === 0 ? (
            <Card data-testid="campaigns-no-client">
              {page.seesEveryClient ? (
                <EmptyState
                  title="Nenhum cliente cadastrado"
                  action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
                >
                  Cadastre o primeiro cliente em Clientes. As campanhas de cada cliente aparecem
                  aqui.
                </EmptyState>
              ) : (
                <EmptyState title="Nenhum cliente atribuído a você">
                  Peça a um administrador para vincular você a um cliente. As campanhas dos clientes
                  que você acompanha aparecem aqui.
                </EmptyState>
              )}
            </Card>
          ) : page.campaigns.length === 0 ? (
            <Card data-testid="campaigns-empty">
              <EmptyState
                title="Nenhuma campanha ainda"
                action={
                  page.createHref === null
                    ? undefined
                    : { label: 'Nova campanha', href: page.createHref }
                }
              >
                {page.createHref === null
                  ? 'Quando a agência criar uma campanha para este cliente, ela aparece aqui.'
                  : 'Crie uma campanha para agrupar os posts de um lançamento ou de uma data: ela aparece no composer e no filtro do calendário.'}
              </EmptyState>
            </Card>
          ) : (
            <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2" data-testid="campaign-list">
              {page.campaigns.map((campaign) => (
                <li
                  key={campaign.ulid}
                  data-campaign={campaign.ulid}
                  className="card flex min-w-0 gap-3 p-4"
                >
                  <span
                    aria-hidden="true"
                    className="mt-1 size-3 shrink-0 rounded-full"
                    style={{ backgroundColor: campaign.color }}
                  />
                  {/* Nome, objetivo e cliente são dado do usuário (até 255 sem espaço). */}
                  <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h2 className="min-w-0 text-sm font-semibold">{campaign.name}</h2>
                      <Badge classes={campaign.phaseClasses} className="shrink-0">
                        {campaign.phaseLabel}
                      </Badge>
                    </div>
                    {aggregated && (
                      <p className="mt-0.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                        {campaign.clientName}
                      </p>
                    )}
                    {campaign.objective !== null && (
                      <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                        {campaign.objective}
                      </p>
                    )}
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                      {campaign.periodLabel} · {campaign.postsLabel}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-3 text-sm font-medium">
                      <Link
                        href={campaign.calendarHref}
                        prefetch={false}
                        className="text-brand-700 hover:underline dark:text-brand-300"
                      >
                        Ver no calendário
                      </Link>
                      {campaign.editHref !== null && (
                        <Link
                          href={campaign.editHref}
                          prefetch={false}
                          className="text-brand-700 hover:underline dark:text-brand-300"
                        >
                          Editar
                          <span className="sr-only"> a campanha {campaign.name}</span>
                        </Link>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PageFeedbackProvider>
      </div>
    </>
  );
}
