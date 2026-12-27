import type { Metadata } from 'next';
import Link from 'next/link';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { AgencyItemCard } from '@/components/material-requests/agency-item-card';
import { MaterialRequestForm } from '@/components/material-requests/material-request-form';
import { MaterialRequestActions } from '@/components/material-requests/request-actions';
import { cn } from '@/components/ui/cn';
import { Alert, Badge, Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadMaterialRequestDetail } from '@/server/modules/material-requests/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { panelNoticeText } from '@/shared/panel-notices';
import { MATERIAL_ROUTES } from '@/shared/rules/material-requests';

type Props = {
  params: Promise<{ ulid: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Título da aba: o título do pedido, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => loadMaterialRequestDetail(ctx, ulid),
    (detail) => detail.title,
  );
}

/**
 * `/painel/pedidos/<ulid>` (ESPEC-FASE-5, FA.5; trilha A2): o pedido de material na agência. No
 * rascunho, o formulário para editar e "Enviar ao cliente" (quem vai receber aparece antes); aberto,
 * cada item com a resposta ou os arquivos do cliente e a conferência ("Aceitar", "Pedir de novo",
 * "Dispensar", "Registrar em nome do cliente"), além de "Concluir pedido" e "Cancelar pedido". De
 * outro cliente → 403; inexistente → 404.
 */
export default async function MaterialRequestDetailPage({ params, searchParams }: Props) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const detail = await withPageErrors(() => loadMaterialRequestDetail(ctx, ulid));
  const notice = panelNoticeText(query.aviso);
  const draft = detail.form !== null;

  return (
    <>
      <BackLink href={MATERIAL_ROUTES.list({ cliente: detail.client.ulid })}>Pedidos</BackLink>
      <PageFeedbackProvider initial={notice} consumeUrlNotice>
        <PageHeader
          titleOnMobile
          title={detail.title}
          subtitle={detail.client.name}
          actions={
            <Badge classes={detail.displayClasses} className="shrink-0">
              {detail.displayLabel}
            </Badge>
          }
        />
        <div className="mt-4 space-y-4 lg:mt-6">
          <Card className="space-y-3 p-4 sm:p-6">
            <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="font-medium text-slate-600 dark:text-slate-400">Andamento</dt>
                <dd className="mt-0.5" data-testid="material-progress">
                  {detail.progressLabel}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="font-medium text-slate-600 dark:text-slate-400">Prazo</dt>
                <dd
                  className={cn(
                    'mt-0.5',
                    detail.overdue && 'font-medium text-rose-700 dark:text-rose-300',
                  )}
                >
                  {detail.dueLabel ?? 'Sem prazo'}
                  {detail.overdue && ' (atrasado)'}
                </dd>
              </div>
              {detail.sentLabel !== null && (
                <div className="min-w-0">
                  <dt className="font-medium text-slate-600 dark:text-slate-400">Envio</dt>
                  <dd className="mt-0.5">{detail.sentLabel}</dd>
                </div>
              )}
              {detail.closedLabel !== null && (
                <div className="min-w-0">
                  <dt className="font-medium text-slate-600 dark:text-slate-400">Fechamento</dt>
                  <dd className="mt-0.5">{detail.closedLabel}</dd>
                </div>
              )}
              {detail.contentIdea !== null && (
                <div className="min-w-0">
                  <dt className="font-medium text-slate-600 dark:text-slate-400">Tema da pauta</dt>
                  <dd className="mt-0.5 [overflow-wrap:anywhere]">{detail.contentIdea.title}</dd>
                </div>
              )}
              {detail.folderHref !== null && (
                <div className="min-w-0">
                  <dt className="font-medium text-slate-600 dark:text-slate-400">Arquivos</dt>
                  <dd className="mt-0.5">
                    <Link
                      href={detail.folderHref}
                      prefetch={false}
                      className="font-medium text-brand-700 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:text-brand-300"
                    >
                      Abrir a pasta na Biblioteca
                    </Link>
                  </dd>
                </div>
              )}
            </dl>
            {detail.message !== null && (
              <div className="text-sm">
                <p className="font-medium text-slate-600 dark:text-slate-400">
                  Mensagem para o cliente
                </p>
                <p className="mt-0.5 whitespace-pre-line [overflow-wrap:anywhere]">
                  {detail.message}
                </p>
              </div>
            )}
            {(draft || detail.can.send) && (
              <div className="text-sm" data-testid="material-recipients">
                {detail.recipients.length > 0 ? (
                  <p>
                    <span className="font-medium">Quem recebe o aviso:</span>{' '}
                    <span className="[overflow-wrap:anywhere]">{detail.recipients.join(', ')}</span>
                  </p>
                ) : (
                  <Alert type="info">
                    Ninguém do cliente pode responder pelo portal agora. Convide alguém do cliente
                    com acesso a Pedidos, ou envie mesmo assim e registre o material em nome do
                    cliente.
                  </Alert>
                )}
              </div>
            )}
            {!detail.client.active && (
              <Alert type="info">
                O cliente deste pedido está arquivado: o pedido não muda mais. Reative o cliente
                para continuar.
              </Alert>
            )}
            <MaterialRequestActions
              requestUlid={detail.ulid}
              title={detail.title}
              can={detail.can}
              recipients={detail.recipients}
            />
          </Card>

          {detail.form !== null ? (
            <Card className="p-4 sm:p-6">
              <h2 className="mb-3 text-base font-semibold">Editar rascunho</h2>
              <MaterialRequestForm
                requestUlid={detail.ulid}
                clients={[{ ulid: detail.client.ulid, name: detail.client.name }]}
                initial={detail.form}
                cancelHref={MATERIAL_ROUTES.list({ cliente: detail.client.ulid })}
              />
            </Card>
          ) : (
            <section aria-labelledby="material-items-heading">
              <h2 id="material-items-heading" className="text-base font-semibold">
                Itens do pedido
              </h2>
              <ul className="mt-3 grid grid-cols-1 gap-3" data-testid="material-items">
                {detail.items.map((item) => (
                  <AgencyItemCard key={item.ulid} item={item} />
                ))}
              </ul>
            </section>
          )}
        </div>
      </PageFeedbackProvider>
    </>
  );
}
