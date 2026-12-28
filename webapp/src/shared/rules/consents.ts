import { PatientPresence } from '../enums/patient-presence';
import { PostStatus } from '../enums/post-status';
import { addCalendarDays } from './agency-time';

/**
 * Autorizações de uso de imagem (ESPEC-FASE-5, frente C, CFM-D9 a CFM-D15 e CFM-D19; trilha C1) —
 * código puro (servidor e navegador).
 *
 * - Termo = registro + arquivo assinado (CFM-D11). Sem arquivo, "Incompleta": não vale.
 * - Situação calculada (não gravada): revogada → vencida → incompleta → válida. A validade vale até o
 *   último dia, no fuso do cliente (`today` chega como `AAAA-MM-DD` daquele fuso).
 * - Mídia com paciente (anonimizado ou reconhecível) precisa de pelo menos um termo válido ligado e
 *   de nenhum termo ligado revogado ou vencido (CFM-D10): uma foto com duas pessoas, uma revogada,
 *   não segue.
 * - Marcação da mídia (CFM-D9): subir é ir para "Anonimizado" ou "Reconhecível"; baixar é ir para
 *   "Sem paciente" (inclusive de "Sem classificação", revisão adversarial) ou de "Reconhecível"
 *   para "Anonimizado".
 *
 * Nome de quem aparece no termo nunca sai daqui para log, auditoria, notificação ou e-mail
 * (CFM-D11): as mensagens só falam do arquivo da mídia e de datas.
 */

// ---------------------------------------------------------------------------
// Limites

export const CONSENT_LIMITS = Object.freeze({
  nameMax: 120,
  purposeMin: 5,
  purposeMax: 500,
  noteMax: 500,
  /** Arquivo do termo: PDF, JPEG, PNG ou WebP até 10 MB (CFM-D11). */
  fileMaxBytes: 10 * 1024 * 1024,
  /** Mídias ligadas de uma vez (C.4). */
  linkMax: 50,
  /** Aviso de vencimento: até 15 dias antes, no fuso do cliente (C.6). */
  expiryWarningDays: 15,
  /** Revogar, desligar e marcar a mídia refazem sozinhos até 3 vezes antes do 409 (revisão adversarial). */
  attempts: 3,
  /** Lote da rotina `conferir-autorizacoes` (C.6). */
  routineBatch: 50,
});

/** Tipos aceitos no campo do termo (o iPhone converte HEIC para JPEG com esta lista). */
export const CONSENT_FILE_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';

