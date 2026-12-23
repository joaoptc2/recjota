import { AccountType } from '../enums/account-type';
import { ConnectionStatus } from '../enums/connection-status';
import { PostType } from '../enums/post-type';
import { formatLocalWithUtcIn, resolveLocalInput } from './datetime';
import { PLATFORM_LIMITS } from './limits';
import { isVideoMime } from './media';
import { type PlatformMediaInput, validateMediaForPlatform } from './platform-media';

/**
 * Regras puras do composer de posts (`../app/Livewire/Posts/PostComposer.php`):
 * contadores da legenda, corte do feed, lista de bloqueios "Resolva antes de
 * enviar para aprovação", avisos, escolha e ordem das mídias, conjuntos de
 * hashtags e o texto auxiliar do agendamento. Rodam no navegador (retorno na
 * hora, enquanto a pessoa digita) e de novo no servidor (o caso de uso
 * confere antes de enviar para aprovação), sempre com os mesmos textos.
 */

/** Limites do salvamento (`persist()` do composer, POSTS-071): bem acima do limite do Instagram. */
export const POST_FIELD_LIMITS = Object.freeze({
  captionMax: 5000,
  firstCommentMax: 2200,
});

// ---------------------------------------------------------------------------
// Contadores (POSTS-035, POSTS-063)

/** Hashtag: `#` seguido de letras, números ou `_` de qualquer alfabeto, sem palavra colada antes. */
const HASHTAG = /(?<![\p{L}\p{N}_])#[\p{L}\p{N}_]+/gu;
/** Menção: só ASCII, como o `(?<!\w)@[A-Za-z0-9._]+` sem a flag Unicode do PHP. */
const MENTION = /(?<![A-Za-z0-9_])@[A-Za-z0-9._]+/g;

/** Caracteres por ponto de código (o `mb_strlen` do PHP), não por unidade UTF-16. */
export function captionLength(caption: string): number {
  let count = 0;
  for (const _ of caption) {
    count++;
  }
  return count;
}

export function hashtagCount(caption: string): number {
  return caption.match(HASHTAG)?.length ?? 0;
}

export function mentionCount(caption: string): number {
  return caption.match(MENTION)?.length ?? 0;
}

/** O feed corta a legenda em 125 caracteres; o resto vira "… mais". */
export function isCaptionTruncated(caption: string): boolean {
  return captionLength(caption) > PLATFORM_LIMITS.captionTruncateAt;
}

/** Os primeiros 125 pontos de código (`mb_substr`), ou a legenda inteira quando cabe. */
export function feedCaption(caption: string): string {
  if (!isCaptionTruncated(caption)) {
    return caption;
  }
  return Array.from(caption).slice(0, PLATFORM_LIMITS.captionTruncateAt).join('');
}

export interface CaptionCounters {
  length: number;
  hashtags: number;
  mentions: number;
  truncated: boolean;
  lengthOver: boolean;
  hashtagsOver: boolean;
  mentionsOver: boolean;
}

export function captionCounters(caption: string): CaptionCounters {
  const length = captionLength(caption);
  const hashtags = hashtagCount(caption);
  const mentions = mentionCount(caption);
  return {
    length,
    hashtags,
    mentions,
    truncated: length > PLATFORM_LIMITS.captionTruncateAt,
    lengthOver: length > PLATFORM_LIMITS.captionMaxChars,
    hashtagsOver: hashtags > PLATFORM_LIMITS.hashtagsMax,
    mentionsOver: mentions > PLATFORM_LIMITS.mentionsMax,
  };
}

// ---------------------------------------------------------------------------
// Mídias escolhidas (POSTS-068, POSTS-069, POSTS-132)

/** "{tipo} aceita no máximo {n} itens. Remova um antes de adicionar outro." (campo `media`). */
export function mediaLimitMessage(type: PostType): string {
  return `${PostType.label(type)} aceita no máximo ${PostType.maxMediaItems(type)} itens. Remova um antes de adicionar outro.`;
}

/**
 * Alterna uma mídia na seleção (`toggleMedia`): já escolhida sai (e as
 * posições andam); senão entra no fim, a menos que a lista já tenha o
 * máximo do tipo — aí a lista fica como está e volta a mensagem do campo.
 */
export function toggleMediaSelection(
  selected: readonly string[],
  ulid: string,
  type: PostType,
): { selected: string[]; error: string | null } {
  if (selected.includes(ulid)) {
    return { selected: selected.filter((item) => item !== ulid), error: null };
  }
  if (selected.length >= PostType.maxMediaItems(type)) {
    return { selected: [...selected], error: mediaLimitMessage(type) };
  }
  return { selected: [...selected, ulid], error: null };
}

