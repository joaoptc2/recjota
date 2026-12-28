import { PostStatus } from '../enums/post-status';
import { APPROVAL_MESSAGES, approvalRoute } from './approvals';

/**
 * Regras puras da fila de aprovação (`/painel/aprovacoes` e
 * `/portal/aprovacoes`, `ApprovalQueue` do Laravel) e do portal do cliente:
 * filtros, o que o cliente enxerga, o botão de envio que cabe em cada
 * situação e os textos das telas. Código puro (servidor e navegador).
 * Decisões em docs/ARQUITETURA.md, seção 22.
 */

/** Fila da agência (com cliente, envio e links) ou do portal (decisão do cliente). */
export type QueueArea = 'agency' | 'portal';

/** Parâmetro do filtro na URL (`#[Url] filtro` do Laravel, TELAS-424). */
export const QUEUE_FILTER_PARAM = 'filtro';

export const QUEUE_FILTERS = ['pendentes', 'ajustes', 'reprovados', 'prontos'] as const;
export type QueueFilter = (typeof QUEUE_FILTERS)[number];

/** "Pendentes" é o padrão e não aparece na URL. */
export const DEFAULT_QUEUE_FILTER: QueueFilter = 'pendentes';

export const QUEUE_FILTER_LABELS: Readonly<Record<QueueFilter, string>> = Object.freeze({
  pendentes: 'Pendentes',
  ajustes: 'Com ajustes',
  reprovados: 'Reprovados',
  prontos: 'Aprovados',
});

/**
 * Valor do `?filtro=`: um dos quatro, senão "Pendentes". No Laravel o valor
 * desconhecido (link editado à mão) tirava o filtro de status e a lista
 * mostrava tudo — no portal, até rascunhos e posts em revisão interna
 * (APROVACAO-204, TELAS-424). Aqui ele vale como o padrão, com a aba marcada.
 */
export function parseQueueFilter(value: unknown): QueueFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' && (QUEUE_FILTERS as readonly string[]).includes(raw.trim())
    ? (raw.trim() as QueueFilter)
    : DEFAULT_QUEUE_FILTER;
}

/**
 * Situações que o cliente nunca vê no portal: o rascunho e a revisão
 * interna são trabalho da equipe ("Rascunho: só a equipe vê", manual do
 * Laravel). No Laravel o portal listava "Em revisão interna" em "Pendentes"
 * (sem botões, mas com o campo de comentário) e abria qualquer post do
 * cliente pelo ULID (APROVACAO-201, APROVACAO-328, TELAS-240).
 */
export const CLIENT_HIDDEN_STATUSES: readonly PostStatus[] = Object.freeze([
  PostStatus.Draft,
  PostStatus.InReview,
]);

export function isPostVisibleToClient(status: PostStatus): boolean {
  return !CLIENT_HIDDEN_STATUSES.includes(status);
}

/**
 * Situações de cada filtro (APROVACAO-122): "Pendentes" = aguardando o
 * cliente e, só na agência, em revisão interna; "Com ajustes", "Reprovados"
 * e "Aprovados" (aprovado e agendado). Nenhum filtro lista rascunho, falha,
 * publicando, publicado ou cancelado (APROVACAO-297).
 */
export function queueFilterStatuses(filter: QueueFilter, area: QueueArea): PostStatus[] {
  switch (filter) {
    case 'ajustes':
      return [PostStatus.ChangesRequested];
    case 'reprovados':
      return [PostStatus.Rejected];
    case 'prontos':
      return [PostStatus.Approved, PostStatus.Scheduled];
    default:
      return area === 'agency'
        ? [PostStatus.AwaitingClient, PostStatus.InReview]
        : [PostStatus.AwaitingClient];
  }
}

/**
 * O cartão da agência tem botão de envio só nestas situações (APROVACAO-094):
 * aguardando o cliente (reenviar), em revisão interna (mandar ao cliente) e
 * ajustes solicitados (mandar de novo). Reprovado não: o conteúdo precisa
 * mudar antes (o composer o reenvia passando por rascunho).
 */
export function canSendFromQueue(status: PostStatus): boolean {
  return (
    status === PostStatus.AwaitingClient ||
    status === PostStatus.InReview ||
    status === PostStatus.ChangesRequested
  );
}

/**
 * Texto do botão de envio conforme o caminho (`approvalRoute`), igual na
 * página do post e na fila: "Enviar para revisão interna" (ajustes com
 * revisão interna), "Enviar ao cliente" (saindo da revisão interna),
 * "Reenviar link"/"Gerar link" (aguardando, com pedido; sem aprovador sai um
 * link para mandar à mão) e "Enviar para aprovação". `null` = sem envio.
 */
