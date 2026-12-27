import type { Metadata } from 'next';
import NextLink from 'next/link';
import { PortalGalleryCard } from '@/components/galleries/viewer/portal-gallery-card';
import { PageHeader } from '@/components/layout/page-header';
import { PushToggle } from '@/components/notifications/push-toggle';
import { LinkButton } from '@/components/ui/button';
import { Badge, Card, EmptyState, Stat } from '@/components/ui/display';
import { portalContractsAwaitingYou } from '@/server/modules/commercial/contract-public-screens';
import {
  canOpenPortalContracts,
  portalCommercialPending,
} from '@/server/modules/commercial/queries/portal';
import { portalPaymentsHome } from '@/server/modules/finance/payment-pages';
import { portalPendingGalleries } from '@/server/modules/galleries/viewer';
import { getPortalHome } from '@/server/modules/portal/queries';
import { requireClientContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES, QUOTE_STATUS_BADGES } from '@/shared/commercial-view';
import { PAYMENT_SCREEN_TEXT as PAYMENTS } from '@/shared/finance-payment-screens';
import { FINANCE_ROUTES, portalOpenPaymentsText } from '@/shared/finance-view';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { portalApprovalsLinkLabel, QUEUE_MESSAGES } from '@/shared/rules/approval-queue';
import { PORTAL_CONTRACT_MESSAGES } from '@/shared/rules/commercial/contract-screens';
import { QUOTE_SCREEN_MESSAGES } from '@/shared/rules/commercial/quote-screens';
import { MODULE_MESSAGES } from '@/shared/rules/modules';
import { formatBrl } from '@/shared/rules/money';

/** Quantos cartões de galeria o painel mostra; o resto fica em "Fotos". */
const PENDING_GALLERIES_SHOWN = 3;

/** Quantos orçamentos aguardando o painel mostra; o resto fica em "Contratos". */
const PENDING_QUOTES_SHOWN = 3;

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
 *
 * Fase 2 (ESPEC-FASES-2-4 A.18, F.2.4): com galeria de seleção aberta, o cartão "Fotos esperando
 * sua escolha" (para quem só sugere, "a escolha") com até três galerias e o caminho para "Fotos".
 *
 * Fase 3 (ESPEC-FASES-2-4 A.18, G.2.7; passo C11a): para o client_admin, o cartão "Orçamento ou
 * contrato aguardando você" com até três orçamentos e o caminho para "Contratos". Sem pendência,
 * um link discreto para "Contratos" (no celular, a área não está na barra de baixo).
 *
 * Fase 4 (ESPEC-FASES-2-4 A.18, H.2.6; passo F4-12): para o client_admin, o cartão "Você tem N
 * pagamento(s) em aberto" com o total e **Ver pagamentos**; sem nada em aberto, o link discreto
 * para "Pagamentos" (que também não está na barra de baixo).
 *
 * Fase 5 (ESPEC-FASE-5, P-D6 e P.5): cada cartão só com a área liberada para a pessoa — a faixa de
 * aprovação com Aprovações, os indicadores e as próximas publicações com Calendário. Sem nenhuma
 * área, "A agência ainda não liberou nenhuma área para você. Fale com a agência." (nada técnico).
 */
