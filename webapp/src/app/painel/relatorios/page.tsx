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
    async () => assertCanOpenAgencyArea(ctx, 'reports'),
    () => 'Relatórios',
  );
}

/** Provisória: a tela real substitui esta na Fase D (docs/ARQUITETURA.md, seção 13). */
export default async function ReportsPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'reports')) {
    forbidden();
  }
  return (
    <>
      <PageHeader title="Relatórios" subtitle="Métricas e relatórios em PDF" />
      <ComingSoon module="Os relatórios" verb="chegam" phase="D">
        Métricas do Instagram, exportação em CSV e o PDF mensal com a marca da agência.
      </ComingSoon>
    </>
  );
}