export function approvalSendLabel(
  status: PostStatus,
  internalReview: boolean,
  hasPending: boolean,
  hasApprovers: boolean,
): string | null {
  const route = approvalRoute(status, internalReview);
  if (route.kind === 'refused') {
    return null;
  }
  if (route.kind === 'internal_review') {
    return 'Enviar para revisão interna';
  }
  if (status === PostStatus.InReview) {
    return 'Enviar ao cliente';
  }
  if (status === PostStatus.AwaitingClient && hasPending) {
    return hasApprovers ? 'Reenviar link' : 'Gerar link';
  }
  return 'Enviar para aprovação';
}

/** "{tipo} · {data ou 'sem data'}" do cartão da fila (APROVACAO-127). */
export function queueMetaLine(typeLabel: string, scheduledLabel: string | null): string {
  return `${typeLabel} · ${scheduledLabel ?? 'sem data'}`;
}

/** "{tipo} · previsto para {data}" do portal; sem data, "data a combinar" (APROVACAO-314). */
export function portalMetaLine(typeLabel: string, scheduledLabel: string | null): string {
  return scheduledLabel === null
    ? `${typeLabel} · data a combinar`
    : `${typeLabel} · previsto para ${scheduledLabel}`;
}

/**
 * Faixa do painel do portal (APROVACAO-132, APROVACAO-331): quem decide lê
 * "aguarda sua aprovação"; o visualizador (sem `approvals.decide`), que não
 * decide em lugar nenhum, lê só que o post aguarda aprovação.
 */
export function portalAwaitingTitle(count: number, canDecide: boolean): string {
  const posts = count === 1 ? `${count} post aguarda` : `${count} posts aguardam`;
  return canDecide ? `${posts} sua aprovação` : `${posts} aprovação`;
}

/**
 * "O prazo mais próximo é {data}." (APROVACAO-132); vencido, diz que venceu
 * (no Laravel a mesma frase saía com uma data passada, APROVACAO-195).
 */
export function portalDeadlineLine(dueLabel: string, overdue: boolean): string {
  return overdue
    ? `Um prazo já venceu em ${dueLabel}: decida assim que puder.`
    : `O prazo mais próximo é ${dueLabel}.`;
}

/**
 * Dica de "Publicados no mês" do portal (TELAS-224, a mesma solução do
 * "Volume publicado no mês" do painel): o rótulo é o mês no fuso do cliente
 * do portal, e cada cliente conta o mês no **próprio** fuso. Perto da virada,
 * com clientes em fusos diferentes, o mês de algum deles já é outro (ou ainda
 * é o anterior): a dica diz qual mês conta para quem, para a soma não ficar
 * sob o rótulo de um mês só. Sem diferença, só o mês.
 */
export function portalMonthHint(
  monthLabel: string,
  otherMonths: ReadonlyArray<{ monthLabel: string; clientNames: readonly string[] }>,
): string {
  if (otherMonths.length === 0) {
    return monthLabel;
  }
  const others = otherMonths
    .map((other) => `${other.monthLabel} para ${listInPortuguese(other.clientNames)}`)
    .join('; ');
  return `${monthLabel}; ${others}, no fuso do cliente`;
}

function listInPortuguese(names: readonly string[]): string {
  if (names.length <= 1) {
    return names[0] ?? '';
  }
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
}

