import type { Metadata } from 'next';
import { salvarCondicoesPadrao, salvarDadosDaContratada } from '@/app/_actions/commercial';
import { DefaultConditionsForm } from '@/components/commercial/conditions-form';
import { CommercialSettingsForm } from '@/components/commercial/settings-form';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Alert } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadCommercialSettingsPage } from '@/server/modules/commercial/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';

const S = COMMERCIAL_SCREEN_MESSAGES.settings;

/** Título da aba: o da página, ou o do 403 quando a leitura nega (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    () => loadCommercialSettingsPage(ctx),
    () => 'Configurações › Comercial',
  );
}

/**
 * `/painel/configuracoes/comercial` (ESPEC-FASES-2-4, G.2.1 e G.6): "Dados da contratada" (com a
 * numeração, que só aumenta) e "Condições padrão" dos orçamentos. Owner e admin editam
 * (`commercial.configure`); o gestor lê (`commercial.view`), sem os botões; criador e cliente →
 * 403. Enquanto ninguém salvou, os campos mostram os dados públicos da RecJota (`SITE`), com o
 * CNPJ em branco: o dono cadastra o número real. Sem CNPJ válido, um aviso diz que orçamento e
 * contrato não saem e o que fazer.
 */
export default async function CommercialSettingsPage() {
  const ctx = await requireAgencyContext();
  const view = await withPageErrors(() => loadCommercialSettingsPage(ctx));
  const back = canOpenAgencyArea(ctx, 'settings')
    ? { href: '/painel/configuracoes', label: 'Configurações' }
    : { href: COMMERCIAL_ROUTES.hub(), label: 'Comercial' };

  return (
    <>
      <BackLink href={back.href}>{back.label}</BackLink>
      <PageHeader titleOnMobile title={S.title} subtitle={S.subtitle} />
      <div className="mt-4 lg:mt-6">
        <PageFeedbackProvider>
          <div className="space-y-4">
            {!view.canEdit && (
              <p
                className="text-sm text-slate-600 dark:text-slate-300"
                data-testid="settings-readonly"
              >
                {S.readOnly}
              </p>
            )}
            {view.cnpjMissing && (
              <Alert type="error" live={false} data-testid="settings-cnpj-missing">
                {view.canEdit ? S.cnpjMissing : S.cnpjMissingReadOnly}
              </Alert>
            )}
            {view.cnpjInvalid && (
              <Alert type="error" live={false} data-testid="settings-cnpj-invalid">
                {view.canEdit ? S.cnpjInvalid : S.cnpjInvalidReadOnly}
              </Alert>
            )}
            {view.usingDefaults && view.canEdit && (
              <p className="text-sm text-slate-600 dark:text-slate-300">{S.usingDefaults}</p>
            )}
            <section
              className="card"
              aria-labelledby="contratada"
              data-testid="settings-contractor"
            >
              <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 id="contratada" className="text-sm font-semibold">
                  Dados da contratada
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Saem nos orçamentos e contratos. Os já enviados guardam os dados da época.
                </p>
              </header>
              <div className="p-4">
                <CommercialSettingsForm
                  action={salvarDadosDaContratada}
                  initial={view.fields}
                  canEdit={view.canEdit}
                  lockVersion={view.lockVersion}
                  year={view.year}
                  nextQuoteNumber={view.nextQuoteNumber}
                  nextContractNumber={view.nextContractNumber}
                  signerCandidates={view.signerCandidates}
                />
              </div>
            </section>
            <section className="card" aria-labelledby="condicoes" data-testid="settings-conditions">
              <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 id="condicoes" className="text-sm font-semibold">
                  Condições padrão
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Os orçamentos novos já começam com estes blocos; cada orçamento pode mudar os
                  seus.
                </p>
              </header>
              <div className="p-4">
                <DefaultConditionsForm
                  action={salvarCondicoesPadrao}
                  initial={view.conditions}
                  lockVersion={view.lockVersion}
                  canEdit={view.canEdit}
                />
              </div>
            </section>
          </div>
        </PageFeedbackProvider>
      </div>
    </>
  );
}
