import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { IntegrationHealthList } from '@/components/integrations/integration-health-list';
import { PageHeader } from '@/components/layout/page-header';
import { Stat } from '@/components/ui/display';
import { titleOrHttpInterrupt } from '@/server/lib/page-guards';
import { getIntegrationHealth } from '@/server/modules/instagram/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';

/** Título da aba: o da página, ou o do 403 para quem não abre a área (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertCanOpenAgencyArea(ctx, 'integrations'),
    () => 'Integrações',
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
