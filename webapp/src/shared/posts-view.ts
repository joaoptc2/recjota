import type { AccountType } from './enums/account-type';
import type { ApprovalStatus } from './enums/approval-status';
import type { ConnectionStatus } from './enums/connection-status';
import type { MediaProcessingStatus } from './enums/media-processing-status';
import type { PostStatus } from './enums/post-status';
import type { PostType } from './enums/post-type';

/**
 * Formas do que o servidor entrega às telas de post (composer, página do
 * post) — só ULID, nunca id inteiro, nunca caminho no disco. Código puro:
 * os componentes cliente importam daqui, não de `src/server`.
 */

/** Endereços do módulo de posts. */
export const POST_ROUTES = Object.freeze({
  create: (clientUlid?: string | null) =>
    clientUlid
      ? `/painel/posts/novo?cliente=${encodeURIComponent(clientUlid)}`
      : '/painel/posts/novo',
  show: (ulid: string) => `/painel/posts/${encodeURIComponent(ulid)}`,
  edit: (ulid: string) => `/painel/posts/${encodeURIComponent(ulid)}/editar`,
  /** Biblioteca em modo seleção dentro do composer (JSON). */
  picker: '/api/midia/selecao',
});

/** Mídia como o composer a usa: miniatura e o que as regras da plataforma conferem. */
export interface ComposerMedia {
  ulid: string;
  filename: string;
  mimeType: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  isVideo: boolean;
  thumbUrl: string | null;
  processingStatus: MediaProcessingStatus;
  dimensionsLabel: string;
  durationLabel: string | null;
}

export interface ComposerAccount {
  ulid: string;
  /** "@usuário · Business" (seletor "Conta"). */
  label: string;
  /** "@usuário" (caixas de "Publicar também em"). */
  handle: string;
  username: string | null;
  displayName: string | null;
  accountType: AccountType;
  connectionStatus: ConnectionStatus;
}

export interface ComposerCampaign {
  ulid: string;
  name: string;
}

export interface ComposerHashtagSet {
  ulid: string;
  name: string;
  hashtags: string[];
}

/** Melhores horários de uma conta: a frase, ou por que ainda não há sugestão. */
export interface ComposerBestHours {
  sentence: string | null;
  unavailable: string;
}

/** Situação do post em edição (o composer mostra e atualiza depois de cada salvamento). */
export interface ComposerPostState {
  ulid: string;
  status: PostStatus;
  statusLabel: string;
  statusClasses: string;
  approvalStatus: ApprovalStatus;
  approvalLabel: string;
  approvalClasses: string;
  version: number;
  /**
   * Token de concorrência (`lock_version`): o composer o manda em cada salvamento
   * (`expectedLockVersion`) e passa a usar o que a resposta devolve. Muda a cada gravação
   * do post, inclusive as que não criam versão (POSTS-331).
   */
  lockVersion: number;
  /**
   * Data gravada, em ISO (UTC). O composer a usa quando o campo continua com
   * o texto que mostrou para ela (horário repetido do fim do horário de
   * verão, `resolveLocalInput`).
   */
  scheduledAtIso: string | null;
}

export interface ComposerInitial {
  type: PostType;
  caption: string;
  firstComment: string;
  /** ULID da conta ('' = "A definir"). */
  socialAccount: string;
  /** ULID da campanha ('' = "Sem campanha"). */
  campaign: string;
  /** "AAAA-MM-DDTHH:mm" no fuso do cliente ('' = sem data). */
  scheduledAt: string;
  media: ComposerMedia[];
}

export interface ComposerData {
  client: { ulid: string; name: string; timeZone: string };
  post: ComposerPostState | null;
  initial: ComposerInitial;
  accounts: ComposerAccount[];
  campaigns: ComposerCampaign[];
  hashtagSets: ComposerHashtagSet[];
  /** Por ULID de conta. */
  bestHours: Record<string, ComposerBestHours>;
  permissions: {
    /** `posts.schedule` no cliente: pôr ou mudar a data. */
    canSchedule: boolean;
    /** `approvals.request` no cliente. */
    canRequestApproval: boolean;
    /** Enviar arquivos para a biblioteca do cliente (dentro do composer). */
    canUploadMedia: boolean;
  };
  /** Mídias do post que foram excluídas da biblioteca (saem no próximo salvamento). */
  removedMediaCount: number;
}

/** Resposta do salvamento (automático ou "Salvar rascunho"). */
export interface ComposerSaveData {
  post: ComposerPostState;
  /** "HH:mm:ss" no fuso do cliente. */
  savedAtLabel: string;
  editUrl: string;
  siblingsCreated: number;
}

/** Página da biblioteca em modo seleção. */
export interface MediaPickerPage {
  items: ComposerMedia[];
  page: number;
  totalPages: number;
  totalItems: number;
}
