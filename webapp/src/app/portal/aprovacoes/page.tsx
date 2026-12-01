import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState } from '@/components/ui/display';
import { requireClientContext } from '@/server/modules/shell/guards';

export const metadata: Metadata = { title: 'Aprovações' };

/** Provisória: a tela real substitui esta na Fase B (docs/ARQUITETURA.md, seção 13). */
export default async function PortalApprovalsPage() {
  await requireClientContext();
  return (
    <>
      <PageHeader variant="portal" title="Aprovações" subtitle="O que precisa da sua decisão" />
      <Card className="mt-5">
        <EmptyState title="A fila de aprovações chega em breve">
          Aqui você vai aprovar, pedir ajustes ou reprovar os posts. Enquanto isso, use o link de
          aprovação que chega por e-mail.
        </EmptyState>
      </Card>
    </>
  );
}
