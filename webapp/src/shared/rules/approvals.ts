import { ApprovalStatus } from '../enums/approval-status';
import { PostStatus } from '../enums/post-status';
import { formatDateTimeIn } from './datetime';
import { APPROVAL_DEFAULTS } from './limits';
import { limitText } from './text';

/**
 * Regras puras da aprovação e do link mágico (código puro, servidor e
 * navegador): validade e motivo do link, prazo do pedido, para onde vai o
 * envio (revisão interna ou cliente), o texto do WhatsApp e os textos das
 * telas e e-mails. Fonte: ../app/Actions/Approvals, ../app/Models/ApprovalLink.php,
 * ../app/Support/Approvals/WhatsAppMessage.php e as decisões registradas em
 * docs/ARQUITETURA.md (seção 21).
 */

const HOUR_MS = 60 * 60 * 1000;

/** Limites do subsistema (`config/agency.php` + validação do link mágico e da fila). */
export const APPROVAL_LIMITS = Object.freeze({
  /** Nota da decisão (ajuste/motivo) e comentário: 2000 caracteres. */
  noteMax: 2000,
  /** "Seu nome" no link mágico: 120 caracteres. */
  nameMax: 120,
  commentMax: 2000,
  /** Usos de um link de post único. */
  singleLinkMaxUses: 20,
  /** Usos de um link de lote. */
  batchLinkMaxUses: 50,
  /** Janela do lembrete de prazo (horas antes do vencimento). */
  reminderWindowHours: 24,
});

// ---------------------------------------------------------------------------
// Prazo e validade

/** Prazo de decisão do cliente (horas), com o padrão de 48 h sem configuração (APROVACAO-017). */
export function deadlineHoursOf(settings: { approvalDeadlineHours: number } | null): number {
  const hours = settings?.approvalDeadlineHours;
  return typeof hours === 'number' && Number.isFinite(hours) && hours > 0
    ? hours
    : APPROVAL_DEFAULTS.deadlineHours;
}

/** `due_at` do pedido: agora + prazo em horas (APROVACAO-020). */
export function approvalDueAt(now: Date, deadlineHours: number): Date {
  return new Date(now.getTime() + deadlineHours * HOUR_MS);
}

/**
 * Validade do link mágico: agora + min(3 × prazo, 168 h) (APROVACAO-028):
 * 48 h → 144 h; 24 h → 72 h; a partir de 56 h, 7 dias.
 */
export function magicLinkExpiresAt(now: Date, deadlineHours: number): Date {
  const hours = Math.min(deadlineHours * 3, APPROVAL_DEFAULTS.magicLinkTtlHours);
  return new Date(now.getTime() + hours * HOUR_MS);
}

/** Pedido pendente com prazo vencido (`Approval::isOverdue`, APROVACAO-003). */
export function isApprovalOverdue(
  approval: { status: ApprovalStatus; dueAt: Date | null },
  now: Date,
): boolean {
  return (
    approval.status === ApprovalStatus.Pending &&
    approval.dueAt !== null &&
    approval.dueAt.getTime() < now.getTime()
  );
}

/** Prazo nas próximas `hours` horas, sem ter vencido (`scopeDueWithin`, APROVACAO-003/062). */
export function isDueWithin(dueAt: Date | null, now: Date, hours: number): boolean {
  if (dueAt === null) {
    return false;
  }
  const time = dueAt.getTime();
  return time >= now.getTime() && time <= now.getTime() + hours * HOUR_MS;
}

// ---------------------------------------------------------------------------
// Link mágico: utilizável? (APROVACAO-029 a APROVACAO-031, APROVACAO-306, APROVACAO-334)

export type MagicLinkUnavailableReason = 'stale_version' | 'revoked' | 'expired' | 'exhausted';

export const MAGIC_LINK_REASONS: Readonly<Record<MagicLinkUnavailableReason, string>> =
  Object.freeze({
    stale_version: 'O post foi alterado depois que este link foi enviado.',
    revoked: 'Este link foi revogado pela agência.',
    expired: 'Este link expirou.',
    exhausted: 'Este link atingiu o limite de usos.',
  });

export interface MagicLinkState {
  revokedAt: Date | null;
  expiresAt: Date;
  usedCount: number;
  maxUses: number;
  boundVersion: number | null;
}

