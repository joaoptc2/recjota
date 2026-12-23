/**
 * Fase 1, o organizador (docs/PRODUTO.md; ARQUITETURA §34): a publicação automática no Instagram
 * e tudo que depende dela ficam atrás de `INSTAGRAM_ENABLED` (padrão: desligado). Com ela
 * desligada a equipe posta à mão no Instagram e marca o post como publicado no sistema.
 *
 * Código puro (servidor e testes): a lista das rotinas que só existem para a publicação
 * automática e os textos de quando elas estão desligadas de propósito.
 */

/**
 * Rotinas agendadas do worker (`src/server/jobs/schedulers.ts`) que só fazem sentido com a
 * publicação automática ligada: o despacho e a checagem dos containers, a renovação dos tokens
 * do Instagram, a coleta das métricas e o relatório mensal (que é feito das métricas). Com a
 * flag desligada elas não são registradas, e o `syncSchedulers` tira do Redis as que já estavam
 * lá. O rótulo é o que a Saúde do sistema mostra.
 */
export const INSTAGRAM_ROUTINES = Object.freeze([
  { id: 'despachar-publicacoes', label: 'Despachar publicações' },
  { id: 'checar-containers', label: 'Checar containers do Instagram' },
  { id: 'renovar-tokens', label: 'Renovar tokens do Instagram' },
  { id: 'coletar-metricas-contas', label: 'Coletar métricas das contas' },
  { id: 'coletar-metricas-posts', label: 'Coletar métricas dos posts' },
  { id: 'relatorios-mensais', label: 'Relatório mensal por e-mail' },
] as const);

export type InstagramRoutineId = (typeof INSTAGRAM_ROUTINES)[number]['id'];

const INSTAGRAM_ROUTINE_IDS: ReadonlySet<string> = new Set(
  INSTAGRAM_ROUTINES.map((routine) => routine.id),
);

/** A rotina só existe para a publicação automática? */
export function isInstagramRoutine(id: string): boolean {
  return INSTAGRAM_ROUTINE_IDS.has(id);
}

/**
 * As rotinas que o worker registra: todas com a publicação automática ligada; sem as de
 * `INSTAGRAM_ROUTINES` com ela desligada. Mantém a ordem e não muda a lista recebida.
 */
export function routinesForInstagramMode<T extends { id: string }>(
  definitions: readonly T[],
  instagramEnabled: boolean,
): T[] {
  return instagramEnabled
    ? [...definitions]
    : definitions.filter((definition) => !isInstagramRoutine(definition.id));
}

export const INSTAGRAM_MODE_TEXT = Object.freeze({
  /** Situação de uma rotina desligada de propósito, na Saúde do sistema. */
  routineOff: 'Desligada (publicação automática desligada)',
  /** Valor curto do cartão "Tokens vencendo" com a flag desligada. */
  statOff: 'Desligada',
  statOffHint: 'publicação automática desligada',
  routinesTitle: 'Rotinas do Instagram',
  /** Rotas do Instagram (OAuth, conectar) abertas com a flag desligada: 404. */
  routeOffTitle: 'Conexão com o Instagram desligada',
  routeOffHappened:
    'A publicação automática no Instagram está desligada neste servidor, então não há conta para conectar.',
  routeOffTodo:
    'Poste direto no Instagram e marque o post como publicado no sistema. Para conectar contas, quem administra o servidor precisa ligar INSTAGRAM_ENABLED com um app da Meta aprovado.',
  routinesIntro:
    'A publicação automática no Instagram está desligada neste servidor: a equipe posta direto no Instagram e marca cada post como publicado. Estas rotinas não rodam de propósito, e isso não é falha.',
} as const);

/**
 * A opção `auto_publish_on_approval` do cliente nos dois modos. Com a publicação automática, o
 * post aprovado vai para a fila de publicação (o texto do Laravel). Sem ela (o organizador) a
 * mesma opção só leva o post aprovado a "Agendado" — na data planejada, ou na hora da aprovação
 * se não tiver data (`schedulePostAfterApproval`) — e nada sai sozinho: prometer "fila de
 * publicação" seria falso (revisão da Fase 1, ARQUITETURA §34).
 */
export function autoPublishOnApprovalLabels(instagramEnabled: boolean): {
  /** Rótulo curto da página do cliente. */
  short: string;
  /** Rótulo da caixa no formulário "Configuração de aprovação". */
  checkbox: string;
} {
  return instagramEnabled
    ? {
        short: 'Publicar ao aprovar',
        checkbox: 'Publicar ao aprovar: o post aprovado já vai para a fila de publicação',
      }
    : {
        short: 'Agendar ao aprovar',
        checkbox:
          'Agendar ao aprovar: o post aprovado vai direto para "Agendado", na data planejada (sem data, na hora da aprovação)',
      };
}
