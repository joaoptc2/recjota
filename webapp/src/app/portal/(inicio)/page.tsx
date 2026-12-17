import type { Metadata } from 'next';
import NextLink from 'next/link';
import { PageHeader } from '@/components/layout/page-header';
import { PushToggle } from '@/components/notifications/push-toggle';
import { LinkButton } from '@/components/ui/button';
import { Badge, Card, EmptyState, Stat } from '@/components/ui/display';
import { getPortalHome } from '@/server/modules/portal/queries';
import { requireClientContext } from '@/server/modules/shell/guards';
import { portalApprovalsLinkLabel, QUEUE_MESSAGES } from '@/shared/rules/approval-queue';

export const metadata: Metadata = { title: 'Seu painel' };

/**
 * `/portal` — "Seu painel" (APROVACAO-132 a APROVACAO-135, TELAS-177 a
 * TELAS-179). Fica num grupo de rotas para herdar o modelo de título do
 * layout do portal ("{tela} — {cliente}"): no Next, o `title.template` de um
 * layout não vale para a página do mesmo segmento.
 *
 * Com posts aguardando: a faixa ("{n} posts aguardam sua aprovação"; para o
 * visualizador, sem "sua", APROVACAO-331) com o prazo mais próximo e o
 * caminho para Aprovações ("Decidir" só com pedido pendente da versão atual;
 * `portalApprovalsLinkLabel`), e os cartões que levam à página de cada post.
 * Depois, os indicadores e as próximas publicações. Sem cliente vinculado, só
 * o aviso "Nenhum perfil vinculado à sua conta" e o que fazer: sem
 * indicadores com zero (não há dado nenhum). Como no Laravel, `/portal` não
 * chama policy (TELAS-419): só o escopo do usuário.
 */
export default async function PortalHomePage() {
  const ctx = await requireClientContext();
  const home = await getPortalHome(ctx);

  return (
    <>
      <PageHeader variant="portal" title="Seu painel" subtitle="O que precisa de você agora" />
      {!home.hasClients ? (
        // Sem cliente vinculado não há post nem número para mostrar: nada de zero inventado.
        <Card className="mt-5" data-testid="portal-no-client">
          <EmptyState title={QUEUE_MESSAGES.portalNoClientTitle}>
            {QUEUE_MESSAGES.portalNoClientHint}
          </EmptyState>
        </Card>
      ) : (
        <div className="mt-5 space-y-6">
          {home.awaitingTitle !== null ? (
            <section aria-labelledby="aguardando">
              <div
                className="rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/60"
                data-testid="portal-awaiting"
              >
                <h2
                  id="aguardando"
                  className="text-sm font-semibold text-amber-900 dark:text-amber-200"
                >
                  {home.awaitingTitle}
                </h2>
                {home.deadlineLine !== null && (
                  <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">
                    {home.deadlineLine}
                  </p>
                )}
                {home.approvalsHref !== null && (
                  <LinkButton
                    href={home.approvalsHref}
                    prefetch={false}
                    className="mt-3 px-3 py-1.5 text-xs"
                  >
                    {portalApprovalsLinkLabel(home.canDecide)}
                  </LinkButton>
                )}
              </div>
              <ul className="mt-4 space-y-3" data-testid="portal-awaiting-list">
                {home.awaiting.map((post) => (
                  <li key={post.postUlid}>
                    <NextLink
                      href={post.href}
                      prefetch={false}
                      className="card flex min-w-0 items-start justify-between gap-3 p-4 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-600 dark:hover:bg-slate-900"
                    >
                      <span className="min-w-0">
                        <span className="block text-sm font-medium [overflow-wrap:anywhere]">
                          {post.captionExcerpt}
                        </span>
                        <span className="mt-0.5 block text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
                          {post.clientName !== null && `${post.clientName} · `}
                          {post.metaLine}
                        </span>
                      </span>
                      <Badge classes={post.statusClasses} className="shrink-0">
                        {post.statusLabel}
                      </Badge>
                    </NextLink>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <Card data-testid="portal-nothing-awaiting">
              <EmptyState title={QUEUE_MESSAGES.portalNothingAwaiting}>
                {QUEUE_MESSAGES.portalNothingAwaitingHint}
              </EmptyState>
            </Card>
          )}

          <div className="grid grid-cols-2 gap-3">
            {/* A dica pode trazer nomes de cliente (perto da virada, com fusos diferentes): quebra
                em qualquer ponto, sem alargar a grade a 390 px. */}
            <Stat
              label="Publicados no mês"
              value={home.publishedThisMonth}
              hint={home.monthHint}
              className="min-w-0 [overflow-wrap:anywhere]"
            />
            <Stat label="Próximas publicações" value={home.upcomingCount} />
          </div>

          <section className="card min-w-0" aria-labelledby="proximas">
            <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <h2 id="proximas" className="text-sm font-semibold">
                Próximas publicações
              </h2>
            </header>
            {home.upcoming.length === 0 ? (
              <EmptyState title={QUEUE_MESSAGES.portalNoUpcoming}>
                {QUEUE_MESSAGES.portalNoUpcomingHint}
              </EmptyState>
            ) : (
              <ul data-testid="portal-upcoming">
                {home.upcoming.map((post) => (
                  <li
                    key={post.postUlid}
                    className="border-b border-slate-100 last:border-0 dark:border-slate-800"
                  >
                    <NextLink
                      href={post.href}
                      prefetch={false}
                      className="flex min-w-0 items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 dark:hover:bg-slate-900"
                    >
                      <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                        {post.captionExcerpt}
                        {post.clientName !== null && (
                          <span className="block text-xs text-slate-600 dark:text-slate-400">
                            {post.clientName}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-xs text-slate-600 dark:text-slate-400">
                        {post.scheduledLabel}
                      </span>
                    </NextLink>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {home.push !== null && <PushToggle publicKey={home.push.publicKey} area="portal" />}
        </div>
      )}
    </>
  );
}
