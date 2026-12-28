import { ApprovalStatus } from '../enums/approval-status';
import { formatBrl } from './money';

/**
 * Revisão de vídeo (ESPEC-FASE-5, frente V; trilha V): marca de tempo do comentário, entregas
 * V1/V2/V3 calculadas dos pedidos de aprovação e contador de rodadas de ajuste contra o limite
 * combinado. Código puro: as telas (cliente e servidor) e os casos de uso importam daqui.
 */

// ---------------------------------------------------------------------------
// Marca de tempo (V-D2)

/** Até 3 horas, o mesmo teto do CHECK `comments_timecode_check` (0019). */
export const TIMECODE_MAX_MS = 10_800_000;

/** Folga sobre a duração lida pelo ffprobe (arredondamento do último quadro). */
export const TIMECODE_DURATION_SLACK_MS = 1000;

const SECONDS_ONLY = /^(\d{1,5})$/;
const MINUTES_SECONDS = /^(\d{1,3}):([0-5]\d)$/;
const HOURS_MINUTES_SECONDS = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/;

/**
 * "12", "0:12", "1:05" ou "1:02:03" → milissegundos. Segundos sempre com dois dígitos depois dos
 * dois-pontos ("0:5" é ambíguo); "0:60", negativo, letras, controles e acima de 3 h → `null`.
 * Espaços nas pontas são tolerados; só dígitos ASCII contam.
 */
export function parseTimecode(text: string | null | undefined): number | null {
  if (typeof text !== 'string') {
    return null;
  }
  const value = text.trim();
  if (value === '' || value.length > 12) {
    return null;
  }
  let seconds: number;
  const onlySeconds = SECONDS_ONLY.exec(value);
  const minutesSeconds = MINUTES_SECONDS.exec(value);
  const full = HOURS_MINUTES_SECONDS.exec(value);
  if (onlySeconds !== null) {
    seconds = Number(onlySeconds[1]);
  } else if (minutesSeconds !== null) {
    seconds = Number(minutesSeconds[1]) * 60 + Number(minutesSeconds[2]);
  } else if (full !== null) {
    seconds = Number(full[1]) * 3600 + Number(full[2]) * 60 + Number(full[3]);
  } else {
    return null;
  }
  const ms = seconds * 1000;
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= TIMECODE_MAX_MS ? ms : null;
}

/** Milissegundos → "0:12", "12:05" ou "1:02:03" (segundos inteiros, para baixo). */
export function formatTimecode(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  }
  return `${minutes}:${ss}`;
}

/** O momento cabe no vídeo? Sem duração conhecida, vale o teto de 3 h (V.4, item 1). */
export function timecodeFitsDuration(ms: number, durationMs: number | null): boolean {
  if (ms < 0 || ms > TIMECODE_MAX_MS) {
    return false;
  }
  return durationMs === null || durationMs <= 0 || ms <= durationMs + TIMECODE_DURATION_SLACK_MS;
}

// ---------------------------------------------------------------------------
// Entregas V1/V2/V3 (V-D3, V-D4, V-D15)

/** Uma linha de `approvals` do post (o que o cálculo precisa). */
export interface DeliveryApprovalRow {
  postVersion: number;
  status: ApprovalStatus;
  /** Ordem estável entre pedidos da mesma versão (o id da linha). */
  order: number;
  roundExcludedAt?: Date | null;
  roundExcludedReason?: string | null;
}

/** Situação de uma entrega para as telas. */
export type DeliveryState =
  | 'pending'
  | 'superseded'
  | 'approved'
  | 'changes_requested'
  | 'rejected';

export interface Delivery {
  /** 1, 2, 3… (posição da versão entre as versões enviadas ao cliente). */
  number: number;
  /** "V1", "V2"… */
  label: string;
  postVersion: number;
  state: DeliveryState;
  /** Decisões que devolveram a peça nesta entrega (ajustes ou reprovação), contadas ou não. */
  returns: number;
  /** Quantas dessas foram tiradas da conta ("Não contar esta rodada"). */
  excluded: number;
}

/**
 * A tela troca a grade de mídias pelo player só quando há um vídeo que toca (com o arquivo
 * original e a URL dele); vídeo sem original (ainda processando, falho, importado sem arquivo)
 * continua na grade com a reserva de sempre (TELAS-429).
 */
