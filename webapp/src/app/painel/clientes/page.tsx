import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';

export const metadata: Metadata = { title: 'Clientes' };

/** Provisória: a tela real substitui esta na Fase B (docs/ARQUITETURA.md, seção 13). */
export default async function ClientsPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'clients')) {
    forbidden();
  }
  return (
    <>
      <PageHeader title="Clientes" subtitle="Perfis atendidos pela agência" />
      <ComingSoon module="A lista de clientes" phase="B">
        Cada cliente com as contas conectadas, a equipe com acesso e os dados de LGPD.
      </ComingSoon>
    </>
  );
}