// ---------------------------------------------------------------------------
// Datas

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `AAAA-MM-DD` que existe no calendário? */
export function isConsentDate(value: string): boolean {
  const match = CALENDAR_DATE.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** "10/01/2027" de uma data `AAAA-MM-DD`; inválida → a própria. */
export function consentDateLabel(date: string): string {
  const match = CALENDAR_DATE.exec(date);
  return match === null ? date : `${match[3]}/${match[2]}/${match[1]}`;
}

// ---------------------------------------------------------------------------
// Situação do termo

export const CONSENT_STATUSES = Object.freeze([
  'valid',
  'incomplete',
  'expired',
  'revoked',
] as const);
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export const CONSENT_STATUS_LABELS: Readonly<Record<ConsentStatus, string>> = Object.freeze({
  valid: 'Válida',
  incomplete: 'Incompleta',
  expired: 'Vencida',
  revoked: 'Revogada',
});

/** O que a situação precisa saber do termo (sem nome, sem finalidade). */
export interface ConsentFacts {
  revokedAt: Date | string | null;
  /** O termo tem o arquivo assinado (`file_path` preenchido). */
  hasFile: boolean;
  /** `AAAA-MM-DD`; nulo = sem prazo de validade. */
  validUntil: string | null;
}

/** Vencido em `onDate` (`AAAA-MM-DD`): o último dia de validade ainda vale. */
export function isExpiredOn(validUntil: string | null, onDate: string): boolean {
  return validUntil !== null && validUntil < onDate;
}

/**
 * Situação do termo no dia `onDate` (`AAAA-MM-DD`, no fuso do cliente): revogada primeiro (vale
 * mesmo sem arquivo), depois vencida, depois incompleta (sem arquivo), senão válida.
 */
export function consentStatus(consent: ConsentFacts, onDate: string): ConsentStatus {
  if (consent.revokedAt !== null) {
    return 'revoked';
  }
  if (isExpiredOn(consent.validUntil, onDate)) {
    return 'expired';
  }
  if (!consent.hasFile) {
    return 'incomplete';
  }
  return 'valid';
}

/** Vence nos próximos 15 dias (inclusive hoje e o 15º dia), no fuso do cliente. */
export function isExpiringSoon(validUntil: string | null, today: string): boolean {
  if (validUntil === null || validUntil < today) {
    return false;
  }
  return validUntil <= addCalendarDays(today, CONSENT_LIMITS.expiryWarningDays);
}

/** Filtro da lista `?situacao=` (C.5). */
export const CONSENT_LIST_FILTERS = Object.freeze([
  { value: 'todas', label: 'Todas' },
  { value: 'validas', label: 'Válidas' },
  { value: 'incompletas', label: 'Incompletas' },
  { value: 'vencidas', label: 'Vencidas' },
  { value: 'revogadas', label: 'Revogadas' },
] as const);
export type ConsentListFilter = (typeof CONSENT_LIST_FILTERS)[number]['value'];

const FILTER_STATUS: Readonly<Record<Exclude<ConsentListFilter, 'todas'>, ConsentStatus>> =
  Object.freeze({
    validas: 'valid',
    incompletas: 'incomplete',
    vencidas: 'expired',
    revogadas: 'revoked',
  });

export function parseConsentListFilter(value: unknown): ConsentListFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return CONSENT_LIST_FILTERS.some((filter) => filter.value === raw)
    ? (raw as ConsentListFilter)
    : 'todas';
}

/** O termo entra no filtro escolhido? */
export function matchesConsentFilter(status: ConsentStatus, filter: ConsentListFilter): boolean {
  return filter === 'todas' || FILTER_STATUS[filter] === status;
}

/** "Nenhuma autorização", "1 autorização válida", "2 autorizações válidas" (o que o criador vê). */
export function validConsentsSummary(validCount: number): string {
  if (validCount === 0) {
    return 'Nenhuma autorização válida';
  }
  return validCount === 1 ? '1 autorização válida' : `${validCount} autorizações válidas`;
}

// ---------------------------------------------------------------------------
// Cobertura da mídia (CFM-D10)

export type CoverageKind =
  /** "Sem paciente": não precisa de termo. */
  | 'not_needed'
  /** "Sem classificação": ninguém disse se tem paciente. */
  | 'unclassified'
  /** Paciente com pelo menos um termo válido e nenhum revogado ou vencido. */
  | 'covered'
  /** Paciente sem termo válido (nenhum ligado, ou só incompletos). */
  | 'missing'
  /** Algum termo ligado foi revogado. */
  | 'revoked'
  /** Algum termo ligado venceu. */
  | 'expired';

export interface MediaCoverage {
  kind: CoverageKind;
  /**
   * Com `covered`: a menor validade entre os termos válidos (`AAAA-MM-DD`), nula quando nenhum tem
   * prazo. É o dia até o qual a mídia pode ser publicada (a C2 compara com a data do post).
   */
  validUntil: string | null;
}

/** A marcação diz que aparece paciente (anonimizado ou reconhecível)? */
export function hasPatient(presence: PatientPresence): boolean {
  return presence === PatientPresence.Anonymized || presence === PatientPresence.Recognizable;
}

/**
 * Cobertura da mídia no dia `onDate` (`AAAA-MM-DD`, no fuso do cliente), pelos termos ligados a
 * ela. Revogado vem antes de vencido; os dois vêm antes de "falta termo válido".
 */
