import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';

export const metadata: Metadata = { title: 'Aprovações' };

/** Provisória: a tela real substitui esta na Fase B (docs/ARQUITETURA.md, seção 13). */
export default async function ApprovalsPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'approvals')) {
    forbidden();
  }
  return (
    <>
      <PageHeader title="Aprovações" subtitle="Todos os clientes" />
      <ComingSoon module="A fila de aprovação" phase="B">
        Envio do link mágico ao cliente, decisões, comentários internos e lembretes de prazo.
      </ComingSoon>
    </>
  );
}
