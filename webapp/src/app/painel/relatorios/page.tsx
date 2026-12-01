import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';

export const metadata: Metadata = { title: 'Relatórios' };

/** Provisória: a tela real substitui esta na Fase D (docs/ARQUITETURA.md, seção 13). */
export default async function ReportsPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'reports')) {
    forbidden();
  }
  return (
    <>
      <PageHeader title="Relatórios" subtitle="Métricas e relatórios em PDF" />
      <ComingSoon module="Os relatórios" phase="D">
        Métricas do Instagram, exportação em CSV e o PDF mensal com a marca da agência.
      </ComingSoon>
    </>
  );
}