export function mediaConsentCoverage(
  presence: PatientPresence,
  consents: readonly ConsentFacts[],
  onDate: string,
): MediaCoverage {
  if (presence === PatientPresence.None) {
    return { kind: 'not_needed', validUntil: null };
  }
  if (presence === PatientPresence.Unknown) {
    return { kind: 'unclassified', validUntil: null };
  }
  const statuses = consents.map((consent) => consentStatus(consent, onDate));
  if (statuses.includes('revoked')) {
    return { kind: 'revoked', validUntil: null };
  }
  if (statuses.includes('expired')) {
    return { kind: 'expired', validUntil: null };
  }
  const valid = consents.filter((_, index) => statuses[index] === 'valid');
  if (valid.length === 0) {
    return { kind: 'missing', validUntil: null };
  }
  const dates = valid
    .map((consent) => consent.validUntil)
    .filter((date): date is string => date !== null)
    .sort();
  return { kind: 'covered', validUntil: dates[0] ?? null };
}

/** A cobertura impede publicar a mídia (paciente sem termo válido, revogado ou vencido)? */
export function coverageBlocksPublishing(kind: CoverageKind): boolean {
  return kind === 'missing' || kind === 'revoked' || kind === 'expired';
}

// ---------------------------------------------------------------------------
// Marcação de paciente (CFM-D9)

/** Valores que a tela pode escolher (ninguém volta para "Sem classificação"). */
export const PATIENT_PRESENCE_CHOICES = Object.freeze([
  PatientPresence.None,
  PatientPresence.Anonymized,
  PatientPresence.Recognizable,
] as const);
export type PatientPresenceChoice = (typeof PATIENT_PRESENCE_CHOICES)[number];

/** Rótulos da escolha "Paciente na imagem" (detalhe da mídia na Biblioteca). */
export const PATIENT_PRESENCE_CHOICE_LABELS: Readonly<Record<PatientPresenceChoice, string>> =
  Object.freeze({
    none: 'Não aparece paciente',
    anonymized: 'Aparece sem identificação',
    recognizable: 'Aparece e pode ser reconhecido',
  });

/**
 * Baixar a marcação (exige quem cuida das autorizações): ir para "Sem paciente" — inclusive de
 * "Sem classificação", que tira a trava da C2 (revisão adversarial) — ou de "Reconhecível" para
 * "Anonimizado".
 */
export function isLoweringPresence(from: PatientPresence, to: PatientPresence): boolean {
  if (from === to) {
    return false;
  }
  return (
    to === PatientPresence.None ||
    (from === PatientPresence.Recognizable && to === PatientPresence.Anonymized)
  );
}

/** Subir a marcação: ir para "Anonimizado" ou "Reconhecível" de uma marcação menor. */
export function isRaisingPresence(from: PatientPresence, to: PatientPresence): boolean {
  return from !== to && hasPatient(to) && !isLoweringPresence(from, to);
}

/** Origem da marcação (a área da permissão `media.upload`, A.4). */
export const PATIENT_PRESENCE_ORIGINS = Object.freeze(['biblioteca', 'conferencia'] as const);
export type PatientPresenceOrigin = (typeof PATIENT_PRESENCE_ORIGINS)[number];

/**
 * Selo na grade da Biblioteca: "Paciente" quando a marcação diz que aparece; "Sem classificação"
 * só em cliente da área médica (onde a C2 trava o envio sem ela).
 */
export function patientBadgeLabel(presence: PatientPresence, medical: boolean): string | null {
  if (hasPatient(presence)) {
    return 'Paciente';
  }
  if (presence === PatientPresence.Unknown && medical) {
    return 'Sem classificação';
  }
  return null;
}

/** Filtro "Paciente" da Biblioteca (`?paciente=`). */
export const PATIENT_FILTERS = Object.freeze([
  { value: 'todas', label: 'Todas' },
  { value: 'sem-classificacao', label: 'Sem classificação' },
  { value: 'com-paciente', label: 'Com paciente' },
  { value: 'sem-autorizacao', label: 'Sem autorização válida' },
] as const);
export type PatientFilter = (typeof PATIENT_FILTERS)[number]['value'];

export function parsePatientFilter(value: unknown): PatientFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return PATIENT_FILTERS.some((filter) => filter.value === raw) ? (raw as PatientFilter) : 'todas';
}

