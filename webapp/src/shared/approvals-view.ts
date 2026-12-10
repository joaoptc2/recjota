import type { ApprovalStatus } from './enums/approval-status';
import type { PostStatus } from './enums/post-status';

/**
 * Formas que o servidor entrega às telas de aprovação (link mágico, lote,
 * seção "Aprovação" da página do post) — só ULID, nunca id inteiro, e o
 * token em claro só no instante da emissão. Código puro: os componentes
 * cliente importam daqui, não de `src/server`.
 */

/** Caminhos do link mágico (relativos; o e-mail usa a URL absoluta do `APP_URL`). */
export const APPROVAL_ROUTES = Object.freeze({
  post: (token: string) => `/aprovar/${encodeURIComponent(token)}`,
  batch: (token: string) => `/aprovar/lote/${encodeURIComponent(token)}`,
  /** Mídia e logo da tela do link (URL assinada de curta duração). */
  media: (signed: string) => `/aprovar/midia/${encodeURIComponent(signed)}`,
});

/** Mídia na tela do link: URLs assinadas (o visitante não tem sessão). */
export interface MagicLinkMedia {
  key: string;
  /** `null`: sem preview a servir (vídeo sem quadro de capa); a tela mostra a reserva. */
  previewUrl: string | null;
  /** `null`: sem miniatura a servir (vídeo sem quadro de capa); a tela mostra a reserva. */
  thumbUrl: string | null;
  altText: string;
  isVideo: boolean;
  /**
   * Texto da reserva quando falta miniatura ou preview: "Processando…" com o
   * derivado ainda na fila, senão "Sem miniatura" (como a fila e a
   * biblioteca); `null` com as duas.
   */
  placeholder: string | null;
}

export interface MagicLinkComment {
  key: string;
  authorName: string;
  body: string;
  createdAtLabel: string;
}

/** Cabeçalho das telas do link (logo ou inicial na cor do cliente). */
export interface MagicLinkBrand {
  clientName: string;
  initial: string;
  primaryColor: string;
  logoUrl: string | null;
  agencyName: string;
}

export interface MagicLinkPostView {
  kind: 'post';
  brand: MagicLinkBrand;
  postUlid: string;
  caption: string;
  scheduledLabel: string;
  typeLabel: string;
  media: MagicLinkMedia[];
  /** Pedido pendente da versão atual (senão a tela mostra "já foi decidido"). */
  pending: { dueLabel: string | null } | null;
  statusLabel: string;
  recipientName: string | null;
  comments: MagicLinkComment[];
}

export interface MagicLinkBatchItem {
  postUlid: string;
  /** Versão que o cartão mostra: vai no "Aprovar este" e é conferida na decisão (409 se mudou). */
  version: number;
  captionExcerpt: string;
  metaLabel: string;
  cover: MagicLinkMedia | null;
  mediaCount: number;
}

export interface MagicLinkBatchView {
  kind: 'batch';
  brand: MagicLinkBrand;
  posts: MagicLinkBatchItem[];
}

export interface MagicLinkUnavailableView {
  kind: 'unavailable';
  brand: MagicLinkBrand;
  reason: string;
}

export interface MagicLinkThrottledView {
  kind: 'throttled';
  brand: MagicLinkBrand | null;
  message: string;
}

export type MagicLinkPageView =
  | MagicLinkPostView
  | MagicLinkBatchView
  | MagicLinkUnavailableView
  | MagicLinkThrottledView;

/** Link emitido agora (o token em claro só existe aqui, para copiar ou mandar). */
export interface IssuedLink {
  recipientName: string | null;
  recipientEmail: string | null;
  url: string;
  whatsAppUrl: string;
}

/** Resultado da decisão pelo link (a tela mostra o estado decidido sem recarregar). */
export interface MagicLinkDecisionData {
  postUlid: string;
  decision: ApprovalStatus;
  statusLabel: string;
  comments: MagicLinkComment[];
  /** Lote: quantos ainda aguardam (o post decidido sai da lista). */
  remaining?: number;
}

/** Linha de "Links enviados" da seção "Aprovação" da página do post. */
export interface ApprovalLinkRowView {
  ulid: string;
  recipientLabel: string;
  createdAtLabel: string;
  expiresAtLabel: string;
  usesLabel: string;
  /** `null` = utilizável; senão o motivo. */
  unavailableReason: string | null;
  /** O link tem destinatário (nome ou e-mail); senão é "Link avulso". */
  hasRecipient: boolean;
  canRevoke: boolean;
  /**
   * "Reemitir" (link novo para o mesmo destinatário; os links dele para o
   * post que ainda valem deixam de valer): link da versão atual, com pedido
   * pendente dessa versão e a policy `update` de `ApprovalLink`. Fica também
   * no link já revogado: a agência dá um link novo a quem revogou por engano,
   * o botão não some da tela, e reemitir por ali revoga também o link mais
   * novo da pessoa (nunca ficam dois válidos). Nunca no link com e-mail de
   * quem não é mais aprovador do cliente (VS-02): ver `notApproverNote`.
   */
  canReissue: boolean;
  /**
   * O link tem e-mail: reemitido, o novo vai por e-mail (a linha só oferece
   * "Reemitir" a quem ainda é aprovador). Sem e-mail, só aparece na tela.
   */
  reissueEmails: boolean;
  /**
   * No lugar do "Reemitir", quando a pessoa do link não é mais aprovadora do
   * cliente ("Remover acesso", "Mudar papel"): o texto curto que a linha
   * mostra. `null` nos demais casos.
   */
  notApproverNote: string | null;
}

/** Seção "Aprovação" da página do post. */
export interface PostApprovalPanel {
  postUlid: string;
  status: PostStatus;
  version: number;
  approvalStatus: ApprovalStatus;
  /** Pedido pendente da versão atual. */
  pending: {
    requestedAtLabel: string;
    dueAtLabel: string | null;
    overdue: boolean;
    requestedBy: string | null;
  } | null;
  /** Última decisão registrada (quem, quando, por onde, qual versão). */
  lastDecision: {
    label: string;
    note: string | null;
  } | null;
  internalReviewRequired: boolean;
  /** Botão de envio, quando cabe (texto do botão), ou `null`. */
  sendLabel: string | null;
  /** Por que não há botão de envio (quando o papel não envia). */
  sendNote: string | null;
  links: ApprovalLinkRowView[];
  canManageLinks: boolean;
  hasApprovers: boolean;
}
