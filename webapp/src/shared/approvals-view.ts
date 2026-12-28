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

// ---------------------------------------------------------------------------
// Revisão de vídeo (ESPEC-FASE-5, frente V)

/**
 * Uma mídia do player da revisão (painel, portal e link): o vídeo toca pelo original (o export
 * leve que a equipe sobe), com o preview como pôster; a foto aparece pelo preview. `key` é o ULID
 * da mídia (o que o comentário guarda e o formulário manda).
 */
export interface ReviewMedia {
  key: string;
  kind: 'video' | 'image';
  /** "Vídeo 1", "Foto 2" (posição no post). */
  label: string;
  /** URL do vídeo (com `Range`); `null` na foto ou com o arquivo ainda sem processar. */
  videoUrl: string | null;
  /** Pôster do vídeo ou imagem da foto (preview); `null` sem derivado. */
  posterUrl: string | null;
  alt: string;
  durationMs: number | null;
  /** "O vídeo ainda está sendo preparado…" enquanto o worker processa; senão `null`. */
  processing: boolean;
}

/** Uma entrega do seletor "Entrega: V3 (atual) / V2 / V1" (V-D15) com as mídias dela. */
export interface ReviewDelivery {
  /** `atual` (versão atual do post) ou `v2`. */
  key: string;
  /** Número da V; `null` na versão atual ainda não enviada. */
  number: number | null;
  label: string;
  media: ReviewMedia[];
}

/** Campos da revisão de vídeo em cada comentário (V-D2, V-D3, V-D14). */
export interface ReviewCommentFields {
  /** ULID do comentário (`null` em comentário antigo, que não ganha "Feito"). */
  ulid: string | null;
  timecodeMs: number | null;
  /** "0:12" quando há marca de tempo. */
  timecodeLabel: string | null;
  /** ULID da mídia comentada, `null` sem mídia; com a mídia removida, `mediaRemoved`. */
  mediaKey: string | null;
  /** A mídia do comentário saiu da biblioteca ("vídeo removido do post"). */
  mediaRemoved: boolean;
  /** "Vídeo 1"/"Foto 2" da mídia na entrega do comentário, quando se sabe. */
  mediaLabel: string | null;
  /** Número da entrega a que o comentário pertence (V1 = 1), ou `null`. */
  deliveryNumber: number | null;
  /** "V2", ou `null` fora de uma entrega. */
  deliveryLabel: string | null;
  /** Marcado como feito pela agência (V-D14). */
  done: boolean;
}

/** "O que mudou na V2" (V-D14): pedidos da entrega anterior marcados como feitos. */
export interface WhatChangedView {
  title: string;
  items: Array<{ key: string; body: string; timecodeLabel: string | null }>;
}

/** Contador de rodadas como o cliente vê (sem número interno nem fonte técnica). */
export interface ClientRoundsView {
  counter: string | null;
  /** Aviso perto de "Solicitar ajustes" quando o próximo pedido passa do combinado. */
  extraWarning: string | null;
}

/** Mídia na tela do link: URLs assinadas (o visitante não tem sessão). */
export interface MagicLinkMedia {
  key: string;
  /** ULID da mídia (o comentário com tempo guarda e manda). */
  ulid: string;
  /** Vídeo pelo link (variante `v`, só vídeo do post e da versão do link); `null` na foto. */
  videoUrl: string | null;
  durationMs: number | null;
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

export interface MagicLinkComment extends ReviewCommentFields {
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
  /** O link comenta agora (`decide` ou `comment`, pedido pendente da versão atual; V-D12). */
  canComment: boolean;
  /** Sem destinatário com nome: "Seu nome" é obrigatório no comentário. */
  needsName: boolean;
  /** "V2" da entrega atual (o cliente nunca vê o número interno da versão). */
  deliveryLabel: string | null;
  rounds: ClientRoundsView;
  whatChanged: WhatChangedView | null;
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
  /** "V2" da entrega atual, ou `null`. */
  deliveryLabel: string | null;
  rounds: ClientRoundsView;
}

export interface MagicLinkBatchView {
  kind: 'batch';
  brand: MagicLinkBrand;
  posts: MagicLinkBatchItem[];
  /** O que o link deixa fazer agora (A-D6): só `decide` mostra "Aprovar este". */
  access: ApprovalLinkAccess;
  /** O link comenta (`decide` ou `comment`; V-D12). */
  canComment: boolean;
  /** Sem destinatário com nome: "Seu nome" é obrigatório no comentário. */
  needsName: boolean;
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

/** Resultado do comentário pelo link (V-D12): a conversa de novo, sem reler a página. */
export interface MagicLinkCommentData {
  postUlid: string;
  comments: MagicLinkComment[];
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
  /** Bloco "Rodadas de ajuste" (V-D5 a V-D7); `null` antes da primeira entrega. */
  rounds: { text: string; extra: boolean } | null;
  /** Lista "Entregas" (V-D3, V-D8), da mais nova para a mais antiga. */
  deliveries: DeliveryRowView[];
  /** "Não contar esta rodada" (`approvalPolicy.manageRounds`). */
  canManageRounds: boolean;
}

/** Uma linha de "Entregas" da seção "Aprovação" da página do post. */
export interface DeliveryRowView {
  number: number;
  label: string;
  /** "versão 5" (o número interno, só na agência). */
  versionLabel: string;
  stateLabel: string;
  /** A entrega devolveu a peça (ajustes ou reprovação) e pode sair da conta. */
  isRound: boolean;
  /** Todas as rodadas desta entrega estão fora da conta. */
  excluded: boolean;
  /** Motivo de "Não contar" (só na agência). */
  excludedReason: string | null;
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