/** O endereço da Biblioteca com o filtro "Paciente" (sem o parâmetro quando é "Todas"). */
export function withPatientFilter(href: string, filter: PatientFilter): string {
  if (filter === 'todas') {
    return href;
  }
  const [path, query = ''] = href.split('?');
  const params = new URLSearchParams(query);
  params.delete('pagina');
  params.set('paciente', filter);
  return `${path}?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Saída do fluxo (CFM-D13)

/**
 * Situações que voltam para "Rascunho" quando o termo deixa de valer (CFM-D13): revisão interna,
 * aguardando cliente, aprovado e agendado; e "Falhou" (só com a publicação automática), que senão
 * voltaria a publicar pelo "Publicar de novo".
 */
export const CONSENT_WITHDRAW_TO_DRAFT: readonly PostStatus[] = Object.freeze([
  PostStatus.InReview,
  PostStatus.AwaitingClient,
  PostStatus.Approved,
  PostStatus.Scheduled,
  PostStatus.Failed,
]);

export type WithdrawOutcome = 'drafted' | 'takedown' | 'publishing' | 'untouched';

/** O que acontece com o post quando a mídia dele perde a autorização. */
export function withdrawOutcomeFor(status: PostStatus): WithdrawOutcome {
  if (CONSENT_WITHDRAW_TO_DRAFT.includes(status)) {
    return 'drafted';
  }
  if (status === PostStatus.Published) {
    return 'takedown';
  }
  if (status === PostStatus.Publishing) {
    return 'publishing';
  }
  return 'untouched';
}

export type WithdrawReason = 'revoked' | 'expired' | 'deleted' | 'unlinked' | 'presence';

/** Resumo da versão nova do post que saiu do fluxo (histórico de versões; sem nome de pessoa). */
export const CONSENT_WITHDRAW_SUMMARIES: Readonly<Record<WithdrawReason, string>> = Object.freeze({
  revoked: 'Voltou a rascunho: a autorização de imagem de uma mídia foi revogada',
  expired: 'Voltou a rascunho: a autorização de imagem de uma mídia venceu',
  deleted: 'Voltou a rascunho: a autorização de imagem de uma mídia foi excluída',
  unlinked: 'Voltou a rascunho: uma mídia ficou sem autorização de imagem válida',
  presence: 'Voltou a rascunho: a marcação de paciente de uma mídia mudou',
});

export interface WithdrawCounts {
  drafted: number;
  takedown: number;
  publishing: number;
}

function posts(count: number): string {
  return count === 1 ? '1 post' : `${count} posts`;
}

/** "{N} posts voltaram para rascunho e {M} publicados vão para a lista de retirada à mão." */
export function withdrawSummary(counts: WithdrawCounts): string | null {
  const parts: string[] = [];
  if (counts.drafted > 0) {
    parts.push(
      counts.drafted === 1
        ? '1 post voltou para rascunho'
        : `${counts.drafted} posts voltaram para rascunho`,
    );
  }
  if (counts.takedown > 0) {
    parts.push(
      counts.takedown === 1
        ? '1 publicado precisa ser retirado do Instagram à mão'
        : `${counts.takedown} publicados precisam ser retirados do Instagram à mão`,
    );
  }
  if (counts.publishing > 0) {
    parts.push(
      counts.publishing === 1
        ? '1 post estava sendo publicado agora: confira na página do post'
        : `${counts.publishing} posts estavam sendo publicados agora: confira na página de cada post`,
    );
  }
  if (parts.length === 0) {
    return null;
  }
  const head = parts.slice(0, -1);
  const last = parts[parts.length - 1];
  return `${head.length === 0 ? last : `${head.join(', ')} e ${last}`}.`;
}

/** Texto da confirmação de "Revogar" (C.5). */
export function revokeQuestion(inFlight: number, published: number): string {
  return `Revogar esta autorização? ${posts(inFlight)} ${inFlight === 1 ? 'volta' : 'voltam'} para rascunho e ${published} ${published === 1 ? 'publicado vai' : 'publicados vão'} para a lista de retirada à mão.`;
}

// ---------------------------------------------------------------------------
// Arquivo do termo

/** Pasta do termo no storage: sai com o cliente (`clients/<id>/`), fora da guarda configurável. */
export function consentFileDirectory(clientId: number, consentUlid: string): string {
  return `clients/${clientId}/autorizacoes/${consentUlid}`;
}

/** Nome do download, sem dado de paciente (o nome original do arquivo é descartado). */
export function consentDownloadName(consentUlid: string, extension: string): string {
  return `autorizacao-${consentUlid}.${extension}`;
}

// ---------------------------------------------------------------------------
// Guarda de restauração (C.7; a trilha X1 liga ao `posts:before-restore`/`after-restore`)

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export type ConsentRestoreAction = 'revoked' | 'deleted' | 'unlinked';

export interface ConsentRestoreItem {
  action: ConsentRestoreAction;
  consentUlid: string;
  /** Só no `unlinked`: a mídia desligada. */
  mediaUlid: string | null;
}

/**
 * Chave da lista `imageConsents` da guarda: `revoked:<termo>`, `deleted:<termo>` ou
 * `unlinked:<termo>:<mídia>` (só ULIDs, como o resto da `RevokedAccess`).
 */
export function consentRestoreKey(item: ConsentRestoreItem): string {
  return item.action === 'unlinked'
    ? `unlinked:${item.consentUlid}:${item.mediaUlid ?? ''}`
    : `${item.action}:${item.consentUlid}`;
}

export function parseConsentRestoreKey(key: string): ConsentRestoreItem | null {
  const [action, consent, media, ...rest] = key.trim().toUpperCase().split(':');
  if (rest.length > 0 || consent === undefined || !ULID_PATTERN.test(consent)) {
    return null;
  }
  if (action === 'REVOKED' || action === 'DELETED') {
    return media === undefined
      ? {
          action: action === 'REVOKED' ? 'revoked' : 'deleted',
          consentUlid: consent,
          mediaUlid: null,
        }
      : null;
  }
  if (action === 'UNLINKED' && media !== undefined && ULID_PATTERN.test(media)) {
    return { action: 'unlinked', consentUlid: consent, mediaUlid: media };
  }
  return null;
}

/** Ordem de restrição da marcação: sem paciente < sem classificação < anonimizado < reconhecível. */
const PRESENCE_RANK: Readonly<Record<PatientPresence, number>> = Object.freeze({
  none: 0,
  unknown: 1,
  anonymized: 2,
  recognizable: 3,
});

/** A marcação mais restrita das duas (a guarda devolve a que subiu depois do ponto). */
export function stricterPresence(a: PatientPresence, b: PatientPresence): PatientPresence {
  return PRESENCE_RANK[a] >= PRESENCE_RANK[b] ? a : b;
}

/** Chave da lista `mediaPatientFlags` da guarda: `<ULID da mídia>:<marcação>`. */
export function patientFlagKey(mediaUlid: string, presence: PatientPresence): string {
  return `${mediaUlid}:${presence}`;
}

export function parsePatientFlagKey(
  key: string,
): { mediaUlid: string; presence: PatientPresence } | null {
  const [ulid, presence, ...rest] = key.trim().split(':');
  const upper = (ulid ?? '').toUpperCase();
  if (rest.length > 0 || !ULID_PATTERN.test(upper)) {
    return null;
  }
  return presence === PatientPresence.Anonymized || presence === PatientPresence.Recognizable
    ? { mediaUlid: upper, presence }
    : null;
}

// ---------------------------------------------------------------------------
// Rotas

const enc = encodeURIComponent;

export const CONSENT_ROUTES = Object.freeze({
  list: (clientUlid: string, filter: ConsentListFilter = 'todas') =>
    `/painel/clientes/${enc(clientUlid)}/autorizacoes${filter === 'todas' ? '' : `?situacao=${enc(filter)}`}`,
  create: (clientUlid: string) => `/painel/clientes/${enc(clientUlid)}/autorizacoes/nova`,
  show: (clientUlid: string, consentUlid: string) =>
    `/painel/clientes/${enc(clientUlid)}/autorizacoes/${enc(consentUlid)}`,
  file: (consentUlid: string) => `/api/autorizacoes/${enc(consentUlid)}/arquivo`,
  /** Envio do arquivo pela porta de anexos (`alvo=image_consent`). */
  upload: (consentUlid: string) => `/api/anexos/enviar?alvo=image_consent&id=${enc(consentUlid)}`,
});

/** Chave do alvo de anexo do termo (`ATTACHMENT_TARGETS`). */
export const CONSENT_ATTACHMENT_TARGET = 'image_consent';

// ---------------------------------------------------------------------------
// Mensagens (toda mensagem diz o que aconteceu e o que fazer)

export const CONSENT_MESSAGES = Object.freeze({
  // Formulário
  subjectKind: 'Escolha quem aparece na imagem: paciente, equipe ou outra pessoa.',
  subjectNameRequired: 'Informe o nome de quem aparece na imagem, como está no termo.',
  subjectNameTooLong: `O nome pode ter até ${CONSENT_LIMITS.nameMax} caracteres. Abrevie e salve de novo.`,
  guardianRequired:
    'Pessoa menor de idade: informe o nome de quem assinou como responsável (LGPD, art. 14).',
  guardianTooLong: `O nome do responsável pode ter até ${CONSENT_LIMITS.nameMax} caracteres. Abrevie e salve de novo.`,
  purposeRequired: `Descreva a finalidade autorizada no termo (pelo menos ${CONSENT_LIMITS.purposeMin} caracteres), por exemplo "Divulgação do tratamento no Instagram da clínica".`,
  purposeTooLong: `A finalidade pode ter até ${CONSENT_LIMITS.purposeMax} caracteres. Resuma e salve de novo.`,
  channelsRequired: 'Marque pelo menos um canal onde a imagem pode ser usada.',
  signedOnInvalid: 'Informe a data em que o termo foi assinado.',
  signedOnFuture: 'A data da assinatura não pode ser depois de hoje. Confira a data no termo.',
  validUntilInvalid:
    'Informe uma data de validade que exista, ou deixe em branco se o termo não tem prazo.',
  validUntilBeforeSigned:
    'A validade não pode ser antes da data da assinatura. Confira as datas no termo.',
  noteTooLong: `O motivo pode ter até ${CONSENT_LIMITS.noteMax} caracteres. Resuma e tente de novo.`,
  client: 'Escolha um cliente da lista.',
  clientArchived:
    'Este cliente foi arquivado e não recebe autorizações novas. Reative o cliente para continuar.',
  // Registro
  notFound: 'Esta autorização não existe mais. Volte para a lista de autorizações do cliente.',
  created: 'Autorização cadastrada. Anexe o termo assinado para ela valer.',
  createdWithFileNext: 'Autorização cadastrada. Enviando o termo assinado…',
  createdFileFailed:
    'Autorização cadastrada, mas o termo assinado não chegou. Anexe o termo de novo nesta página para a autorização valer.',
  updated: 'Autorização salva.',
  unchanged: 'Nada mudou na autorização.',
  inUse: 'Esta autorização já está em uso. Para mudar, revogue e cadastre outra.',
  updateRaced:
    'A autorização ganhou uso novo enquanto você salvava. Confira a situação e salve de novo.',
  incomplete: 'Falta anexar o termo assinado. Sem o arquivo, a autorização não vale.',
  revoked: 'Autorização revogada.',
  alreadyRevoked: 'Esta autorização já tinha sido revogada. Atualize a página para ver a situação.',
  revokedCannotChange:
    'Esta autorização foi revogada e não muda mais. Cadastre outra autorização se a pessoa autorizar de novo.',
  revokeRaced: 'A autorização ganhou uso novo enquanto você revogava. Toque em Revogar de novo.',
  deleteConfirmation: 'Digite "excluir" para confirmar a exclusão.',
  deleteHint: 'O termo e o arquivo saem de vez. Use quando a pessoa pedir a exclusão dos dados.',
  deleted: 'Autorização excluída. O termo e o arquivo saíram de vez.',
  deletePendingTakedown:
    'Há posts publicados com as mídias desta autorização que ainda não foram retirados do ar. Revogue a autorização, retire os posts do Instagram e marque "Já retirei do ar" antes de excluir.',
  deleteRaced: 'A autorização ganhou uso novo enquanto você excluía. Toque em Excluir de novo.',
  // Arquivo
  fileBadType:
    'O arquivo não é PDF, JPEG, PNG ou WebP, ou passa de 10 MB. Envie o termo num desses formatos.',
  fileReceived: 'Termo assinado recebido. A autorização já vale.',
  fileSendFailed:
    'O termo não foi enviado: a conexão caiu ou o servidor não respondeu. Confira a internet e envie de novo.',
  fileRequired: 'Escolha o arquivo do termo assinado ou tire uma foto dele.',
  fileReplaced: 'Termo assinado trocado.',
  fileRevoked:
    'Esta autorização foi revogada e não recebe arquivo. Cadastre outra autorização se a pessoa autorizar de novo.',
  fileInUse:
    'Esta autorização já está em uso com um termo anexado. Para trocar o arquivo, revogue e cadastre outra.',
  fileMissing: 'O arquivo deste termo não foi encontrado. Envie de novo na página da autorização.',
  fileRaced:
    'A autorização ganhou uso novo enquanto o termo era enviado. Atualize a página e envie de novo.',
  // Ligação com mídia
  linkMediaRequired: 'Escolha pelo menos uma mídia para ligar à autorização.',
  linkTooMany: `Ligue até ${CONSENT_LIMITS.linkMax} mídias de cada vez.`,
  linkOtherClient: 'Escolha mídias deste cliente.',
  linkMediaNotFound: 'Uma das mídias não existe mais. Atualize a Biblioteca e escolha de novo.',
  linkNoPatient:
    'Esta mídia está marcada sem paciente. Mude a marcação antes de ligar a autorização.',
  linkRevoked:
    'Esta autorização foi revogada e não pode ser ligada a mídias. Cadastre outra autorização.',
  linkExpired:
    'Esta autorização venceu e não pode ser ligada a mídias. Cadastre outra autorização.',
  linked: 'Mídias ligadas à autorização.',
  linkedOne: 'Mídia ligada à autorização.',
  linkRaced: 'As mídias ganharam uso novo enquanto você ligava. Toque em Ligar de novo.',
  unlinked: 'Mídia desligada da autorização.',
  unlinkNotLinked: 'Esta mídia já não estava ligada a esta autorização. Atualize a página.',
  unlinkPublished:
    'Esta mídia já foi publicada com esta autorização. Para parar de usá-la, revogue a autorização.',
  unlinkRaced: 'A mídia ganhou uso novo enquanto você desligava. Toque em Desligar de novo.',
  // Retirada
  takedownDone: 'Retirada registrada.',
  takedownNotPending:
    'Este post não está na lista de retirada desta autorização. Atualize a página para ver a lista.',
  takedownAlready: 'A retirada deste post já tinha sido registrada.',
  // Marcação da mídia
  presenceSaved: 'Marcação de paciente salva.',
  presenceStale:
    'A marcação desta mídia mudou enquanto você olhava. Feche o detalhe, abra de novo e escolha outra vez.',
  presenceLowerForbidden:
    'Só quem cuida das autorizações de imagem pode tirar a marcação de paciente. Escolha Anonimizado ou Reconhecível, ou peça a essa pessoa.',
  presenceRaced: 'A mídia ganhou uso novo enquanto você marcava. Escolha a marcação de novo.',
  presenceInvalid: 'Escolha se aparece paciente na imagem.',
  // Marcar como publicado (revisão adversarial)
  markPublishedBlocked: (filename: string) =>
    `A autorização de imagem de ${filename} venceu ou foi revogada. Atualize a autorização ou troque a mídia antes de marcar como publicado.`,
  markPublishedMissing: (filename: string) =>
    `A mídia ${filename} tem paciente e não tem autorização de imagem válida. Ligue a autorização na Biblioteca ou troque a mídia antes de marcar como publicado.`,
  // Telas
  emptyList:
    'Nenhuma autorização de imagem cadastrada. Quando um post usar foto ou vídeo de paciente, cadastre aqui o termo assinado.',
  emptyFilter: 'Nenhuma autorização nesta situação. Escolha "Todas" para ver as outras.',
  noPermissionNames:
    'Você vê só a situação das autorizações. O nome de quem aparece e o termo ficam com quem cuida das autorizações de imagem.',
});
