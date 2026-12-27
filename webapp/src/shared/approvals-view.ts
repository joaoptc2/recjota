import type { ApprovalLinkAccess } from './enums/approval-link-access';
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
  /**
   * O que este link deixa fazer agora (ESPEC-FASE-5, A-D6): o gravado na emissão, limitado pelo
   * papel atual do destinatário. Só `decide` mostra os botões da decisão.
   */
  access: ApprovalLinkAccess;
  /** "Comentários de revisores (N)" acima dos botões (A-D11); `null` fora do link que decide. */
  reviewerComments: number | null;
}

export interface MagicLinkBatchItem {
  postUlid: string;
  /** Versão que o cartão mostra: vai no "Aprovar este" e é conferida na decisão (409 se mudou). */
  version: number;
  captionExcerpt: string;
  metaLabel: string;
  cover: MagicLinkMedia | null;
  mediaCount: number;
  /** "Comentários de revisores (N)" do post (A-D11); `null` fora do link que decide. */
  reviewerComments: number | null;
}

export interface MagicLinkBatchView {
  kind: 'batch';
  brand: MagicLinkBrand;
  posts: MagicLinkBatchItem[];
  /** O que o link deixa fazer agora (A-D6): só `decide` mostra "Aprovar este". */
  access: ApprovalLinkAccess;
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
  /** O que o link deixa fazer: "Decide", "Só comenta" ou "Só vê" (ESPEC-FASE-5, A-D6). */
  accessLabel: string;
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
  /** O acesso gravado no link: "Decide", "Só comenta" ou "Só vê" (ESPEC-FASE-5, A-D6). */
  accessLabel: string;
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
  /** Há quem decida com e-mail (senão o envio gera o link avulso, A-D6). */
  hasApprovers: boolean;
  /** "Gerar link para {pessoa}" (A-D10); vazio sem pedido pendente ou sem permissão. */
  personLinks: ApprovalPersonLinkOption[];
}

/** Uma pessoa da aprovação no "Gerar link para {pessoa}" da página do post. */
export interface ApprovalPersonLinkOption {
  /** ULID da conta ou da pessoa sem conta. */
  ulid: string;
  name: string;
  roleLabel: string;
  /** O acesso do link que sai para ela (o do papel). */
  accessLabel: string;
  withAccount: boolean;
  receivesEmail: boolean;
  /** Por que não há botão (sem o módulo Aprovações); `null` = pode gerar. */
  note: string | null;
}

/**
 * Seção "Pessoas da aprovação" da página do cliente (ESPEC-FASE-5, FA.5; trilha A1): quem decide,
 * revisa ou acompanha os pedidos do cliente. Só a agência vê; só quem tem `clients.manage_team`
 * muda (`canManage`).
 */
export interface ApprovalPeopleSectionView {
  clientUlid: string;
  canManage: boolean;
  /** Há quem decida com e-mail e com o módulo (senão os pedidos saem com link avulso). */
  hasDecider: boolean;
  people: ApprovalPersonRowView[];
  /** Cadastros sem conta cujo e-mail agora tem conta no cliente: a tela pede a remoção (A-D8). */
  shadowed: ApprovalPersonRowView[];
}

export interface ApprovalPersonRowView {
  kind: 'member' | 'guest';
  /** ULID da conta (com conta) ou da pessoa sem conta. */
  ulid: string;
  name: string;
  /** Só da pessoa sem conta (a conta aparece com o e-mail em "Pessoas com acesso"). */
  email: string | null;
  phone: string | null;
  /** Papel efetivo: "decider", "reviewer" ou "follower". */
  role: string;
  roleLabel: string;
  /** O que está gravado: `null` = o padrão da conta (só com conta). */
  chosenRole: string | null;
  receivesEmail: boolean;
  chosenReceivesEmail: boolean | null;
  /** O visualizador do portal não pode ser Decide (a opção sai da lista). */
  canDecide: boolean;
  /** "Sem o módulo Aprovações: …" (com conta e sem o módulo), ou `null`. */
  note: string | null;
}
