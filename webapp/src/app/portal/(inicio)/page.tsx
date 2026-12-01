import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState } from '@/components/ui/display';
import { requireClientContext } from '@/server/modules/shell/guards';

export const metadata: Metadata = { title: 'Seu painel' };

/**
 * `/portal` fica num grupo de rotas para herdar o modelo de título do
 * layout do portal ("{tela} — {cliente}"): no Next, o `title.template` de um
 * layout não vale para a página do mesmo segmento.
 *
 * Provisória: a tela real substitui esta na Fase B (docs/ARQUITETURA.md, seção 13). */
export default async function PortalHomePage() {
  await requireClientContext();
  return (
    <>
      <PageHeader variant="portal" title="Seu painel" subtitle="O que precisa de você agora" />
      <Card className="mt-5">
        <EmptyState title="O seu painel chega em breve">
          Os posts que aguardam a sua aprovação e as próximas publicações aparecem aqui. Quando a
          equipe enviar um post para aprovação, você recebe um e-mail com link direto — sem precisar
          de senha.
        </EmptyState>
      </Card>
    </>
  );
}