export function hasPlayableVideo(media: readonly { videoUrl: string | null }[]): boolean {
  return media.some((item) => item.videoUrl !== null);
}

/** "V2" a partir do número da entrega. */
export function deliveryLabel(number: number): string {
  return `V${number}`;
}

function isReturn(status: ApprovalStatus): boolean {
  return status === ApprovalStatus.ChangesRequested || status === ApprovalStatus.Rejected;
}

/**
 * As entregas do post a partir dos pedidos de aprovação: uma por **versão** enviada (o
 * `dense_rank` sobre `approvals.post_version`, V-D3). Reenviar a mesma versão não cria V nova;
 * pedido pendente de versão antiga conta como V e aparece como "substituída antes da decisão";
 * post sem pedido não tem V. Vale para dados importados (o cálculo é na leitura). A situação de
 * cada entrega é a do pedido mais recente daquela versão.
 */
export function deliveryLabels(
  rows: readonly DeliveryApprovalRow[],
  currentVersion: number,
): Delivery[] {
  const byVersion = new Map<number, DeliveryApprovalRow[]>();
  for (const row of rows) {
    const list = byVersion.get(row.postVersion) ?? [];
    list.push(row);
    byVersion.set(row.postVersion, list);
  }
  const versions = [...byVersion.keys()].sort((a, b) => a - b);
  return versions.map((version, index) => {
    const list = (byVersion.get(version) ?? []).slice().sort((a, b) => a.order - b.order);
    const latest = list[list.length - 1];
    const status = latest?.status ?? ApprovalStatus.Pending;
    let state: DeliveryState;
    if (status === ApprovalStatus.Pending) {
      state = version < currentVersion ? 'superseded' : 'pending';
    } else if (status === ApprovalStatus.Approved) {
      state = 'approved';
    } else if (status === ApprovalStatus.Rejected) {
      state = 'rejected';
    } else if (status === ApprovalStatus.ChangesRequested) {
      state = 'changes_requested';
    } else {
      state = version < currentVersion ? 'superseded' : 'pending';
    }
    const returns = list.filter((row) => isReturn(row.status));
    return {
      number: index + 1,
      label: deliveryLabel(index + 1),
      postVersion: version,
      state,
      returns: returns.length,
      excluded: returns.filter((row) => row.roundExcludedAt != null).length,
    };
  });
}

/** A entrega de uma versão do post (o comentário preso à `post_version`), ou `null`. */
export function deliveryOfVersion(
  deliveries: readonly Delivery[],
  version: number | null | undefined,
): Delivery | null {
  if (version === null || version === undefined) {
    return null;
  }
  return deliveries.find((delivery) => delivery.postVersion === version) ?? null;
}

/** A entrega mais recente (a de maior versão), ou `null` sem pedido. */
export function latestDelivery(deliveries: readonly Delivery[]): Delivery | null {
  return deliveries[deliveries.length - 1] ?? null;
}

const DELIVERY_STATE_LABELS: Readonly<Record<DeliveryState, string>> = Object.freeze({
  pending: 'Aguardando decisão',
  superseded: 'Substituída antes da decisão',
  approved: 'Aprovada',
  changes_requested: 'Ajustes solicitados',
  rejected: 'Reprovada',
});

export function deliveryStateLabel(state: DeliveryState): string {
  return DELIVERY_STATE_LABELS[state];
}

/** "· enviada como V2" do histórico interno de versões (V-D4); vazio na versão não enviada. */
export function versionSentAsLabel(
  deliveries: readonly Delivery[],
  version: number,
): string | null {
  const delivery = deliveryOfVersion(deliveries, version);
  return delivery === null ? null : `enviada como ${delivery.label}`;
}

/**
 * Rótulo da opção do seletor "Entrega" (V-D15): "V3 (atual)" para a entrega da versão atual;
 * "V2"; e, na agência, "Versão atual (ainda não enviada)" quando o post mudou depois da última V.
 */
export function deliveryOptionLabel(delivery: Delivery, currentVersion: number): string {
  return delivery.postVersion === currentVersion ? `${delivery.label} (atual)` : delivery.label;
}

export const CURRENT_UNSENT_OPTION_LABEL = 'Versão atual (ainda não enviada)';

