import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';

export const metadata: Metadata = { title: 'Painel' };

/** Provisória: a tela real substitui esta na Fase B (docs/ARQUITETURA.md, seção 13). */
export default async function DashboardPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'dashboard')) {
    forbidden();
  }
  return (
    <>
      <PageHeader title="Painel" subtitle="O que exige ação agora" />
      <ComingSoon module="O painel da agência" phase="B">
        Os posts travados com o cliente, as publicações com falha e as contas que vão parar de
        publicar aparecem aqui.
      </ComingSoon>
    </>
  );
}
