import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ClientSelector } from '@/components/clients/client-selector';
import { PageHeader } from '@/components/layout/page-header';
import { TaskBoard } from '@/components/tasks/task-board';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
import { loadTaskBoard } from '@/server/modules/tasks/queries';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { tasksHref } from '@/shared/tasks-view';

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
      assertCanOpenAgencyArea(ctx, 'tasks');
      return loadTaskBoard(ctx, query);
    },
    () => 'Tarefas',
  );
}

/**
 * `/painel/tarefas` (POSTS-106 a POSTS-109, POSTS-196 a POSTS-200,
 * TELAS-148, TELAS-149): `viewAny` de Task (`tasks.view`). Seletor de
 * cliente com "Todos os clientes" (só com mais de um cliente; trocar mantém
 * "Só as minhas"), o filtro "Todas as tarefas"/"Só as minhas" (`?mine=1`),
 * "Nova tarefa" com o cliente escolhido e o quadro de 4 colunas, com o mover
 * por arrastar e pelo menu "Mover tarefa".
 */
export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'tasks')) {
    forbidden();
  }
  const params = await searchParams;
  const board = await withPageErrors(() => loadTaskBoard(ctx, params));
  const { client } = board;
  // O estado identifica a tela: trocar de cliente ou de filtro recomeça o quadro, o retorno e o
  // formulário (a `key` fica dentro do quadro, fora do filtro e do "Nova tarefa", B-24).
  const stateKey = tasksHref({ cliente: client?.ulid ?? null, mine: board.mine });

  return (
    <>
      <PageHeader
        title="Tarefas"
        subtitle={client?.name ?? 'Todos os clientes'}
        actions={
          <ClientSelector
            options={board.clientOptions}
            selectedUlid={client?.ulid ?? null}
            allowAll
            keep={board.clientSelectorKeep}
          />
        }
      />
      <div className="mt-4 lg:mt-6">
        {board.clientOptions.length === 0 ? (
          <Card data-testid="tasks-no-client">
            {board.seesEveryClient ? (
              <EmptyState
                title="Nenhum cliente cadastrado"
                action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
              >
                Cadastre o primeiro cliente em Clientes. As tarefas de cada cliente aparecem aqui.
              </EmptyState>
            ) : (
              <EmptyState title="Nenhum cliente atribuído a você">
                Peça a um administrador para vincular você a um cliente. As tarefas dos clientes que
                você acompanha aparecem aqui.
              </EmptyState>
            )}
          </Card>
        ) : (
          <TaskBoard
            stateKey={stateKey}
            columns={board.columns}
            mine={board.mine}
            hrefs={board.hrefs}
            create={
              board.canCreate && client !== null
                ? {
                    clientUlid: client.ulid,
                    clientName: client.name,
                    assignees: board.assignees,
                    priorities: board.priorities,
                    timeZoneLabel: board.timeZoneLabel ?? '',
                  }
                : null
            }
            createHint={board.createHint}
          />
        )}
      </div>
    </>
  );
}
