import type { Metadata } from 'next';
import Link from 'next/link';
import { consentStatusBadgeClasses } from '@/components/consents/status-badge';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Alert, Badge, Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import type { ConsentCounts } from '@/server/modules/consents/queries';
import { loadClientConsents } from '@/server/modules/consents/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { CLIENT_ROUTES, panelNoticeText } from '@/shared/panel-notices';
import {
  CONSENT_LIST_FILTERS,
  CONSENT_MESSAGES,
  CONSENT_ROUTES,
  type ConsentListFilter,
} from '@/shared/rules/consents';

type Props = {
  params: Promise<{ ulid: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const PAGE_TITLE = 'Autorizações de imagem';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadClientConsents(ctx, { cliente: ulid, situacao: query.situacao }),
    () => PAGE_TITLE,
  );
}

const FILTER_COUNT: Readonly<Record<ConsentListFilter, keyof ConsentCounts>> = Object.freeze({
  todas: 'total',
  validas: 'valid',
  incompletas: 'incomplete',
  vencidas: 'expired',
  revogadas: 'revoked',
});

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * `/painel/clientes/<ulid>/autorizacoes` (ESPEC-FASE-5, C.5; trilha C1): as autorizações de imagem
 * do cliente, em cartões (cabem a 390 px). Cada termo com a situação (Válida, Incompleta, Vencida,
 * Revogada), a validade, quantas mídias liga e, quando houver, os posts publicados que ainda
 * precisam sair do ar. Filtro `?situacao=` com a contagem de cada situação; "Cadastrar autorização"
 * para quem cuida das autorizações (`consents.manage`). Sem `consents.view` → 403.
 */
export default async function ClientConsentsPage({ params, searchParams }: Props) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const page = await withPageErrors(() =>
    loadClientConsents(ctx, { cliente: ulid, situacao: query.situacao }),
  );
  const createHref = page.canManage ? CONSENT_ROUTES.create(page.client.ulid) : null;

  return (
    <>
      <BackLink href={CLIENT_ROUTES.show(page.client.ulid)}>{page.client.name}</BackLink>
      <PageFeedbackProvider initial={panelNoticeText(query.aviso)} consumeUrlNotice>
        <PageHeader
          titleOnMobile
          title={PAGE_TITLE}
          subtitle={page.client.name}
          actions={
            createHref !== null && page.counts.total > 0 ? (
              <LinkButton href={createHref} prefetch={false} className="min-h-11">
                Cadastrar autorização
              </LinkButton>
            ) : undefined
          }
        />
        <div className="mt-4 space-y-4 lg:mt-6">
          {page.client.archived && (
            <Alert type="info" live={false}>
              Este cliente está arquivado: dá para revogar, excluir e registrar retiradas, mas não
              cadastrar nem ligar autorizações. Reative o cliente para continuar.
            </Alert>
          )}
          {page.counts.total === 0 ? (
            <Card data-testid="consents-empty">
              <EmptyState
                title="Nenhuma autorização cadastrada"
                action={
                  createHref === null
                    ? undefined
                    : { label: 'Cadastrar autorização', href: createHref }
                }
              >
                {CONSENT_MESSAGES.emptyList}
              </EmptyState>
            </Card>
          ) : (
            <>
              <nav aria-label="Situação das autorizações" className="flex flex-wrap gap-1">
                {CONSENT_LIST_FILTERS.map((filter) => {
                  const current = page.filter === filter.value;
                  return (
                    <Link
                      key={filter.value}
                      href={CONSENT_ROUTES.list(page.client.ulid, filter.value)}
                      prefetch={false}
                      aria-current={current ? 'page' : undefined}
                      className={cn(
                        'inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600 sm:min-h-0',
                        current
                          ? 'bg-brand-600 text-white'
                          : 'bg-white text-slate-700 ring-1 ring-slate-200 ring-inset hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800',
                      )}
                    >
                      {filter.label} ({page.counts[FILTER_COUNT[filter.value]]})
                    </Link>
                  );
                })}
              </nav>
              {page.items.length === 0 ? (
                <Card data-testid="consents-empty-filter">
                  <EmptyState title="Nada nesta situação">
                    {CONSENT_MESSAGES.emptyFilter}
                  </EmptyState>
                </Card>
              ) : (
                <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2" data-testid="consent-list">
                  {page.items.map((item) => (
                    <li key={item.ulid} data-consent={item.ulid} className="min-w-0">
                      <Link
                        href={CONSENT_ROUTES.show(page.client.ulid, item.ulid)}
                        prefetch={false}
                        className="card block h-full min-w-0 p-4 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:hover:bg-slate-800/60"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <h2 className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
                            {item.subjectName}
                          </h2>
                          <Badge
                            classes={consentStatusBadgeClasses(item.status)}
                            className="shrink-0"
                          >
                            {item.statusLabel}
                          </Badge>
                        </div>
                        <p className="mt-0.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                          {item.subjectKindLabel}
                          {item.subjectIsMinor && ' · menor de idade'}
                        </p>
                        <dl className="mt-2 grid grid-cols-1 gap-1 text-sm text-slate-700 sm:grid-cols-2 dark:text-slate-200">
                          <div className="min-w-0">
                            <dt className="inline text-slate-600 dark:text-slate-400">
                              Assinado em{' '}
                            </dt>
                            <dd className="inline">{item.signedOnLabel}</dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="inline text-slate-600 dark:text-slate-400">
                              Validade:{' '}
                            </dt>
                            <dd className="inline">{item.validUntilLabel}</dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="sr-only">Mídias ligadas</dt>
                            <dd>{plural(item.mediaCount, 'mídia ligada', 'mídias ligadas')}</dd>
                          </div>
                        </dl>
                        {item.status === 'incomplete' && (
                          <p className="mt-2 text-sm font-medium text-amber-800 dark:text-amber-200">
                            {CONSENT_MESSAGES.incomplete}
                          </p>
                        )}
                        {item.expiringSoon && (
                          <p className="mt-2 text-sm font-medium text-amber-800 dark:text-amber-200">
                            Vence em breve. Peça um termo novo para continuar usando as imagens.
                          </p>
                        )}
                        {item.pendingTakedowns > 0 && (
                          <p
                            className="mt-2 text-sm font-medium text-rose-700 dark:text-rose-300"
                            data-testid="consent-pending-takedowns"
                          >
                            {plural(
                              item.pendingTakedowns,
                              'post publicado para retirar do ar',
                              'posts publicados para retirar do ar',
                            )}
                            . Abra para registrar a retirada.
                          </p>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </PageFeedbackProvider>
    </>
  );
}