/** "V2 — versão mais recente" no portal, quando a versão atual é a última entrega. */
export function clientDeliveryHeading(delivery: Delivery): string {
  return `${delivery.label} — versão mais recente`;
}

// ---------------------------------------------------------------------------
// Rodadas de ajuste (V-D5 a V-D8)

export type RevisionLimitSource = 'contract' | 'client' | 'none';

/** O limite combinado, lido na hora (V-D6): contrato assinado, senão o cliente, senão nenhum. */
export interface RevisionLimit {
  rounds: number | null;
  source: RevisionLimitSource;
  /** "2026/015" quando vem do contrato. */
  contractNumber: string | null;
  /** Valor da rodada extra pelo contrato (centavos), ou `null`. */
  extraRoundCents: number | null;
}

export const NO_REVISION_LIMIT: RevisionLimit = Object.freeze({
  rounds: null,
  source: 'none',
  contractNumber: null,
  extraRoundCents: null,
});

/**
 * Escolhe o limite (V-D6): (1) contrato **assinado** com `monthly.revisionRoundsPerPiece`; (2)
 * `client_settings.revision_rounds_limit`; (3) sem limite. Contrato de projeto (sem `monthly`) cai
 * no item 2. O valor da rodada extra só vem do contrato, e só quando é o contrato que dá o limite.
 */
export function chooseRevisionLimit(input: {
  contract: {
    number: string | null;
    revisionRoundsPerPiece: number | null;
    extraRoundCents: number | null;
  } | null;
  clientRounds: number | null;
}): RevisionLimit {
  const contract = input.contract;
  if (contract !== null && contract.revisionRoundsPerPiece !== null) {
    return {
      rounds: contract.revisionRoundsPerPiece,
      source: 'contract',
      contractNumber: contract.number,
      extraRoundCents: contract.extraRoundCents,
    };
  }
  if (input.clientRounds !== null) {
    return {
      rounds: input.clientRounds,
      source: 'client',
      contractNumber: null,
      extraRoundCents: null,
    };
  }
  return NO_REVISION_LIMIT;
}

/** Uma decisão do post para a conta das rodadas. */
export interface RoundApprovalRow {
  status: ApprovalStatus;
  roundExcludedAt: Date | null;
}

export interface RevisionRoundsSummary {
  /** Rodadas usadas: decisões que devolveram a peça, menos as tiradas da conta. */
  used: number;
  limit: number | null;
  source: RevisionLimitSource;
  contractNumber: string | null;
  /** Já passou do limite (a última rodada foi extra). */
  isExtra: boolean;
  /** O próximo pedido de ajuste passaria do limite. */
  nextIsExtra: boolean;
  extraRoundCents: number | null;
}

/**
 * Conta as rodadas (V-D5): toda decisão do cliente que devolve a peça ("Ajustes solicitados" ou
 * "Reprovado") conta, menos as marcadas "Não contar" (V-D8). Aprovar não conta; retirada do fluxo
 * por termo de imagem não é decisão e não aparece aqui. Passar do limite só avisa (V-D7).
 */
export function revisionRounds(
  rows: readonly RoundApprovalRow[],
  limit: RevisionLimit,
): RevisionRoundsSummary {
  const used = rows.filter((row) => isReturn(row.status) && row.roundExcludedAt === null).length;
  const max = limit.rounds;
  return {
    used,
    limit: max,
    source: limit.source,
    contractNumber: limit.contractNumber,
    isExtra: max !== null && used > max,
    nextIsExtra: max !== null && used >= max,
    extraRoundCents: limit.extraRoundCents,
  };
}

/** "pelo contrato 2026/015" ou "pelas configurações do cliente". */
export function revisionSourceLabel(summary: RevisionRoundsSummary): string | null {
  switch (summary.source) {
    case 'contract':
      return summary.contractNumber === null
        ? 'pelo contrato'
        : `pelo contrato ${summary.contractNumber}`;
    case 'client':
      return 'pelas configurações do cliente';
    default:
      return null;
  }
}

function roundsWord(count: number): string {
  return count === 1 ? 'rodada' : 'rodadas';
}

/**
 * Bloco "Rodadas de ajuste" da agência (V.5): "1 de 2 usadas · pelo contrato 2026/015"; acima
 * do limite, "3 de 2 — rodada extra (R$ 150,00 cada, pelo contrato)" (o valor só com
 * `commercial.view`); sem limite, o que fazer.
 */
