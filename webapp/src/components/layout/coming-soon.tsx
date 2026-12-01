import { Card, EmptyState } from '@/components/ui/display';

/**
 * Página provisória de um módulo que ainda não foi portado do Laravel.
 * Será substituída pela tela real na fase indicada (docs/ARQUITETURA.md,
 * seção 13). Diz o próximo passo: usar o sistema atual enquanto isso.
 */
export function ComingSoon({
  module,
  phase,
  children,
}: {
  module: string;
  phase: 'B' | 'C' | 'D';
  children: React.ReactNode;
}) {
  return (
    <Card className="mt-4 lg:mt-6">
      <EmptyState title={`${module} chega na Fase ${phase} da nova versão`}>
        <p>{children}</p>
        <p className="mt-2">
          Enquanto isso, faça esta tarefa no sistema atual: nada do que está lá foi alterado.
        </p>
      </EmptyState>
    </Card>
  );
}
