import type { Metadata } from 'next';
import Link from 'next/link';
import {
  converterContato,
  excluirContato,
  marcarContatoPerdido,
  pedirCadastroDoCliente,
  reabrirContato,
  salvarContato,
} from '@/app/_actions/commercial';
import { LeadConvertForm } from '@/components/commercial/lead-convert-form';
import { LeadForm } from '@/components/commercial/lead-form';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { ActionFormDialog } from '@/components/galleries/admin/action-form-dialog';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { Alert, Badge, Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadLeadPage } from '@/server/modules/commercial/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import {
  COMMERCIAL_ROUTES,
  LEAD_STATUS_BADGES,
  QUOTE_STATUS_BADGES,
} from '@/shared/commercial-view';
import { LeadStatus } from '@/shared/enums/lead-status';
import { QuoteStatus } from '@/shared/enums/quote-status';
import { CLIENT_ROUTES, panelNoticeText } from '@/shared/panel-notices';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { BRAZIL_TIMEZONES, otherTimeZones } from '@/shared/rules/timezones';

type Params = Promise<{ ulid: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

const M = COMMERCIAL_SCREEN_MESSAGES.leads;

/** Título da aba: o nome do contato, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => loadLeadPage(ctx, ulid),
    (lead) => lead.displayName,
  );
}

function Section({
  title,
  children,
  testId,
}: {
  title: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section className="min-w-0" aria-labelledby={`${testId ?? title}-titulo`} data-testid={testId}>
      <h2
        id={`${testId ?? title}-titulo`}
        className="mb-3 text-base font-semibold text-slate-900 dark:text-slate-100"
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * `/painel/comercial/contatos/[ulid]` (ESPEC-FASES-2-4, G.2.2, G.2.3 e G.6): o contato em
 * negociação. Dados (editáveis enquanto não vira cliente), os orçamentos dele, **Marcar como
 * perdido** / **Voltar para em negociação**, a conversão em cliente (owner e admin: criar com os
 * dados do aceite ou vincular a um cliente existente) ou, para o gestor, **Pedir para cadastrar o
 * cliente**, e **Excluir contato** (owner e admin; digita o nome para confirmar; apaga orçamentos,
 * registros e arquivos). Contato de outra pessoa (gestor) → 403; ULID inexistente → 404.
 */
export default async function LeadPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Query;
}) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const lead = await withPageErrors(() => loadLeadPage(ctx, ulid));
  const notice = panelNoticeText(query.aviso);
  const back = COMMERCIAL_ROUTES.hub({ aba: 'contatos' });
  const subtitle = lead.label === lead.displayName ? undefined : lead.label;

  return (
    <>
      <BackLink href={back}>Contatos</BackLink>
      <PageFeedbackProvider initial={notice} consumeUrlNotice>
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <PageHeader titleOnMobile title={lead.displayName} subtitle={subtitle} />
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Badge classes={LEAD_STATUS_BADGES[lead.status]}>
                {LeadStatus.label(lead.status)}
              </Badge>
              <span className="text-sm text-slate-600 dark:text-slate-300">
                {lead.ownerName === null ? M.noOwner : `Responsável: ${lead.ownerName}`}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {lead.can.markLost && (
              <ActionFormDialog
                triggerLabel="Marcar como perdido"
                title="Marcar como perdido"
                description="Os orçamentos dele continuam guardados. Dá para voltar para em negociação depois."
                action={marcarContatoPerdido.bind(null, lead.ulid)}
                idPrefix="perdido"
                hidden={{ lockVersion: String(lead.lockVersion) }}
                fields={[
                  {
                    name: 'reason',
                    label: 'Motivo (opcional)',
                    kind: 'textarea',
                    maxLength: 500,
                    placeholder: 'Achou caro, fechou com outra agência…',
                  },
                ]}
                submitLabel="Marcar como perdido"
                pendingLabel="Salvando…"
                testId="lead-lost-form"
              />
            )}
            {lead.can.reopen && (
              <ActionButton
                action={reabrirContato.bind(null, lead.ulid, lead.lockVersion)}
                pendingLabel="Salvando…"
              >
                Voltar para em negociação
              </ActionButton>
            )}
          </div>
        </div>

        <div className="mt-4 flex min-w-0 flex-col gap-6 lg:mt-6">
          {lead.convertedClient !== null && (
            <Alert type="success" live={false} data-testid="lead-converted">
              <span>
                {M.convertedBanner(lead.convertedClient.name)}{' '}
                <Link
                  href={CLIENT_ROUTES.show(lead.convertedClient.ulid)}
                  className="font-medium underline"
                >
                  Abrir o cliente
                </Link>
              </span>
            </Alert>
          )}
          {lead.status === LeadStatus.Lost && (
            <Alert type="info" live={false}>
              {M.lostBanner}
              {lead.lostReason !== null && ` Motivo: ${lead.lostReason}`}
            </Alert>
          )}

          <Section title="Dados do contato" testId="lead-data">
            <Card className="p-4 sm:p-6">
              <LeadForm
                action={salvarContato.bind(null, lead.ulid)}
                initial={lead.fields}
                ownerCandidates={lead.ownerCandidates}
                lockVersion={lead.lockVersion}
                submitLabel="Salvar contato"
                disabled={!lead.can.update}
              />
            </Card>
          </Section>

          <Section title="Orçamentos" testId="lead-quotes">
            {lead.status === LeadStatus.Open && (
              <LinkButton
                href={COMMERCIAL_ROUTES.quoteNew({ leadUlid: lead.ulid })}
                prefetch={false}
                variant="secondary"
                className="mb-3 min-h-11"
              >
                Novo orçamento
              </LinkButton>
            )}
            {lead.quotes.length === 0 ? (
              <Card className="p-4 text-sm text-slate-600 sm:p-6 dark:text-slate-300">
                {M.quotesEmpty}
              </Card>
            ) : (
              <ul className="flex flex-col gap-2">
                {lead.quotes.map((quote) => (
                  <li key={quote.ulid} className="min-w-0">
                    <Link
                      href={COMMERCIAL_ROUTES.quote(quote.ulid)}
                      prefetch={false}
                      className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
                    >
                      <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                        <span className="font-mono font-medium">{quote.numberLabel}</span>
                        {quote.title !== '' && ` · ${quote.title}`}
                      </span>
                      <Badge classes={QUOTE_STATUS_BADGES[quote.status]}>
                        {QuoteStatus.label(quote.status)}
                      </Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {lead.can.convert && (
            <Section title="Virar cliente" testId="lead-convert">
              <Card className="p-4 sm:p-6">
                <LeadConvertForm
                  action={converterContato.bind(null, lead.ulid)}
                  defaults={lead.conversion}
                  lockVersion={lead.lockVersion}
                  linkableClients={lead.linkableClients}
                  ownerName={lead.ownerName}
                  showGrantAccess={lead.ownerNeedsAccess}
                  brazilTimezones={BRAZIL_TIMEZONES}
                  otherTimezones={otherTimeZones()}
                />
              </Card>
            </Section>
          )}
          {!lead.can.convert && lead.can.requestConversion && (
            <Section title="Virar cliente" testId="lead-request-conversion">
              <Card className="flex flex-col gap-3 p-4 sm:p-6">
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Só um proprietário ou administrador cadastra cliente. Toque abaixo para pedir: o
                  pedido fica registrado para eles com o nome deste contato.
                </p>
                <div>
                  <ActionButton
                    action={pedirCadastroDoCliente.bind(null, lead.ulid)}
                    pendingLabel="Enviando…"
                    className=""
                  >
                    Pedir para cadastrar o cliente
                  </ActionButton>
                </div>
              </Card>
            </Section>
          )}

          {lead.can.erase && (
            <Section title="Excluir contato" testId="lead-erase">
              <Card className="flex flex-col gap-3 p-4 sm:p-6">
                <p className="text-sm text-slate-600 dark:text-slate-300">{M.eraseIntro}</p>
                <div>
                  <ActionFormDialog
                    triggerLabel="Excluir contato"
                    triggerVariant="danger"
                    triggerClassName=""
                    title="Excluir contato"
                    description={M.eraseIntro}
                    action={excluirContato.bind(null, lead.ulid)}
                    idPrefix="excluir"
                    fields={[
                      {
                        name: 'confirmName',
                        label: M.eraseConfirmHint(lead.fields.contactName),
                        required: true,
                        maxLength: 120,
                        autoComplete: 'off',
                      },
                    ]}
                    submitLabel="Excluir de vez"
                    submitVariant="danger"
                    pendingLabel="Excluindo…"
                    testId="lead-erase-form"
                  />
                </div>
              </Card>
            </Section>
          )}
        </div>
      </PageFeedbackProvider>
    </>
  );
}
