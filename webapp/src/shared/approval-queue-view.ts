import type {
  ApprovalLinkRowView,
  ClientRoundsView,
  ReviewCommentFields,
  ReviewDelivery,
  WhatChangedView,
} from './approvals-view';
import type { PostStatus } from './enums/post-status';
import {
  DEFAULT_QUEUE_FILTER,
  QUEUE_FILTER_PARAM,
  type QueueArea,
  type QueueFilter,
} from './rules/approval-queue';

/**
 * Formas que o servidor entrega à fila de aprovação e às telas do portal
 * (só ULID, nunca id inteiro; o token do link mágico só no retorno da
 * emissão) e os endereços delas. Código puro: os componentes cliente
 * importam daqui, não de `src/server`.
 */

export const PORTAL_ROUTES = Object.freeze({
  home: '/portal',
  approvals: '/portal/aprovacoes',
  reports: '/portal/relatorios',
  post: (ulid: string) => `/portal/posts/${encodeURIComponent(ulid)}`,
});

export const AGENCY_QUEUE_PATH = '/painel/aprovacoes';

/** Id do cartão na fila (âncora do "Decidir em Aprovações" da página do post do portal). */
export function queueCardId(postUlid: string): string {
  return `post-${postUlid}`;
}

/**
 * Endereço da fila com o cliente e o filtro (o padrão "Pendentes" não vai
 * para a URL) e, opcionalmente, o post a abrir (`?post=<ulid>#post-<ulid>`).
 */
export function queueHref(
  area: QueueArea,
  state: { cliente?: string | null; filtro?: QueueFilter | null; post?: string | null } = {},
): string {
  const params = new URLSearchParams();
  if (area === 'agency' && state.cliente) {
    params.set('cliente', state.cliente);
  }
  if (state.filtro && state.filtro !== DEFAULT_QUEUE_FILTER) {
    params.set(QUEUE_FILTER_PARAM, state.filtro);
  }
  if (state.post) {
    params.set('post', state.post);
  }
  const base = area === 'agency' ? AGENCY_QUEUE_PATH : PORTAL_ROUTES.approvals;
  const query = params.toString();
  const hash = state.post ? `#${queueCardId(state.post)}` : '';
  return `${query === '' ? base : `${base}?${query}`}${hash}`;
}

/** Mídia de um cartão (rota autenticada com a policy; o visitante do portal tem sessão). */
export interface QueueMedia {
  key: string;
  thumbUrl: string | null;
  previewUrl: string | null;
  isVideo: boolean;
  alt: string;
  /** "Processando…" ou "Sem miniatura" quando não há imagem. */
  placeholder: string | null;
  // Revisão de vídeo (ESPEC-FASE-5, trilha V)
  /** ULID da mídia (o comentário com tempo guarda e manda). */
  ulid: string;
  /** Vídeo pela rota autenticada (`original`, com `Range`); `null` na foto ou sem arquivo. */
  videoUrl: string | null;
  durationMs: number | null;
}

export interface QueueComment extends ReviewCommentFields {
  key: string;
  authorName: string;
  body: string;
  isInternal: boolean;
  version: number | null;
  createdAtLabel: string;
}

export interface QueueCard {
  postUlid: string;
  version: number;
  status: PostStatus;
  statusLabel: string;
  statusClasses: string;
  /** Nome do cliente no cartão (sempre na agência; no portal só com mais de um cliente). */
  clientName: string | null;
  /** Legenda cortada em 160 ("Sem legenda."). */
  captionExcerpt: string;
  /** Legenda completa do painel expandido (vazia quando não há, como no Laravel). */
  caption: string;
  metaLine: string;
  /** "responder até {data}" do pedido pendente da versão atual. */
  dueLine: string | null;
  overdue: boolean;
  media: QueueMedia[];
  /** Página do post no painel ("Ver post"; só na agência). */
  postHref: string | null;
  /** Botão de envio da agência (texto conforme o caminho), ou `null`. */
  sendLabel: string | null;
  /** Quem vê pode decidir agora (permissão, aguardando o cliente, pedido da versão atual). */
  canDecide: boolean;
  /**
   * Quem vê pode comentar neste post (`postPolicy.comment`, ESPEC-FASE-5 A.6): no portal, quem só
   * acompanha o cliente não comenta.
   */
  canComment: boolean;
  /** "Comentários de revisores (N)" acima dos botões da decisão (A-D11); `null` sem decisão. */
  reviewerComments: number | null;
  /** Aguardando o cliente sem pedido da versão atual: o texto que explica (APROVACAO-285). */
  waitingNote: string | null;
  comments: QueueComment[];
  /** "Links enviados" do post (só na agência, para quem gere os links): Revogar e Reemitir. */
  links: ApprovalLinkRowView[];
  // Revisão de vídeo (ESPEC-FASE-5, trilha V)
  /** Selo "Rodada 2 de 2" / "Rodada extra" (só na agência, com limite combinado). */
  roundBadge: string | null;
  /** "V2" da entrega atual, ou `null` antes do primeiro envio. */
  deliveryLabel: string | null;
  /** Contador e aviso de rodada extra como o cliente vê (portal; vazio na agência). */
  rounds: ClientRoundsView;
}

