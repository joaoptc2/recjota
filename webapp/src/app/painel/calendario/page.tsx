import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { ComingSoon } from '@/components/layout/coming-soon';
import { PageHeader } from '@/components/layout/page-header';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { canOpenAgencyArea } from '@/server/modules/shell/navigation';

export const metadata: Metadata = { title: 'Calendário' };

/** Provisória: a tela real substitui esta na Fase B (docs/ARQUITETURA.md, seção 13). */
export default async function CalendarPage() {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'calendar')) {
    forbidden();
  }
  return (
    <>
      <PageHeader title="Calendário" subtitle="Todos os clientes" />
      <ComingSoon module="O calendário editorial" phase="B">
        Mês, semana, lista e grade do feed, com arrastar para reagendar também no celular.
      </ComingSoon>
    </>
  );
}
