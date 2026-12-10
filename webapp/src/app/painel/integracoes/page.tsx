import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { titleOrHttpInterrupt } from '@/server/lib/page-guards';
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

/** Provisória: a tela real substitui esta na Fase C (docs/ARQUITETURA.md, seção 13). */
export default async function IntegrationsPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'integrations')) {
    forbidden();
  }
  return (
    <>
      <PageHeader
        title="Integrações"
        subtitle="Saúde das contas conectadas e histórico de publicação"
      />
      <ComingSoon module="A tela de integrações" verb="chega" phase="C">
        Contas do Instagram com validade do token, cota de publicação e histórico de cada conta.
      </ComingSoon>
    </>
  );
}
