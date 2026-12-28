import { Card, EmptyState } from '@/components/ui/display';

/** Fase da nova versão em que um módulo chega (docs/ARQUITETURA.md, seção 13). */
export type ArrivalPhase = 'B' | 'C' | 'D';

/**
 * O que chega e em que fase. O verbo vem de quem chama, concordando com o
 * sujeito: "A tela de integrações chega…", mas "Os relatórios chegam…" e
 * "A exportação e a exclusão de dados chegam…" (sujeito no plural ou
 * composto). Um verbo fixo no componente errava a concordância (B-29).
 */
export interface Arrival {
  module: string;
  verb: 'chega' | 'chegam';
  phase: ArrivalPhase;
}

/** Título do bloco "em breve": "{módulo} {chega|chegam} na Fase {X} da nova versão". */
export function arrivalTitle({ module, verb, phase }: Arrival): string {
  return `${module} ${verb} na Fase ${phase} da nova versão`;
}

/**
 * Página provisória de um módulo que ainda não foi portado do Laravel.
 * Será substituída pela tela real na fase indicada (docs/ARQUITETURA.md,
 * seção 13). Diz o próximo passo: usar o sistema atual enquanto isso.
 */
export function ComingSoon({
  module,
  verb,
  phase,
  children,
}: Arrival & {
  children: React.ReactNode;
}) {
  return (
    <Card className="mt-4 lg:mt-6">
      <EmptyState title={arrivalTitle({ module, verb, phase })}>
        <p>{children}</p>
        <p className="mt-2">
          Enquanto isso, faça esta tarefa no sistema atual: nada do que está lá foi alterado.
        </p>
      </EmptyState>
    </Card>
  );
}