export function agencyRoundsText(
  summary: RevisionRoundsSummary,
  options: { showValue: boolean; clientName: string },
): string {
  if (summary.limit === null) {
    const prefix =
      summary.used === 0 ? '' : `${summary.used} ${roundsWord(summary.used)} até agora. `;
    return `${prefix}Sem limite combinado. Defina as rodadas no contrato ou em Clientes › ${options.clientName} › Aprovação.`;
  }
  const source = revisionSourceLabel(summary);
  if (summary.isExtra) {
    const value =
      options.showValue && summary.extraRoundCents !== null
        ? ` (${formatBrl(summary.extraRoundCents)} cada, ${source ?? 'pelo contrato'})`
        : source === null
          ? ''
          : ` · ${source}`;
    return `${summary.used} de ${summary.limit} — rodada extra${value}`;
  }
  return `${summary.used} de ${summary.limit} usadas${source === null ? '' : ` · ${source}`}`;
}

/**
 * Contador para o cliente (portal e link; V-D7, F.4): só quando há limite. Nunca mostra o número
 * interno da versão nem a fonte técnica.
 */
export function clientRoundsText(summary: RevisionRoundsSummary): string | null {
  if (summary.limit === null) {
    return null;
  }
  if (summary.nextIsExtra) {
    return clientExtraWarning(summary);
  }
  if (summary.used === 0) {
    return `Este post inclui ${summary.limit} ${roundsWord(summary.limit)} de ajuste.`;
  }
  return `Ajustes usados neste post: ${summary.used} de ${summary.limit}.`;
}

/**
 * Aviso perto de "Solicitar ajustes" quando o próximo pedido passa do combinado (V-D7): "Os
 * ajustes incluídos neste post já foram usados (2 de 2)…", com o valor quando o contrato tem.
 */
export function clientExtraWarning(summary: RevisionRoundsSummary): string | null {
  if (summary.limit === null || !summary.nextIsExtra) {
    return null;
  }
  const value =
    summary.extraRoundCents === null ? '' : ` (${formatBrl(summary.extraRoundCents)} por rodada)`;
  if (summary.limit === 0) {
    return `Este post não inclui rodadas de ajuste. Um pedido de ajuste pode ser cobrado à parte${value}, conforme o combinado com a agência.`;
  }
  return `Os ajustes incluídos neste post já foram usados (${summary.used} de ${summary.limit}). Um novo pedido pode ser cobrado à parte${value}, conforme o combinado com a agência.`;
}

/**
 * Selo da fila (V.5): "Rodada 2 de 2" ou "Rodada extra". Com o post aguardando o cliente, a
 * rodada é a que a decisão de agora usaria (as usadas + 1); fora disso, as usadas. Sem limite
 * combinado ou sem rodada, nenhum selo.
 */
export function queueRoundBadge(summary: RevisionRoundsSummary, awaiting: boolean): string | null {
  if (summary.limit === null) {
    return null;
  }
  const round = awaiting ? summary.used + 1 : summary.used;
  if (round < 1) {
    return null;
  }
  return round > summary.limit ? 'Rodada extra' : `Rodada ${round} de ${summary.limit}`;
}

/** Aviso da decisão à equipe (V-D7): "3ª rodada; o combinado é 2.", só acima do limite. */
export function teamRoundNote(summary: RevisionRoundsSummary): string | null {
  if (summary.limit === null || !summary.isExtra) {
    return null;
  }
  if (summary.limit === 0) {
    return `${summary.used}ª rodada; o combinado não inclui ajustes.`;
  }
  return `${summary.used}ª rodada; o combinado é ${summary.limit}.`;
}

/** Motivo de "Não contar esta rodada" (V-D8): até 500 caracteres, nunca mostrado ao cliente. */
export const ROUND_REASON_MAX = 500;

// ---------------------------------------------------------------------------
// Textos das telas (V.5)

