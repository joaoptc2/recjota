import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState } from '@/components/ui/display';
import { requireClientContext } from '@/server/modules/shell/guards';

export const metadata: Metadata = { title: 'Relatórios' };

/** Provisória: a tela real substitui esta na Fase D (docs/ARQUITETURA.md, seção 13). */
export default async function PortalReportsPage() {
  await requireClientContext();
  return (
    <>
      <PageHeader variant="portal" title="Relatórios" subtitle="Como o perfil está indo" />
      <Card className="mt-5">
        <EmptyState title="Os relatórios chega em breve">
          Os números do Instagram e o relatório em PDF de cada mês vão ficar guardados aqui. O
          relatório do mês continua chegando por e-mail.
        </EmptyState>
      </Card>
    </>
  );
}
