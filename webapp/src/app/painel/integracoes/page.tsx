import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { CloudOverviewList } from '@/components/integrations/cloud-overview';
import { IntegrationHealthList } from '@/components/integrations/integration-health-list';
import { PageHeader } from '@/components/layout/page-header';
import { Stat } from '@/components/ui/display';
import { instagramEnabled } from '@/server/lib/features';
import { titleOrHttpInterrupt } from '@/server/lib/page-guards';
import { getCloudOverview } from '@/server/modules/cloud/queries';
import { getIntegrationHealth } from '@/server/modules/instagram/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
import type { CloudOverview } from '@/shared/cloud-view';

/** Título da aba: o da página, ou o do 403 para quem não abre a área (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertCanOpenAgencyArea(ctx, 'integrations'),
    () => 'Integrações',
  );
}

/**
 * Integrações com a publicação automática desligada (Fase 1, ARQUITETURA §34): sem a saúde das
 * contas do Instagram (nem tokens, cota ou histórico do motor); só o Google Drive e o OneDrive
 * dos clientes que a pessoa alcança, com os três indicadores e a lista de conexões.
 */
function CloudIntegrationsPage({ overview }: { overview: CloudOverview }) {
  const { stats } = overview;
  return (
    <>
      <PageHeader title="Integrações" subtitle="Google Drive e OneDrive conectados aos clientes" />
      <div className="mt-4 space-y-6 lg:mt-6">
        <p className="text-sm text-slate-600 dark:text-slate-400" data-testid="instagram-off-note">
          A publicação automática está desligada neste servidor: a equipe posta direto no Instagram
          e marca cada post como publicado. As nuvens continuam importando arquivos para a
          biblioteca.
        </p>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
          <Stat label="Conexões" value={stats.total} hint="dos clientes que você alcança" />
          <Stat
            label="Saudáveis"
            value={stats.healthy}
            tone={stats.needReconnect === 0 ? 'good' : 'default'}
            hint="importando normalmente"
          />
          <Stat
            label="Precisam reconectar"
            value={stats.needReconnect}
            tone={stats.needReconnect === 0 ? 'good' : 'alert'}
            hint="reconecte na página do cliente"
          />
        </div>
        <section className="card min-w-0 overflow-hidden" aria-labelledby="arquivos-na-nuvem">
          <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <h2 id="arquivos-na-nuvem" className="text-sm font-semibold">
              Arquivos na nuvem
            </h2>
          </header>
          <CloudOverviewList overview={overview} />
        </section>
      </div>
    </>
  );
}

/**
 * Saúde das integrações (`/painel/integracoes`, INSTAGRAM-175 a INSTAGRAM-182, TELAS-164 a
 * TELAS-167): só agência com `integrations.manage` (criador → 403; usuário do portal vai para
 * `/portal` pelo layout). Quatro indicadores, uma linha por conta dos clientes que a pessoa
 * alcança (semáforo, validade do token, cota da janela ou "indisponível", último erro) e o
 * histórico das últimas 20 chamadas do motor. Tela técnica, só da agência (seção 24).
 */
export default async function IntegrationsPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'integrations')) {
    forbidden();
  }
  if (!instagramEnabled()) {
    return <CloudIntegrationsPage overview={await getCloudOverview(ctx)} />;
  }
  const health = await getIntegrationHealth(ctx);
  const { stats } = health;
  return (
    <>
      <PageHeader
        title="Integrações"
        subtitle="Saúde das contas conectadas e histórico de publicação"
      />
      <PageFeedbackProvider>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 lg:mt-6 lg:grid-cols-4">
          <Stat
            label="Contas"
            value={stats.total}
            hint="conectadas aos clientes que você alcança"
          />
          <Stat
            label="Saudáveis"
            value={stats.healthy}
            tone={stats.needReconnect === 0 ? 'good' : 'default'}
            hint="publicando normalmente"
          />
          <Stat
            label="Precisam reconectar"
            value={stats.needReconnect}
            tone={stats.needReconnect === 0 ? 'good' : 'alert'}
            hint="token expirado, revogado ou com erro"
          />
          <Stat
            label="Token vence em < 7 dias"
            value={stats.expiringSoon}
            tone={stats.expiringSoon === 0 ? 'good' : 'warn'}
            hint="a renovação automática tenta antes"
          />
        </div>
        <div className="card mt-6 min-w-0 overflow-hidden">
          <IntegrationHealthList accounts={health.accounts} />
        </div>
      </PageFeedbackProvider>
    </>
  );
}