export const VIDEO_REVIEW_MESSAGES = Object.freeze({
  // Formulário de comentário
  timecodeLabel: 'Momento do vídeo (m:ss)',
  timecodeHint: 'Opcional. Ex.: 0:12. Pause o vídeo no ponto e toque em Usar o momento atual.',
  useCurrentMoment: 'Usar o momento atual',
  mediaLabel: 'Sobre qual mídia',
  // Player
  back5: 'Voltar 5 s',
  forward5: 'Avançar 5 s',
  commentAtMoment: 'Comentar neste momento',
  retryVideo: 'Tentar de novo',
  deliveryLabel: 'Entrega',
  // Erros (V.5)
  timecodeInvalid: 'Não entendi o momento do vídeo. Use minutos e segundos, como 0:12 ou 1:05.',
  timecodeTooLong: (durationLabel: string) =>
    `O vídeo tem ${durationLabel}. Escolha um momento até ${durationLabel}.`,
  timecodeNeedsVideo: 'Marca de tempo só vale para vídeo. Tire o momento ou escolha o vídeo.',
  mediaNotInPost: 'Esta mídia não faz parte deste post. Recarregue a página e escolha de novo.',
  commentsClosed:
    'Este post já foi decidido. Os comentários desta versão estão fechados; fale com a equipe se precisar.',
  tooManyComments:
    'Muitos comentários em pouco tempo. Espere alguns minutos e envie de novo; o que você escreveu continua no campo.',
  nameRequired: 'Diga seu nome para a equipe saber quem comentou.',
  videoFailed:
    'O vídeo não carregou. Confira a conexão e toque em Tentar de novo. Se a página está aberta há mais de 2 horas, recarregue.',
  videoProcessing: 'O vídeo ainda está sendo preparado. Volte em alguns minutos.',
  roundReasonRequired: 'Diga por que esta rodada não conta (até 500 caracteres).',
  linkViewCannotComment:
    'Este link é só para acompanhar. Se precisa opinar, peça à agência um link de revisão.',
  linkOtherPost:
    'Este link comenta só o post para o qual foi enviado. Abra o link que veio no e-mail daquele post.',
  // Estados vazios (V.5)
  emptyVideoComments:
    'Nenhum comentário neste vídeo. Pause no ponto que quer mudar e toque em Comentar neste momento.',
  notSentYet:
    'Este post ainda não foi enviado ao cliente. A V1 nasce no primeiro envio para aprovação.',
  // Conversa
  videoRemoved: 'vídeo removido do post',
  videoNotInLink: (label: string) =>
    `Este comentário é da ${label}. O vídeo da ${label} não está neste link.`,
  seeVideoOf: (label: string) => `Ver vídeo da ${label}`,
  markDone: 'Marcar como feito',
  undoDone: 'Desfazer feito',
  doneBadge: 'Feito',
  doneSaved: 'Pedido marcado como feito. O cliente vê na próxima entrega, em O que mudou.',
  doneUndone: 'Pedido voltou a ficar em aberto.',
  doneOnlyClient: 'Só pedidos do cliente podem ser marcados como feitos.',
  doneNoUlid: 'Este comentário é de antes da revisão de vídeo e não pode ser marcado como feito.',
  whatChangedTitle: (label: string) => `O que mudou na ${label}`,
  whatChangedHint: 'Pedidos da entrega anterior que a equipe marcou como feitos.',
  finishHint:
    'Quando terminar os comentários, toque em Solicitar ajustes para mandar tudo à equipe.',
  commentSavedLink: 'Comentário enviado. A equipe vê na conversa do post.',
  // Rodadas
  roundsTitle: 'Rodadas de ajuste',
  deliveriesTitle: 'Entregas',
  excludeRound: 'Não contar esta rodada',
  includeRound: 'Contar esta rodada de novo',
  excludeReasonLabel: 'Por que esta rodada não conta',
  excludeReasonHint: 'Só a equipe vê. O cliente nunca vê este motivo.',
  roundExcluded: (label: string) => `A rodada da ${label} não conta mais no limite.`,
  roundIncluded: (label: string) => `A rodada da ${label} voltou a contar no limite.`,
  roundNothingToChange: (label: string, counted: boolean) =>
    counted
      ? `A rodada da ${label} já conta no limite. Nada mudou.`
      : `A rodada da ${label} já está fora da conta. Nada mudou.`,
  roundNotAReturn: (label: string) =>
    `A ${label} não teve pedido de ajuste nem reprovação, então não há rodada para tirar da conta.`,
  deliveryNotFound:
    'Esta entrega não existe mais neste post. Atualize a página para ver as entregas atuais.',
  roundExcludedNote: 'não conta',
});