export interface QueueFilterLink {
  value: QueueFilter;
  label: string;
  href: string;
  current: boolean;
}

export interface ApprovalQueuePage {
  area: QueueArea;
  /** Cliente escolhido no seletor (agência) — `null` = todos. */
  client: { ulid: string; name: string } | null;
  clientOptions: Array<{ ulid: string; name: string }>;
  seesEveryClient: boolean;
  /** Sem nenhum cliente acessível (estado vazio próprio). */
  hasClients: boolean;
  filter: QueueFilter;
  filters: QueueFilterLink[];
  cards: QueueCard[];
  /** Faixa "{n} post(s) passaram do prazo de decisão" (só na agência). */
  overdueCount: number;
  /**
   * "Aprovar todos" (portal, aprovador, "Pendentes", algo a decidir): os posts e versões da tela,
   * no máximo `APPROVE_ALL_MAX_ITEMS` (os primeiros da lista).
   */
  approveAll: Array<{ postUlid: string; version: number }> | null;
  /** Decidíveis além do limite do "Aprovar todos" (o diálogo diz que ficam para a próxima). */
  approveAllRemaining: number;
  /** O que o seletor de cliente mantém ao trocar (o filtro). */
  clientSelectorKeep: Record<string, string>;
  canComment: boolean;
  canCommentInternally: boolean;
  /** Post aberto ao chegar (`?post=<ulid>`), se estiver na lista. */
  openPostUlid: string | null;
  /** Visualizador do cliente: acompanha sem decidir (texto no cartão). */
  viewerOnly: boolean;
}

/** Cartão do painel do portal (posts aguardando e próximas publicações). */
export interface PortalPostItem {
  postUlid: string;
  href: string;
  captionExcerpt: string;
  metaLine: string;
  statusLabel: string;
  statusClasses: string;
  clientName: string | null;
}

export interface PortalHomePage {
  hasClients: boolean;
  canDecide: boolean;
  awaiting: PortalPostItem[];
  /** Título da faixa ("{n} posts aguardam sua aprovação"). */
  awaitingTitle: string | null;
  /** "O prazo mais próximo é {data}." (ou o vencido). */
  deadlineLine: string | null;
  upcoming: Array<PortalPostItem & { scheduledLabel: string }>;
  /** Indicadores: `null` sem cliente vinculado (não há dado; nunca zero inventado). */
  upcomingCount: number | null;
  publishedThisMonth: number | null;
  /** Mês do indicador, no fuso do cliente do portal ("dezembro de 2026"). */
  monthLabel: string;
  /**
   * A dica do indicador: o mês e, perto da virada, o mês que conta para os
   * clientes em que ele é outro ("janeiro de 2027; fevereiro de 2027 para
   * Tóquio, no fuso do cliente"; `portalMonthHint`).
   */
  monthHint: string;
  approvalsHref: string | null;
  /**
   * "Avisos neste aparelho" (Web Push): só para quem decide, com cliente
   * (quem recebe o aviso de post aguardando aprovação). `publicKey` nulo = push
   * desligado no servidor.
   */
  push: { publicKey: string | null } | null;
}

export interface PortalPostPage {
  postUlid: string;
  clientName: string;
  showClientName: boolean;
  statusLabel: string;
  statusClasses: string;
  scheduledLine: string;
  caption: string;
  metaLine: string;
  media: QueueMedia[];
  comments: QueueComment[];
  canComment: boolean;
  /** "Decidir em Aprovações": quem decide, aguardando, com pedido da versão atual. */
  decideHref: string | null;
  waitingNote: string | null;
  // Revisão de vídeo (ESPEC-FASE-5, trilha V)
  /** "V2 — versão mais recente" quando a versão atual é a última entrega; senão `null`. */
  deliveryHeading: string | null;
  /** As entregas com as mídias de cada uma ("Ver vídeo da V1"), da mais nova para a mais antiga. */
  deliveries: ReviewDelivery[];
  whatChanged: WhatChangedView | null;
  rounds: ClientRoundsView;
}
