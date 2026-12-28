import type { CloudPickerData } from './cloud-view';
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
    /**
     * Conectar uma conta do Instagram (`create` em SocialAccount, a mesma regra do botão da
     * página do cliente): sem contas, o composer leva até lá; sem a permissão, diz a quem pedir.
     */
    canConnectInstagram: boolean;
  };
  /** Mídias do post que foram excluídas da biblioteca (saem no próximo salvamento). */
  removedMediaCount: number;
  /**
   * Publicação automática no Instagram ligada neste servidor (`INSTAGRAM_ENABLED`). Desligada
   * (Fase 1, ARQUITETURA §34): sem "Conta", sem "Publicar também em", a conta não é exigida e
   * "Agendar para" vira "Data planejada".
   */
  instagramEnabled: boolean;
  /**
   * Seletor da nuvem dentro da biblioteca do composer (MIDIA-034, MIDIA-355; ARQUITETURA,
   * seção 26): nulo para quem não envia arquivos ao cliente.
   */
  cloud: CloudPickerData | null;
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

/**
 * Seção "Publicação no Instagram" da página do post (Fase C, passo C2; além do Laravel, que não
 * mostrava o resultado do motor na página do post, INSTAGRAM-389): situação, link "Ver no
 * Instagram" (só https do instagram.com), o último erro, tentativas e próxima tentativa
 * automática, e se a pessoa pode "Publicar de novo". Só a agência vê (o portal mostra só o
 * status).
 */
export interface PostPublicationView {
  kind: 'publishing' | 'published' | 'failed' | 'rescheduled';
  /**
   * Publicação automática ligada neste servidor (`INSTAGRAM_ENABLED`, ARQUITETURA §34)?
   * Desligada, a seção não mostra erro do Instagram, tentativas nem "Publicar de novo".
   */
  automatic: boolean;
  /**
   * Publicado pelo motor sem o link (o Instagram não devolveu o endereço): a seção explica.
   * Marcado à mão sem link: nada a explicar.
   */
  linkMissingNote: boolean;
  /** "Publicado em 10/12/2026 09:01" (fuso do cliente) ou `null`. */
  publishedAtLabel: string | null;
  /** Link do post no Instagram, ou `null` ("Link do Instagram indisponível"). */
  permalink: string | null;
  /** Texto do motor (`posts.last_error`), sem segredo. */
  lastError: string | null;
  lastErrorIsPermanent: boolean;
  /** "Tentativa 2 de 6" quando já houve falha nesta rodada. */
  attemptsLabel: string | null;
  /** "10/12/2026 09:06" (fuso do cliente) da próxima tentativa automática, ou `null`. */
  nextAttemptLabel: string | null;
  canRetry: boolean;
  /** O Instagram já publicou a mídia: "Publicar de novo" duplicaria o post (fica escondido). */
  alreadyPublished: boolean;
  /**
   * Um `media_publish` ficou sem resposta e a falha foi definitiva (6ª tentativa, conta
   * desconectada ou reconsulta que falhou de vez; o container com a marca,
   * `publishOutcomeUnknown`): o post pode estar no perfil.
   * "Publicar de novo" fica escondido e a tela mostra `RETRY_MESSAGES.unconfirmedPublish`.
   */
  unconfirmedPublish: boolean;
  /**
   * Quem vê pode reagendar (`reschedule`)? Nos dois avisos acima, decide o fim do texto:
   * "reagende pelo calendário" ou "peça a quem pode agendar posts deste cliente".
   */
  canReschedule: boolean;
}

/**
 * "Marcar como publicado" da página do post (Fase 1; ARQUITETURA §34), para post aprovado ou
 * agendado de cliente ativo. `canMark`: quem tem `publish` no post vê o formulário (data e hora
 * no fuso do cliente, o link opcional e o `lock_version` da tela); os outros veem o que fazer.
 */
export type PostMarkPublishedView =
  | {
      canMark: true;
      /** Token de concorrência que a tela manda de volta (409 se o post mudou). */
      lockVersion: number;
      /** "Agora" no fuso do cliente, no formato do campo `datetime-local` (o valor inicial). */
      nowLocal: string;
      /** "horário de Brasília" etc.: o fuso em que a data é lida. */
      timeZoneLabel: string;
    }
  | { canMark: false; hint: string };
