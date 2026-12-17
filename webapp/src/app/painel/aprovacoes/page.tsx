import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import {
  ApprovalQueueBoard,
  ApprovalQueueFilters,
  QueueLinksProvider,
} from '@/components/approvals/approval-queue';
import { ClientSelector } from '@/components/clients/client-selector';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadAgencyApprovalQueue } from '@/server/modules/approvals/queue';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
import { CLIENT_ROUTES } from '@/shared/panel-notices';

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
      assertCanOpenAgencyArea(ctx, 'approvals');
      return loadAgencyApprovalQueue(ctx, query);
    },
    () => 'Aprovações',
  );
}

/**
 * `/painel/aprovacoes` (APROVACAO-102, APROVACAO-120, TELAS-126 a TELAS-131):
 * `viewAny` de Post (`posts.view`). Seletor de cliente com "Todos os
 * clientes" (só com mais de um; trocar mantém o filtro; alheio → 403,
 * inexistente → 404), os filtros, a faixa dos prazos vencidos e a fila com
 * o envio do link, a decisão (owner e admin) e a conversa com comentários
 * internos. O retorno do topo some ao trocar de filtro ou de cliente (a `key`
 * recria a lista e o retorno); os filtros ficam fora dela, e o link ativado
 * continua com o foco; os links emitidos ficam até outro envio ou "Fechar".
 */
export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'approvals')) {
    forbidden();
  }
  const params = await searchParams;
  const page = await withPageErrors(() => loadAgencyApprovalQueue(ctx, params));
  const stateKey = `${page.client?.ulid ?? ''}|${page.filter}`;

  return (
    <>
      <PageHeader
        title="Aprovações"
        subtitle={page.client?.name ?? 'Todos os clientes'}
        actions={
          <ClientSelector
            options={page.clientOptions}
            selectedUlid={page.client?.ulid ?? null}
            allowAll
            keep={page.clientSelectorKeep}
          />
        }
      />
      <div className="mt-4 lg:mt-6">
        {!page.hasClients ? (
          <Card data-testid="queue-no-client">
            {page.seesEveryClient ? (
              <EmptyState
                title="Nenhum cliente cadastrado"
                action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
              >
                Cadastre o primeiro cliente em Clientes. Os posts enviados para aprovação aparecem
                aqui, com o prazo de decisão.
              </EmptyState>
            ) : (
              <EmptyState title="Nenhum cliente atribuído a você">
                Peça a um administrador para vincular você a um cliente. Os posts dos clientes que
                você acompanha aparecem aqui quando forem enviados para aprovação.
              </EmptyState>
            )}
          </Card>
        ) : (
          <QueueLinksProvider>
            {/* Fora da `key`: o filtro escolhido pelo teclado continua montado e com o foco. */}
            <ApprovalQueueFilters filters={page.filters} />
            <PageFeedbackProvider key={stateKey}>
              <ApprovalQueueBoard key={stateKey} page={page} />
            </PageFeedbackProvider>
          </QueueLinksProvider>
        )}
      </div>
    </>
  );
}