export default async function PortalHomePage() {
  const ctx = await requireClientContext();
  const [home, pendingGalleries, pendingCommercial, payments] = await Promise.all([
    getPortalHome(ctx),
    portalPendingGalleries(ctx),
    portalCommercialPending(ctx),
    portalPaymentsHome(ctx),
  ]);
  const showContractsLink = pendingCommercial === null && canOpenPortalContracts(ctx);
  const awaitingContracts = await portalContractsAwaitingYou(ctx);

  return (
    <>
      <PageHeader variant="portal" title="Seu painel" subtitle="O que precisa de você agora" />
      {!home.hasAreas ? (
        <Card className="mt-5" data-testid="portal-no-areas">
          <EmptyState title={MODULE_MESSAGES.portalNoAreasTitle}>
            {MODULE_MESSAGES.portalNoAreas}
          </EmptyState>
        </Card>
      ) : !home.hasClients ? (
        // Sem cliente vinculado não há post nem número para mostrar: nada de zero inventado.
        <Card className="mt-5" data-testid="portal-no-client">
          <EmptyState title={QUEUE_MESSAGES.portalNoClientTitle}>
            {QUEUE_MESSAGES.portalNoClientHint}
          </EmptyState>
        </Card>
      ) : (
        <div className="mt-5 space-y-6">
          {!home.showsApprovals ? null : home.awaitingTitle !== null ? (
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

          {pendingGalleries !== null && (
            <section aria-labelledby="fotos-esperando" data-testid="portal-galleries-pending">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/60">
                <h2
                  id="fotos-esperando"
                  className="text-sm font-semibold text-amber-900 dark:text-amber-200"
                >
                  {pendingGalleries.title}
                </h2>
                <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">
                  {pendingGalleries.hint}
                </p>
              </div>
              <ul className="mt-4 grid gap-3 sm:grid-cols-2">
                {pendingGalleries.cards.slice(0, PENDING_GALLERIES_SHOWN).map((card) => (
                  <li key={card.ulid} className="min-w-0">
                    <PortalGalleryCard gallery={card} testId="portal-pending-gallery" />
                  </li>
                ))}
              </ul>
              {pendingGalleries.cards.length > PENDING_GALLERIES_SHOWN && (
                <LinkButton
                  href={GALLERY_ROUTES.portalList}
                  prefetch={false}
                  variant="secondary"
                  className="mt-3 px-3 py-1.5 text-xs"
                >
                  Ver todas em Fotos
                </LinkButton>
              )}
            </section>
          )}

          {awaitingContracts.length > 0 && (
            <section aria-labelledby="contratos-aguardando" data-testid="portal-contracts-pending">
              <h2 id="contratos-aguardando" className="text-base font-semibold">
                {PORTAL_CONTRACT_MESSAGES.pendingContracts(awaitingContracts.length)}
              </h2>
              <ul className="mt-2 space-y-2">
                {awaitingContracts.slice(0, PENDING_QUOTES_SHOWN).map((row) => (
                  <li key={row.ulid}>
                    <NextLink
                      href={row.href}
                      prefetch={false}
                      className="card flex min-h-11 min-w-0 flex-col p-4 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-600 dark:hover:bg-slate-900"
                    >
                      <span className="eyebrow">CONTRATO {row.number}</span>
                      <span className="mt-1 font-medium [overflow-wrap:anywhere]">{row.title}</span>
                      <span className="text-sm text-slate-600 dark:text-slate-400">
                        {PORTAL_CONTRACT_MESSAGES.open}
                      </span>
                    </NextLink>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {pendingCommercial !== null && (
            <section aria-labelledby="comercial-aguardando" data-testid="portal-commercial-pending">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/60">
                <h2
                  id="comercial-aguardando"
                  className="text-sm font-semibold text-amber-900 dark:text-amber-200"
                >
                  {pendingCommercial.title}
                </h2>
                <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">
                  {pendingCommercial.hint}
                </p>
              </div>
              <ul className="mt-4 space-y-3">
                {pendingCommercial.rows.slice(0, PENDING_QUOTES_SHOWN).map((row) => (
                  <li key={row.ulid}>
                    <NextLink
                      href={row.href}
                      prefetch={false}
                      className="card flex min-w-0 items-start justify-between gap-3 p-4 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-600 dark:hover:bg-slate-900"
                      data-testid="portal-pending-quote"
                    >
                      <span className="min-w-0">
                        <span className="block text-sm font-medium [overflow-wrap:anywhere]">
                          {row.title}
                        </span>
                        <span className="mt-0.5 block text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
                          {row.clientName !== null && `${row.clientName} · `}
                          {`Orçamento ${row.number} · ${formatBrl(row.totalOnceCents)}`}
                          {row.dateLine !== null && ` · ${row.dateLine}`}
                        </span>
                      </span>
                      <Badge classes={QUOTE_STATUS_BADGES.sent} className="shrink-0">
                        {row.statusLabel}
                      </Badge>
                    </NextLink>
                  </li>
                ))}
              </ul>
              <LinkButton
                href={COMMERCIAL_ROUTES.portal()}
                prefetch={false}
                variant="secondary"
                className="mt-3 px-3 py-1.5 text-xs"
              >
                {QUOTE_SCREEN_MESSAGES.pendingSeeAll}
              </LinkButton>
            </section>
          )}

          {payments !== null && payments.openCount > 0 && (
            <section aria-labelledby="pagamentos-abertos" data-testid="portal-payments-pending">
              <div className="card p-4">
                <h2 id="pagamentos-abertos" className="text-base font-semibold">
                  {portalOpenPaymentsText(payments.openCount)}
                </h2>
                <p className="mt-1 text-sm font-medium tabular-nums">
                  {PAYMENTS.homeCardTotal(formatBrl(payments.openCents))}
                </p>
                <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                  {PAYMENTS.homeCardHint}
                </p>
                <LinkButton
                  href={FINANCE_ROUTES.portalList()}
                  prefetch={false}
                  className="mt-3 min-h-11"
                  data-testid="portal-payments-open"
                >
                  {PAYMENTS.homeCardLink}
                </LinkButton>
              </div>
            </section>
          )}

          {home.showsPosts && (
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
          )}

          {home.showsPosts && (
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
          )}

          {showContractsLink && (
            <p className="text-sm">
              <NextLink
                href={COMMERCIAL_ROUTES.portal()}
                prefetch={false}
                className="inline-flex min-h-11 items-center font-medium text-slate-700 underline underline-offset-4 hover:text-slate-950 dark:text-slate-300 dark:hover:text-slate-50"
                data-testid="portal-contracts-link"
              >
                {QUOTE_SCREEN_MESSAGES.portalListLink}
              </NextLink>
            </p>
          )}

          {payments !== null && payments.openCount === 0 && (
            <p className="text-sm">
              <NextLink
                href={FINANCE_ROUTES.portalList()}
                prefetch={false}
                className="inline-flex min-h-11 items-center font-medium text-slate-700 underline underline-offset-4 hover:text-slate-950 dark:text-slate-300 dark:hover:text-slate-50"
                data-testid="portal-payments-link"
              >
                {PAYMENTS.portalListLink}
              </NextLink>
            </p>
          )}

          {home.push !== null && <PushToggle publicKey={home.push.publicKey} area="portal" />}
        </div>
      )}
    </>
  );
}