/**
 * Por que o link não serve mais, ou `null` se serve. Diferenças do Laravel
 * (ARQUITETURA, seção 21):
 *
 * - a versão obsoleta vem **antes** do revogado: editar um post aprovado
 *   revoga os links, e o cliente lia "Este link foi revogado pela agência."
 *   (soa como uma ação contra ele) quando a causa é a mesma do post editado
 *   em "Aguardando cliente" (APROVACAO-334); a revogação manual (que não muda
 *   a versão) continua dizendo "revogado";
 * - vencido é `expires_at <= agora`: no segundo exato do vencimento o Laravel
 *   não dava motivo nenhum ("Link indisponível.", APROVACAO-306).
 *
 * `currentVersion` = versão atual do post do link (`null` para link de lote,
 * que não se prende a versão, ou post que não existe mais).
 */
export function magicLinkUnavailableReason(
  link: MagicLinkState,
  currentVersion: number | null,
  now: Date,
): MagicLinkUnavailableReason | null {
  if (
    link.boundVersion !== null &&
    currentVersion !== null &&
    currentVersion !== link.boundVersion
  ) {
    return 'stale_version';
  }
  if (link.revokedAt !== null) {
    return 'revoked';
  }
  if (link.expiresAt.getTime() <= now.getTime()) {
    return 'expired';
  }
  if (link.usedCount >= link.maxUses) {
    return 'exhausted';
  }
  return null;
}

export function isMagicLinkUsable(
  link: MagicLinkState,
  currentVersion: number | null,
  now: Date,
): boolean {
  return magicLinkUnavailableReason(link, currentVersion, now) === null;
}

/**
 * O destinatário do link ainda é aprovador do cliente (VS-02)? `approverEmails` são os
 * e-mails dos aprovadores atuais (`approversOf`), em minúsculas; a comparação não diferencia
 * maiúsculas, como a revogação por e-mail (`revokeValidLinksOfEmail`). Link sem e-mail
 * (avulso, ou só com nome) não depende de aprovador: `true`.
 */
export function recipientStillApproves(
  recipientEmail: string | null,
  approverEmails: ReadonlySet<string>,
): boolean {
  return recipientEmail === null || approverEmails.has(recipientEmail.toLowerCase());
}

// ---------------------------------------------------------------------------
// Para onde vai o envio (composer, página do post e, no passo D2, a fila)

export type ApprovalRoute =
  | { kind: 'internal_review'; via: readonly PostStatus[] }
  | { kind: 'client'; via: readonly PostStatus[] }
  | { kind: 'refused'; message: string };

/**
 * Destino de "Enviar para aprovação" a partir da situação do post, com ou
 * sem revisão interna obrigatória. `via` = transições a fazer, na ordem
 * (todas legais pela máquina de estados). Uma regra só para todos os canais
 * (no Laravel o composer desviava para a revisão interna e a fila não,
 * APROVACAO-308; e várias origens davam erro 500, APROVACAO-209/323,
 * POSTS-224):
 *
 * - rascunho, ajustes solicitados e reprovado: com revisão interna →
 *   "Em revisão interna" (sem pedido nem e-mail); sem → o cliente. O
 *   reprovado passa por rascunho (`rejected → draft`, a única saída legal):
 *   corrigir e reenviar, como o manual do Laravel prometia;
 * - em revisão interna: o envio é a saída da revisão → o cliente;
 * - aguardando cliente: reenvio (links novos, mesmo pedido);
 * - aprovado ou agendado: recusado — reabrir a aprovação sem mudança deixava
 *   `approved_version` igual à atual e os links antigos voltavam a decidir
 *   (APROVACAO-303); quem quer mandar de novo altera o conteúdo, e a edição
 *   já devolve o post ao cliente;
 * - falhou, publicando, publicado, cancelado: recusado com o que fazer.
 */
