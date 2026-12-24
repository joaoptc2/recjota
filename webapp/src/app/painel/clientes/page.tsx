import type { Metadata } from 'next';
import NextLink from 'next/link';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { Badge, Card, EmptyState } from '@/components/ui/display';
import { FLASH_PARAM, takeFlash } from '@/server/lib/flash';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadClientsPage } from '@/server/modules/clients/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { ClientStatus } from '@/shared/enums/client-status';
import { CLIENT_ROUTES, panelErrorText, panelNoticeText } from '@/shared/panel-notices';

/** Título da aba: o da página, ou o do 403 quando a leitura nega (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    () => loadClientsPage(ctx),
    () => 'Clientes',
  );
}

/**
 * `/painel/clientes` (CLIENTES-021, CLIENTES-134 a CLIENTES-137, TELAS-118):
 * clientes do contexto por nome, sem paginação nem busca (como no Laravel);
 * tabela a partir de 640 px, cartões abaixo.
 */
export default async function ClientsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  const page = await withPageErrors(() => loadClientsPage(ctx));
  const query = await searchParams;
  // Aviso com texto depois de um redirecionamento (a exclusão LGPD, com o nome e as contagens).
  const flash = ctx.user === null ? null : await takeFlash(ctx.user.id, query[FLASH_PARAM]);
  const notice = flash?.tone === 'success' ? flash.message : panelNoticeText(query.aviso);
  // Vindo de uma tela por cliente sem cliente atribuído (ex.: Biblioteca, MIDIA-128).
  const error = flash?.tone === 'error' ? flash.message : panelErrorText(query.erro);

  return (
    <>
      <PageHeader
        title="Clientes"
        subtitle="Perfis atendidos pela agência"
        actions={
          page.canCreate ? (
            <LinkButton href={CLIENT_ROUTES.create}>Novo cliente</LinkButton>
          ) : undefined
        }
      />
      <div className="mt-4 lg:mt-6">
        {/* Avisos que chegam por redirecionamento: o foco perdido na navegação vai para o alerta
            (o botão "Excluir definitivamente" ficou na página do cliente, que não existe mais).
            O endereço fica como chegou (`?erro=` das telas por cliente sem cliente atribuído é
            conferido assim); o aviso de `?retorno=` é de leitura única no servidor. */}
        <PageFeedbackProvider initial={notice} initialError={error}>
          {page.items.length === 0 ? (
            <Card>
              {page.seesEveryClient ? (
                <EmptyState
                  title="Nenhum cliente cadastrado"
                  action={
                    page.canCreate
                      ? { label: 'Novo cliente', href: CLIENT_ROUTES.create }
                      : undefined
                  }
                >
                  Cadastre o primeiro cliente com nome, fuso e cor. Depois configure a aprovação e
                  convide quem aprova os posts.
                </EmptyState>
              ) : (
                <EmptyState title="Nenhum cliente atribuído a você">
                  Peça a um administrador para vincular você a um cliente. O vínculo é o que define
                  tudo o que você enxerga no sistema.
                </EmptyState>
              )}
            </Card>
          ) : (
            <>
              <div className="card hidden overflow-hidden sm:block">
                <table className="w-full text-sm">
                  <caption className="sr-only">Clientes</caption>
                  <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                    <tr>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        Cliente
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        Status
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        Fuso
                      </th>
                      <th scope="col" className="px-4 py-2.5 text-right font-medium">
                        Contas
                      </th>
                      <th scope="col" className="px-4 py-2.5 text-right font-medium">
                        Posts
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {page.items.map((client) => (
                      <tr
                        key={client.ulid}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <td className="px-4 py-3">
                          {/* Nome do cliente (até 255 caracteres sem espaço): quebra em
                            qualquer ponto em vez de alargar a coluna e empurrar as
                            outras para fora do cartão (overflow-hidden). */}
                          <NextLink
                            href={CLIENT_ROUTES.show(client.ulid)}
                            className="font-medium [overflow-wrap:anywhere] hover:underline"
                          >
                            {client.name}
                          </NextLink>
                          {client.approvalRequired && (
                            <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">
                              aprovação obrigatória
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <Badge classes={ClientStatus.badgeClasses(client.status)}>
                            {ClientStatus.label(client.status)}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 text-slate-500 dark:text-slate-400">
                          {client.timezone}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {client.accountsCount}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">{client.postsCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <ul className="space-y-3 sm:hidden" aria-label="Clientes">
                {page.items.map((client) => (
                  <li key={client.ulid}>
                    <NextLink href={CLIENT_ROUTES.show(client.ulid)} className="card block p-4">
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 font-medium [overflow-wrap:anywhere]">
                          {client.name}
                        </p>
                        <Badge
                          classes={ClientStatus.badgeClasses(client.status)}
                          className="shrink-0"
                        >
                          {ClientStatus.label(client.status)}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {client.accountsCount} conta(s) · {client.postsCount} post(s) ·{' '}
                        {client.timezone}
                      </p>
                    </NextLink>
                  </li>
                ))}
              </ul>
            </>
          )}
        </PageFeedbackProvider>
      </div>
    </>
  );
}
