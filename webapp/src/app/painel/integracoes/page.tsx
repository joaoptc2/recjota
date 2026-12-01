import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';

export const metadata: Metadata = { title: 'Integrações' };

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
      <ComingSoon module="A tela de integrações" phase="C">
        Contas do Instagram com validade do token, cota de publicação e histórico de cada conta.
      </ComingSoon>
    </>
  );
}