export function approvalRoute(status: PostStatus, internalReviewRequired: boolean): ApprovalRoute {
  const S = PostStatus;
  switch (status) {
    case S.Draft:
    case S.ChangesRequested:
      return internalReviewRequired
        ? { kind: 'internal_review', via: [S.InReview] }
        : { kind: 'client', via: [S.AwaitingClient] };
    case S.Rejected:
      return internalReviewRequired
        ? { kind: 'internal_review', via: [S.Draft, S.InReview] }
        : { kind: 'client', via: [S.Draft, S.AwaitingClient] };
    case S.InReview:
      return { kind: 'client', via: [S.AwaitingClient] };
    case S.AwaitingClient:
      return { kind: 'client', via: [] };
    case S.Approved:
    case S.Scheduled:
      return { kind: 'refused', message: APPROVAL_MESSAGES.alreadyApproved };
    case S.Failed:
      return { kind: 'refused', message: APPROVAL_MESSAGES.failedPost };
    default:
      return {
        kind: 'refused',
        message: APPROVAL_MESSAGES.notSendable(PostStatus.label(status)),
      };
  }
}

/** O post pode ser decidido agora (aguardando o cliente)? */
export function isAwaitingDecision(status: PostStatus): boolean {
  return status === PostStatus.AwaitingClient;
}

/** Situação do post depois da decisão (APROVACAO-040). */
export function postStatusAfterDecision(decision: ApprovalStatus): PostStatus {
  switch (decision) {
    case ApprovalStatus.Approved:
      return PostStatus.Approved;
    case ApprovalStatus.Rejected:
      return PostStatus.Rejected;
    default:
      return PostStatus.ChangesRequested;
  }
}

/** Verbo do e-mail "decidiu um post" (APROVACAO-159). */
export function decisionVerb(decision: ApprovalStatus): string {
  switch (decision) {
    case ApprovalStatus.Approved:
      return 'aprovou';
    case ApprovalStatus.Rejected:
      return 'reprovou';
    default:
      return 'pediu ajustes em';
  }
}

/** Mensagem de sucesso da decisão pelo link mágico (APROVACAO-080). */
export function decisionSuccessMessage(decision: ApprovalStatus, teamNotified = true): string {
  if (!teamNotified) {
    // O e-mail para a equipe não entrou na fila (B-14): a decisão está gravada, mas "a
    // equipe já foi avisada" seria falso.
    return APPROVAL_MESSAGES.decidedByLinkTeamNotNotified(decision);
  }
  switch (decision) {
    case ApprovalStatus.Approved:
      return APPROVAL_MESSAGES.approvedByLink;
    case ApprovalStatus.Rejected:
      return APPROVAL_MESSAGES.rejectedByLink;
    default:
      return APPROVAL_MESSAGES.changesByLink;
  }
}

/** Primeiro nome para a saudação do e-mail (`Str::before($nome, ' ')`), ou `null`. */
export function firstName(name: string | null | undefined): string | null {
  const trimmed = (name ?? '').trim();
  if (trimmed === '') {
    return null;
  }
  const space = trimmed.indexOf(' ');
  return space === -1 ? trimmed : trimmed.slice(0, space);
}

/** Legenda resumida para e-mail e cartões ("Sem legenda." quando vazia). */
export function captionExcerpt(
  caption: string | null,
  limit: number,
  empty = 'Sem legenda.',
): string {
  const text = caption ?? '';
  return limitText(text.trim() === '' ? empty : text, limit);
}

// ---------------------------------------------------------------------------
// WhatsApp (APROVACAO-065, APROVACAO-066)

export interface WhatsAppApprovalInput {
  clientName: string;
  scheduledAt: Date | null;
  timeZone: string;
  url: string;
  /** Telefone com ou sem máscara (só os dígitos entram); sem ele, a pessoa escolhe o contato. */
  phone?: string | null;
}

/** Texto pré-preenchido, exato como o do Laravel (data no fuso do cliente). */
export function whatsAppApprovalText(input: WhatsAppApprovalInput): string {
  const dateLine =
    input.scheduledAt === null
      ? 'A data a gente combina depois.'
      : `Previsto para ${formatDateTimeIn(input.scheduledAt, input.timeZone)}.`;
  return `Oi! Separei um post de ${input.clientName} para você aprovar.\n\n${dateLine}\n\nÉ só abrir e tocar em Aprovar — não precisa de senha:\n${input.url}`;
}

/**
 * `https://wa.me/` + dígitos do telefone + `?text=` + texto codificado como o
 * `rawurlencode` do PHP (espaço vira `%20`; `encodeURIComponent` deixa
 * `!'()*` sem codificar e o `rawurlencode` os codifica).
 */
export function whatsAppApprovalUrl(input: WhatsAppApprovalInput): string {
  const digits = (input.phone ?? '').replace(/\D+/g, '');
  return `https://wa.me/${digits}?text=${rawUrlEncode(whatsAppApprovalText(input))}`;
}