/** Move um item de posição (`moveMedia`); índice inexistente não muda nada. */
export function moveMediaItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to < 0 ||
    from >= next.length ||
    to >= next.length
  ) {
    return next;
  }
  const [item] = next.splice(from, 1);
  if (item !== undefined) {
    next.splice(to, 0, item);
  }
  return next;
}

// ---------------------------------------------------------------------------
// Conjuntos de hashtags (POSTS-070, POSTS-085, POSTS-311)

/**
 * `HashtagSet::normalize`: separa por espaços e vírgulas, tira os `#` do
 * começo, passa para minúsculas, fica só com letras, números e `_`, sem
 * repetidos, e devolve com `#` ("Marketing, #conteudo  #Marketing" →
 * `["#marketing", "#conteudo"]`).
 */
export function normalizeHashtags(raw: string): string[] {
  const seen = new Set<string>();
  for (const piece of raw.split(/[\s,]+/u)) {
    const term = piece.trim().replace(/^#+/u, '').toLowerCase();
    if (term !== '' && /^[\p{L}\p{N}_]+$/u.test(term)) {
      seen.add(`#${term}`);
    }
  }
  return [...seen];
}

/**
 * Aplica um conjunto à legenda (`applyHashtagSet`): a legenda, uma linha em
 * branco e as hashtags separadas por espaço. Diferenças do Laravel
 * (POSTS-311): o começo da legenda não é aparado (só o fim), e hashtags que
 * a legenda já tem (sem diferenciar maiúsculas) não entram de novo — aplicar
 * o mesmo conjunto duas vezes não duplica nada.
 */
export function applyHashtagSet(caption: string, hashtags: readonly string[]): string {
  const present = new Set((caption.match(HASHTAG) ?? []).map((tag) => tag.toLowerCase()));
  const missing: string[] = [];
  for (const tag of hashtags) {
    const key = tag.toLowerCase();
    if (!present.has(key)) {
      present.add(key);
      missing.push(tag);
    }
  }
  const base = caption.trimEnd();
  if (missing.length === 0) {
    return caption;
  }
  return base === '' ? missing.join(' ') : `${base}\n\n${missing.join(' ')}`;
}

// ---------------------------------------------------------------------------
// Contas (POSTS-171, POSTS-180, POSTS-312)

/**
 * Quantas versões o "Histórico de versões" da página do post mostra (as mais
 * recentes). O histórico é um acréscimo do webapp (POSTS-186) e o
 * salvamento automático grava uma versão a cada 20 s com mudança: sem teto,
 * a página crescia sem fim no celular (B-05; ARQUITETURA §18).
 */
export const VERSIONS_PER_POST = 20;

/** "Mostrando as 20 versões mais recentes de 61." — ou `null` quando todas aparecem. */
export function versionsShownNote(shown: number, total: number): string | null {
  if (total <= shown) {
    return null;
  }
  return `Mostrando as ${shown} versões mais recentes de ${total}.`;
}

export interface AccountLike {
  username: string | null;
  displayName: string | null;
}

/** `SocialAccount::handle()`: "@usuário", senão o nome de exibição, senão "conta". */
export function accountHandle(account: AccountLike): string {
  if (account.username !== null && account.username !== '') {
    return `@${account.username}`;
  }
  return account.displayName !== null && account.displayName !== '' ? account.displayName : 'conta';
}

/** Opção do seletor "Conta": "@usuário · Business". */
export function accountOptionLabel(account: AccountLike & { accountType: AccountType }): string {
  return `${accountHandle(account)} · ${AccountType.label(account.accountType)}`;
}

/** Nome de usuário do preview, sem "@" (como no Instagram); sem conta ou sem usuário, "suaconta". */
export function previewUsername(account: AccountLike | null): string {
  return account?.username ? account.username : 'suaconta';
}

/** Primeira letra do nome de usuário do preview (o avatar). */
export function previewInitial(username: string): string {
  return Array.from(username)[0] ?? '';
}

// ---------------------------------------------------------------------------
// Agendamento (POSTS-064, POSTS-067)

/**
 * Texto auxiliar "local e UTC" da data digitada; vazio ou inválido → `null`.
 * `current` é a data gravada do post: com o mesmo texto, vale ela (horário
 * repetido do fim do horário de verão, `resolveLocalInput`).
 */
export function scheduleHint(
  localValue: string,
  timeZone: string,
  current: Date | null = null,
): string | null {
  if (localValue.trim() === '') {
    return null;
  }
  const date = resolveLocalInput(localValue, timeZone, current);
  return date === null ? null : formatLocalWithUtcIn(date, timeZone);
}

// ---------------------------------------------------------------------------
// Bloqueios e avisos (POSTS-065, POSTS-122 a POSTS-131, MIDIA-055, MIDIA-348)

export const COMPOSER_MESSAGES = Object.freeze({
  blockingTitle: 'Resolva antes de enviar para aprovação',
  noMedia: 'Adicione ao menos uma mídia: o Instagram não publica post só com texto.',
  noAccountAtAll:
    'Este cliente ainda não tem conta do Instagram conectada. Conecte uma na página do cliente antes de agendar.',
  chooseAccount: 'Escolha a conta do Instagram que vai publicar este post.',
  storyNeedsBusiness: 'Stories por API exigem conta Business. Esta conta é Creator.',
  datePast: 'A data de agendamento já passou.',
  dateInvalid: 'A data de agendamento não é válida.',
  /** As mesmas, com a publicação automática desligada (a data é só o planejamento). */
  plannedDatePast: 'A data planejada já passou. Escolha uma data a partir de agora.',
  plannedDateInvalid: 'A data planejada não é válida. Use o formato dia/mês/ano e hora.',
  fixBeforeSending: 'Corrija os pontos listados antes de enviar para aprovação.',
  /** "Salvar rascunho" recusado por erro de campo: repetido junto dos botões, com a lista. */
  saveFieldErrors: 'O rascunho não foi salvo. Corrija o que está indicado e tente de novo:',
  /** Indicador ao lado dos botões quando o salvamento automático parou (o motivo fica logo acima). */
  autosaveStopped:
    'Salvamento automático parado: recarregue a página para continuar (copie antes o que não quer perder).',
  /** Alerta da edição de post aprovado ou agendado (POSTS-143). */
  approvedEdit:
    'Este post já foi aprovado. Qualquer alteração cria uma versão nova, devolve o post para o cliente e invalida os links de aprovação já enviados.',
  /** POSTS-308: no Laravel a edição de um post aguardando o cliente não avisava nada. */
  awaitingClientEdit:
    'Este post está aguardando o cliente. Qualquer alteração cria uma versão nova e invalida os links de aprovação já enviados: depois de alterar, clique em "Enviar para aprovação" para mandar links novos.',
  creatorCannotSend:
    'Seu papel não envia posts para aprovação: quando estiver pronto, avise um gestor.',
  sendBlocked:
    'O envio para aprovação fica liberado quando a lista "Resolva antes de enviar para aprovação" estiver vazia.',
  sendSavesFirst:
    'O envio para aprovação salva o que está na tela antes de enviar; não precisa salvar o rascunho antes.',
  /**
   * "Salvar rascunho" e "Enviar para aprovação" sem conexão (o `fetch` da Server
   * Action rejeitou): não dá para saber se o pedido chegou; o que foi escrito
   * continua na tela. Um envio repetido que já tinha chegado recebe a recusa
   * de versão ou de situação (409), que diz o que aconteceu.
   */
  saveConnectionLost:
    'Sem conexão com o servidor: não deu para confirmar se o rascunho foi salvo. O que você escreveu continua na tela: confira a conexão e salve de novo.',
  sendConnectionLost:
    'Sem conexão com o servidor: não deu para confirmar se o post foi enviado para aprovação. O que você escreveu continua na tela: confira a conexão e envie de novo.',
  /**
   * O composer voltou pelo histórico do navegador com o post de antes do que esta aba já
   * gravou (VS-03): a tela relê o post antes de mostrar o formulário.
   */
  reloadingRestored: 'Carregando a versão atual do post…',
  /**
   * A releitura passou de 8 s ou terminou sem dados mais novos: o formulário velho nunca
   * aparece (a resposta tardia o trocaria e apagaria o que fosse digitado, LS-1); o botão
   * "Recarregar" ao lado recarrega a página inteira.
   */
  reloadingSlow: 'Está demorando. Recarregue a página para ver a versão atual.',
  /**
   * A releitura terminou sem dados mais novos (VC-02): não está mais carregando nem
   * demorando; o botão "Recarregar" ao lado recarrega a página inteira.
   */
  reloadFailed: 'Não deu para carregar a versão atual do post. Recarregue a página para continuar.',
});

/**
 * O composer restaurado pelo Voltar do navegador traz os dados que o roteador guardou ao
 * abrir a tela (VS-03). Se esta aba já gravou o post depois disso (`savedHere`, o último
 * token de concorrência que um salvamento daqui devolveu), os dados estão velhos e o
 * salvamento seguinte levaria 409 por causa da própria aba: a tela relê o post antes.
 * `shown` = o token dos dados da tela (`null` no post novo, que não tem o que reler).
 */
export function composerDataBehindSavedHere(
  savedHere: number | undefined,
  shown: number | null,
): boolean {
  return savedHere !== undefined && shown !== null && savedHere > shown;
}

/**
 * O composer de **post novo** montou num endereço de edição (`/painel/posts/<ulid>/editar`).
 * Só acontece pelo Voltar do navegador: o salvamento automático do post novo cria o post e
 * troca o endereço com `history.replaceState` (ARQUITETURA §18), sem trocar a tela; saindo dali e
 * voltando, o roteador devolve a tela guardada do "Novo post", vazia, no endereço do post já
 * criado — e escrever nela criaria um segundo post. A tela relê o post antes de mostrar o
 * formulário (VS-03). `pathname` = `location.pathname` na montagem (`null` no servidor).
 */
export function newComposerOverSavedPost(pathname: string | null): boolean {
  return pathname !== null && /^\/painel\/posts\/[^/]+\/editar\/?$/.test(pathname);
}

/** Mídia escolhida, como o composer a conhece (a linha de `media_assets` serve). */
export type ComposerMediaInput = PlatformMediaInput;

export interface ComposerAccountInput {
  accountType: AccountType;
  connectionStatus: ConnectionStatus;
  username: string | null;
  displayName: string | null;
}

export interface ComposerCheckInput {
  type: PostType;
  /** Mídias escolhidas que existem (excluídas não contam, POSTS-245), na ordem. */
  media: readonly ComposerMediaInput[];
  /** Conta escolhida (nulo = "A definir"). */
  account: ComposerAccountInput | null;
  /** O cliente tem alguma conta social (muda o texto do bloqueio de conta). */
  clientHasAccounts: boolean;
  caption: string;
  /** "AAAA-MM-DDTHH:mm" no fuso do cliente; vazio = sem data (permitido, POSTS-305). */
  scheduledAt: string;
  /** Data gravada do post: com o mesmo texto, vale ela (`resolveLocalInput`). */
  currentScheduledAt?: Date | null;
  timeZone: string;
  now: Date;
  /**
   * Publicação automática no Instagram ligada (`INSTAGRAM_ENABLED`; padrão: ligada, o
   * comportamento do Laravel). Desligada (Fase 1, o organizador; ARQUITETURA §34), a equipe
   * posta à mão: a conta deixa de ser exigida (nem o tipo Business do Story) e a data é a
   * "data planejada".
   */
  instagramEnabled?: boolean;
}

/**
 * Mídia que não combina com o tipo do post (MIDIA-348; no Laravel passava e
 * a Meta recusava só na hora de publicar): Imagem no feed só com imagem;
 * Vídeo no feed e Reel só com vídeo; Carrossel e Story aceitam os dois.
 */
export function mediaKindErrors(
  type: PostType,
  media: readonly Pick<ComposerMediaInput, 'filename' | 'mimeType'>[],
): string[] {
  const errors: string[] = [];
  for (const item of media) {
    const video = isVideoMime(item.mimeType);
    if (type === PostType.FeedImage && video) {
      errors.push(
        `${item.filename}: Imagem no feed precisa de uma imagem, e este arquivo é um vídeo. Troque o tipo para Vídeo no feed ou Reel, ou escolha uma imagem.`,
      );
    }
    if ((type === PostType.FeedVideo || type === PostType.Reel) && !video) {
      errors.push(
        `${item.filename}: ${PostType.label(type)} precisa de um vídeo, e este arquivo é uma imagem. Troque o tipo para Imagem no feed, ou escolha um vídeo.`,
      );
    }
  }
  return errors;
}

/**
 * Lista "Resolva antes de enviar para aprovação" (`blockingIssues`), na
 * ordem do Laravel: sem mídia; acima do máximo; abaixo do mínimo (só com
 * alguma mídia); sem conta; legenda, hashtags e menções acima do limite;
 * Story em conta que não é Business; data no passado ou inválida; e, por
 * mídia, a combinação com o tipo (novo, MIDIA-348) e os erros das regras da
 * plataforma (MIDIA-055). Data vazia não bloqueia (POSTS-305).
 */
export function composerBlockingIssues(input: ComposerCheckInput): string[] {
  const issues: string[] = [];
  const { type, media } = input;
  const max = PostType.maxMediaItems(type);
  const min = PostType.minMediaItems(type);

  if (media.length === 0) {
    issues.push(COMPOSER_MESSAGES.noMedia);
  }
  if (media.length > max) {
    issues.push(`${PostType.label(type)} aceita no máximo ${max} itens.`);
  }
  if (media.length > 0 && media.length < min) {
    issues.push(
      `${PostType.label(type)} precisa de pelo menos ${min} itens; com um só, escolha Imagem ou Vídeo.`,
    );
  }
  const automatic = input.instagramEnabled !== false;
  // Sem publicação automática a conta é só informação: quem posta é a equipe, à mão.
  if (automatic && input.account === null) {
    issues.push(
      input.clientHasAccounts ? COMPOSER_MESSAGES.chooseAccount : COMPOSER_MESSAGES.noAccountAtAll,
    );
  }
  const counters = captionCounters(input.caption);
  if (counters.lengthOver) {
    issues.push(
      `A legenda tem ${counters.length} caracteres; o limite é ${PLATFORM_LIMITS.captionMaxChars}.`,
    );
  }
  if (counters.hashtagsOver) {
    issues.push(
      `São ${counters.hashtags} hashtags; o Instagram ignora tudo acima de ${PLATFORM_LIMITS.hashtagsMax}.`,
    );
  }
  if (counters.mentionsOver) {
    issues.push(`São ${counters.mentions} menções; o limite é ${PLATFORM_LIMITS.mentionsMax}.`);
  }
  if (
    automatic &&
    PostType.requiresBusinessAccount(type) &&
    input.account !== null &&
    !AccountType.canPublishStories(input.account.accountType)
  ) {
    issues.push(COMPOSER_MESSAGES.storyNeedsBusiness);
  }
  if (input.scheduledAt.trim() !== '') {
    const date = resolveLocalInput(
      input.scheduledAt,
      input.timeZone,
      input.currentScheduledAt ?? null,
    );
    if (date === null) {
      issues.push(automatic ? COMPOSER_MESSAGES.dateInvalid : COMPOSER_MESSAGES.plannedDateInvalid);
    } else if (date.getTime() < input.now.getTime()) {
      issues.push(automatic ? COMPOSER_MESSAGES.datePast : COMPOSER_MESSAGES.plannedDatePast);
    }
  }
  issues.push(...mediaKindErrors(type, media));
  for (const asset of media) {
    issues.push(...validateMediaForPlatform(asset, type).errors);
  }
  return issues;
}

/**
 * Avisos (não bloqueiam): os das regras da plataforma (MIDIA-055) e, novo
 * (POSTS-246; no Laravel a conta desconectada passava sem nada), a conta
 * escolhida sem conexão.
 */
export function composerWarnings(
  input: Pick<ComposerCheckInput, 'type' | 'media' | 'account' | 'instagramEnabled'>,
): string[] {
  const warnings: string[] = [];
  // A conexão da conta só importa para a publicação automática (sem ela, nada técnico do
  // Instagram aparece no composer).
  if (
    input.instagramEnabled !== false &&
    input.account !== null &&
    !ConnectionStatus.isHealthy(input.account.connectionStatus)
  ) {
    warnings.push(
      `A conta ${accountHandle(input.account)} está com "${ConnectionStatus.label(input.account.connectionStatus)}": reconecte a conta antes da data de publicação, senão o post não sai.`,
    );
  }
  for (const asset of input.media) {
    warnings.push(...validateMediaForPlatform(asset, input.type).warnings);
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Composer vazio (salvamento automático, POSTS-218)

/**
 * Nada que valha guardar: sem legenda, primeiro comentário, mídia nem data.
 * Tipo, conta e campanha têm valor padrão e não contam. O salvamento
 * automático não cria post vazio (no Laravel, abrir "Novo post" e esperar
 * 20 s já criava um rascunho vazio, POSTS-218, POSTS-310).
 */
export function isComposerEmpty(state: {
  caption: string;
  firstComment: string;
  media: readonly unknown[];
  scheduledAt: string;
}): boolean {
  return (
    state.caption.trim() === '' &&
    state.firstComment.trim() === '' &&
    state.media.length === 0 &&
    state.scheduledAt.trim() === ''
  );
}