export const QUEUE_MESSAGES = Object.freeze({
  emptyTitle: 'Nada nesta lista',
  emptyPending:
    'Quando um post for enviado para aprovação, ele aparece aqui com o prazo de decisão.',
  emptyOther: 'Troque o filtro acima para ver outras situações.',
  overdueTitle: (count: number) => `${count} post(s) passaram do prazo de decisão`,
  overdueHint: 'Reenviar o link costuma resolver mais rápido do que esperar.',
  approveAllConfirm: 'Aprovar todos os posts pendentes?',
  approveAllDescription: (count: number, remaining = 0) =>
    remaining > 0
      ? `Os ${count} primeiros posts desta lista que aguardam a sua decisão ficam aprovados, e a equipe é avisada. Os outros ${remaining} ficam para um próximo "Aprovar todos".`
      : count === 1
        ? 'O post desta lista que aguarda a sua decisão fica aprovado, e a equipe é avisada.'
        : `Os ${count} posts desta lista que aguardam a sua decisão ficam aprovados, e a equipe é avisada.`,
  /**
   * Aguardando o cliente sem pedido da versão atual (editado depois de
   * aprovado, APROVACAO-285), para quem recebe o e-mail do pedido
   * (`client_admin` no vínculo com o cliente, `approversOf`).
   */
  waitingResendPortal:
    'A equipe alterou este post e ainda vai reenviar o pedido de aprovação. Você recebe um e-mail quando ele chegar.',
  /** O mesmo caso para quem não recebe o e-mail do pedido (o visualizador, `client_viewer`). */
  waitingResendPortalViewer:
    'A equipe alterou este post e ainda vai reenviar o pedido de aprovação. Quem aprova pelo cliente recebe um e-mail quando ele chegar; o post continua aqui para você acompanhar.',
  waitingResendAgency:
    'Este post voltou para o cliente sem pedido aberto (foi alterado depois de aprovado): use o botão de envio para mandar o link.',
  /** O mesmo caso para quem não envia para aprovação (o criador, sem `approvals.request`, B-18). */
  waitingResendAgencyNoSend:
    'Este post voltou para o cliente sem pedido aberto (foi alterado depois de aprovado). Seu papel não envia para aprovação: avise um gestor para reenviar o link.',
  /** Visualizador do cliente (`client_viewer`): acompanha, não decide (APROVACAO-095). */
  viewerNote: 'Quem aprova pelo cliente decide este post; você acompanha por aqui.',
  decisionNotePlaceholder: 'Obrigatório para reprovar ou pedir ajustes.',
  /** A situação mudou por fora: a fila é relida na mesma resposta (`refresh()`). */
  refreshHint: 'A lista foi atualizada com a situação atual.',
  versionChangedOnScreen: (version: number) =>
    `Este post foi alterado depois que a tela abriu (agora está na versão ${version}): confira a versão nova antes de decidir.`,
  approveAllSkipped: (count: number) =>
    `${count} post(s) mudaram desde que a lista abriu e não foram aprovados: confira a versão nova de cada um e decida um por um.`,
  approveAllLeftOut: (count: number) =>
    `${count} post(s) da lista já não aguardavam a sua decisão (decididos pelo link ou retirados pela equipe) e ficaram de fora.`,
  connectionLost:
    'Sem conexão com o servidor: não deu para confirmar se a ação chegou. Confira a conexão e atualize a página antes de tentar de novo.',
  // Portal: painel e página do post
  portalNothingAwaiting: 'Nada esperando por você',
  portalNothingAwaitingHint:
    'Quando a equipe enviar um post para aprovação, você recebe um e-mail com link direto — sem precisar de senha.',
  portalNoUpcoming: 'Nenhuma publicação agendada',
  portalNoUpcomingHint: 'Assim que a equipe agendar conteúdo aprovado, ele aparece aqui.',
  portalNoComments: 'Nenhum comentário ainda',
  portalNoCommentsHint: 'Escreva abaixo para falar com a equipe.',
  /** Só para quem decide um post com pedido pendente da versão atual (`portalNoCommentsHintFor`). */
  portalNoCommentsDecideHint: 'Para aprovar, pedir ajustes ou reprovar, use Aprovações.',
  portalPostInPreparation:
    'Este post ainda está em preparação pela equipe. Ele aparece aqui quando for enviado para você.',
  portalArchivedClient:
    'Este perfil não está mais ativo no sistema. Se acha que é um engano, fale com a agência.',
  portalNoClientTitle: 'Nenhum perfil vinculado à sua conta',
  portalNoClientHint: 'Peça à agência para vincular seu usuário ao cliente certo.',
});

/**
 * Recusa da fila porque a situação mudou por fora (outra pessoa decidiu, a
 * equipe editou): a fila já foi relida, e a frase do Laravel ganha isso.
 */
export function withRefreshHint(message: string): string {
  return message === APPROVAL_MESSAGES.notAwaiting || message === APPROVAL_MESSAGES.alreadyDecided
    ? `${message} ${QUEUE_MESSAGES.refreshHint}`
    : message;
}

/**
 * Estado vazio dos comentários na página "Post para revisão": o caminho para decidir só aparece
 * para quem pode decidir **este** post agora (`decideHref`: aguardando, com pedido pendente da
 * versão atual e a permissão de decidir). O visualizador do cliente, que não decide em lugar
 * nenhum, e o aprovador num post sem pedido (já publicado, editado depois de aprovado) leem só o
 * convite para comentar.
 */
export function portalNoCommentsHintFor(canDecideNow: boolean): string {
  return canDecideNow
    ? `${QUEUE_MESSAGES.portalNoCommentsHint} ${QUEUE_MESSAGES.portalNoCommentsDecideHint}`
    : QUEUE_MESSAGES.portalNoCommentsHint;
}

/**
 * Rótulo do caminho para Aprovações na faixa de "Seu painel": "Decidir" só quando há o que
 * decidir agora (quem decide, com algum post aguardando com pedido pendente da versão atual);
 * senão "Ver" — o visualizador, e o post aprovado e editado depois que a equipe ainda vai
 * reenviar (APROVACAO-285: em Aprovações ele não tem botão de decisão).
 */
export function portalApprovalsLinkLabel(canDecideNow: boolean): string {
  return canDecideNow ? 'Decidir em Aprovações' : 'Ver em Aprovações';
}