export function rawUrlEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

// ---------------------------------------------------------------------------
// Textos

export const APPROVAL_MESSAGES = Object.freeze({
  // Decisão (DecideApproval, APROVACAO-036, APROVACAO-073 a APROVACAO-078)
  invalidDecision: 'Decisão inválida.',
  alreadyDecided: 'Este post já foi decidido.',
  /** Lote: a equipe editou e reenviou o post depois que a tela do lote abriu (B-10). */
  batchVersionChanged: (version: number) =>
    `Este post foi alterado depois que a tela abriu (agora está na versão ${version}) e não foi aprovado. Atualize a página para ver a versão nova antes de aprovar.`,
  rejectNeedsReason: 'Diga o motivo da reprovação: sem isso a equipe não sabe o que corrigir.',
  changesNeedNote: 'Descreva o ajuste desejado.',
  versionChanged:
    'O post foi alterado depois que este pedido foi enviado. Peça um link atualizado à agência.',
  notAwaiting: 'Este post não está aguardando decisão.',
  noteTooLong: `O texto pode ter no máximo ${APPROVAL_LIMITS.noteMax.toLocaleString('pt-BR')} caracteres. Resuma e envie de novo: o que você escreveu continua no campo.`,
  nameTooLong: `O nome pode ter no máximo ${APPROVAL_LIMITS.nameMax} caracteres. Encurte e envie de novo.`,
  postRequired:
    'Não deu para saber qual post você decidiu. Recarregue a página e toque de novo no botão.',
  // Sucesso pelo link (APROVACAO-080)
  approvedByLink: 'Aprovado. A equipe já foi avisada.',
  rejectedByLink: 'Reprovado. A equipe recebeu o seu motivo.',
  changesByLink: 'Ajuste solicitado. A equipe recebeu o seu recado.',
  /**
   * Decisão gravada, mas o e-mail para a equipe não entrou na fila (serviço interno fora do
   * ar, B-14). Tela do cliente: sem detalhe técnico, com o que fazer.
   */
  decidedByLinkTeamNotNotified: (decision: ApprovalStatus) =>
    `${decision === ApprovalStatus.Approved ? 'Aprovado' : decision === ApprovalStatus.Rejected ? 'Reprovado' : 'Ajuste solicitado'}. A sua resposta ficou registrada, mas não conseguimos avisar a equipe por e-mail agora: ela vê a resposta ao abrir a fila de aprovação. Se for urgente, avise a equipe por outro canal.`,
  // Fila/portal (APROVACAO-082 a APROVACAO-085), para o passo D2
  decisionRecorded: 'Decisão registrada. A equipe foi avisada.',
  /** A decisão pelo portal ou pela fila, com o e-mail à equipe que não saiu (B-14). */
  decisionRecordedTeamNotNotified:
    'Decisão registrada, mas não conseguimos avisar a equipe por e-mail agora: ela vê a decisão ao abrir a fila de aprovação. Se for urgente, avise a equipe por outro canal.',
  /** "Aprovar todos" com o e-mail à equipe que não saiu (B-14): vai depois da contagem. */
  approvedManyTeamNotNotified:
    'Não conseguimos avisar a equipe por e-mail agora: ela vê as aprovações ao abrir a fila de aprovação.',
  nothingToApprove: 'Nada pendente para aprovar.',
  approvedMany: (count: number) => `${count} post(s) aprovado(s).`,
  linksSent: (count: number) => `Link enviado para ${count} pessoa(s).`,
  linkWithoutApprover:
    'Nenhum aprovador cadastrado para este cliente — gerei um link para você enviar à mão.',
  internalCommentSaved: 'Comentário interno salvo — o cliente não vê.',
  commentSaved: 'Comentário enviado.',
  commentRequired: 'Escreva o comentário antes de enviar.',
  commentTooLong: `O comentário pode ter no máximo ${APPROVAL_LIMITS.commentMax.toLocaleString('pt-BR')} caracteres. Resuma e envie de novo.`,
  /**
   * "Comentar" sem conexão (o `fetch` da Server Action rejeitou): não dá para
   * saber se o comentário chegou, e o texto continua no campo.
   */
  commentConnectionLost:
    'Sem conexão com o servidor: não deu para confirmar se o comentário foi enviado. O texto continua no campo: confira a conexão e envie de novo; se ele já aparecer na conversa depois de atualizar a página, não precisa reenviar.',
  // Composer e página do post (APROVACAO-049, APROVACAO-050)
  sentToInternalReview: 'Enviado para revisão interna.',
  sentToClient: (emails: number) =>
    `Enviado para o cliente aprovar — ${emails} e-mail(s) a caminho.`,
  sentWithoutApprover:
    'Pedido aberto. Nenhum aprovador cadastrado neste cliente: use "Gerar link" na seção "Aprovação" abaixo para copiar o link ou mandar por WhatsApp.',
  resent: (emails: number) => `Links novos enviados — ${emails} e-mail(s) a caminho.`,
  /**
   * O pedido foi aberto (ou os links reemitidos), mas o e-mail "Aprovação pendente" não
   * entrou na fila (serviço interno fora do ar, B-14). Os links valem e aparecem logo abaixo
   * do retorno (página do post e fila); "Reemitir" manda o e-mail de novo.
   */
  emailNotSent: (failed: number, resent: boolean) =>
    `${resent ? 'Links novos emitidos' : 'Pedido aberto'}, mas ${failed === 1 ? 'o e-mail para o aprovador não saiu' : `${failed} e-mails para os aprovadores não saíram`} agora: um serviço interno está fora do ar. Os links já valem e estão abaixo: copie ou mande por WhatsApp, ou use "Reemitir" em alguns minutos para o e-mail sair de novo.`,
  /** O mesmo, no aviso da página do post depois do envio pelo composer (os links ficam em "Links enviados"). */
  emailNotSentFromComposer:
    'Pedido aberto, mas o e-mail para o aprovador não saiu agora: um serviço interno está fora do ar. Os links já valem: copie-os em "Links enviados", na seção "Aprovação" abaixo, ou use "Reemitir" em alguns minutos para o e-mail sair de novo.',
  // Recusas do envio
  alreadyApproved:
    'Este post já está aprovado. Para mandar de novo ao cliente, altere o conteúdo: a alteração cria uma versão nova e devolve o post para aprovação.',
  failedPost:
    'Este post falhou na publicação depois de aprovado. Para publicá-lo, reagende-o no calendário; para pedir nova aprovação, altere o conteúdo.',
  notSendable: (statusLabel: string) =>
    `Um post "${statusLabel}" não vai para aprovação. Atualize a página para ver a situação atual.`,
  /** O envio pela página do post sem conexão (o servidor confere a versão e a situação). */
  sendConnectionLost:
    'Sem conexão com o servidor: não deu para confirmar se o post foi enviado. Confira a conexão e atualize a página para ver a situação do post antes de tentar de novo.',
  /**
   * A versão do post mudou depois que a tela abriu (página do post, fila). Neutra quanto à
   * causa, como a recusa do composer (VS-03): pode ter sido outra aba, outra pessoa ou esta
   * mesma aba, que editou o post e voltou pelo histórico do navegador.
   */
  screenVersionChanged: (version: number) =>
    `Este post mudou depois que esta tela abriu (agora está na versão ${version}). Atualize a página para ver a versão atual antes de enviar.`,
  statusChanged: (statusLabel: string) =>
    `A situação deste post mudou enquanto você trabalhava nele (agora está "${statusLabel}"). Atualize a página para ver o que aconteceu antes de enviar de novo.`,
  // Links
  linkRevoked: 'Link revogado. Quem tiver este link não consegue mais decidir por ele.',
  linkAlreadyRevoked: 'Este link já estava revogado.',
  linkRevokeConnectionLost:
    'Sem conexão com o servidor: não deu para confirmar se o link foi revogado. Confira a conexão e atualize a página antes de tentar de novo.',
  linkNotFound: 'Este link não existe mais. Atualize a página para ver os links atuais deste post.',
  /**
   * Reemitir revoga o link da linha e os outros que ainda valem para a mesma
   * pessoa (os de versão antiga já não valiam): "os links anteriores".
   */
  linkReissued:
    'Link novo emitido; os links anteriores desta pessoa para este post deixaram de valer. Copie o link abaixo ou mande por WhatsApp.',
  linkReissuedAvulso:
    'Link avulso novo emitido; os links avulsos anteriores deste post deixaram de valer. Copie o link abaixo ou mande por WhatsApp.',
  /**
   * Reemitir um link de lote (sem post): a revogação alcança os links de lote
   * da pessoa (ou os avulsos de lote) **no cliente inteiro**, não "deste post"
   * (B-13). Nenhuma tela lista link de lote ainda; o texto fica certo para
   * quando a fila oferecer o lote.
   */
  linkReissuedBatch:
    'Link de lote novo emitido; os links de lote anteriores desta pessoa neste cliente deixaram de valer. Copie o link abaixo ou mande por WhatsApp.',
  linkReissuedBatchAvulso:
    'Link de lote avulso novo emitido; os links de lote avulsos anteriores deste cliente deixaram de valer. Copie o link abaixo ou mande por WhatsApp.',
  linkReissueConnectionLost:
    'Sem conexão com o servidor: não deu para confirmar se o link foi reemitido. Confira a conexão e atualize a página antes de tentar de novo.',
  linkReissuedEmailed:
    'Link novo emitido e enviado por e-mail; os links anteriores desta pessoa para este post deixaram de valer. Ele também está abaixo para copiar.',
  /** Reemitido, mas o e-mail não entrou na fila (serviço interno fora do ar, B-14). */
  linkReissuedEmailFailed:
    'Link novo emitido, mas o e-mail não saiu agora: um serviço interno está fora do ar. Os links anteriores desta pessoa para este post deixaram de valer; copie o link abaixo ou mande por WhatsApp, ou use "Reemitir" de novo em alguns minutos.',
  /**
   * Diálogo do "Reemitir" (vale também na linha de um link já revogado). A linha só oferece
   * "Reemitir" a quem ainda é aprovador do cliente (VS-02): o novo vai por e-mail.
   */
  linkReissueConfirm:
    'Os links desta pessoa para este post deixam de valer, inclusive um mais novo que ainda esteja valendo. O novo vai por e-mail para ela e também aparece aqui para copiar ou mandar por WhatsApp.',
  /** O mesmo, num link com nome e sem e-mail (dado importado do Laravel): nada vai por e-mail. */
  linkReissueConfirmNoEmail:
    'Os links desta pessoa para este post deixam de valer, inclusive um mais novo que ainda esteja valendo. Este link não tem e-mail: o novo aparece aqui para copiar ou mandar por WhatsApp.',
  /**
   * Na linha do link de quem não é mais aprovador do cliente ("Remover acesso", "Mudar
   * papel"), no lugar do "Reemitir" (VS-02).
   */
  linkRecipientNotApprover: 'Não é mais aprovador deste cliente',
  /**
   * "Reemitir" recusado (409, nada gravado): o link tem e-mail e a pessoa não está mais
   * entre os aprovadores do cliente (VS-02; quem perde o acesso perde o link, B-01).
   */
  linkReissueNotApprover:
    'Esta pessoa não é mais aprovadora deste cliente, então o link não foi reemitido. Para pedir a aprovação a outra pessoa, envie o post para aprovação de novo.',
  linkReissueNotApproverBatch:
    'Esta pessoa não é mais aprovadora deste cliente, então o link de lote não foi reemitido. Para pedir a aprovação a outra pessoa, envie os posts para aprovação de novo.',
  linkReissueConfirmAvulso:
    'Todos os links avulsos deste post deixam de valer, inclusive os que já foram mandados a outras pessoas. O novo aparece aqui para copiar ou mandar por WhatsApp.',
  // Tela do link
  /** O que a página 404 do link diz (`/aprovar/not-found.tsx`), também na decisão. */
  magicLinkGone:
    'Este link de aprovação não existe ou o post foi removido. Confira se abriu o link inteiro, direto do e-mail; se o post foi substituído por uma versão nova, peça um link novo à equipe da agência.',
  unavailableTitle: 'Este link não está mais válido',
  unavailableNext: 'Peça um link novo à equipe — nada do que você aprovou antes foi perdido.',
  tooManyRequests:
    'Este link foi aberto muitas vezes em pouco tempo a partir desta conexão. Aguarde até uma hora e abra de novo direto do e-mail, sem recarregar a página várias vezes.',
  connectionLost:
    'Sem conexão com o servidor: não deu para confirmar se a sua resposta chegou. Confira a internet e recarregue a página para ver a situação do post antes de tentar de novo.',
});
