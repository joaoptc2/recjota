import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';

export const metadata: Metadata = { title: 'Tarefas' };

/** Provisória: a tela real substitui esta na Fase B (docs/ARQUITETURA.md, seção 13). */
export default async function TasksPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'tasks')) {
    forbidden();
  }
  return (
    <>
      <PageHeader title="Tarefas" subtitle="Todos os clientes" />
      <ComingSoon module="O quadro de tarefas" phase="B">
        A fazer, em andamento e concluídas, por cliente e por responsável.
      </ComingSoon>
    </>
  );
}
