import { GalleryMode } from '../enums/gallery-mode';
import { GalleryStatus } from '../enums/gallery-status';
import { addCalendarDays, endOfLocalDay, localDateIn } from './agency-time';
import { formatIn } from './datetime';
import { canonicalJson, sha256Hex } from './evidence';
import { formatBrl } from './money';
import { dueReminderStage, type ReminderStage } from './reminders';
import { whatsAppUrl } from './whatsapp';

/**
 * Regras puras das galerias de prova e entrega (ESPEC-FASES-2-4, F.5.4). Código puro (servidor e
 * navegador): extras e contador, liberação, prazo e validade, lembretes, acesso do visitante,
 * marca d'água, pareamento das editadas, lista do Lightroom, colagem de lista, nomes no .zip,
 * mensagem do WhatsApp, o retrato do comprovante e os textos (`GALLERY_MESSAGES`).
 */

// ---------------------------------------------------------------------------
// Limites (F.12, D19: constantes aqui, sem variável de ambiente nova)

export const GALLERY_LIMITS = Object.freeze({
  titleMax: 120,
  messageMax: 1000,
  reviewerNameMax: 80,
  commentMax: 500,
  reopenReasonMin: 5,
  reopenReasonMax: 500,
  registerReasonMin: 3,
  registerReasonMax: 300,
  unpaidReasonMin: 3,
  unpaidReasonMax: 300,
  extrasPaidNoteMax: 300,
  /** Fotos incluídas no pacote: 1 a 1.000. */
  includedMax: 1000,
  /** Preço da foto extra: até R$ 10.000,00 (1.000.000 de centavos). */
  extraPriceMaxCents: 1_000_000,
  /** Teto de fotos por galeria; aviso a partir de 150. */
  maxItems: 1000,
  warnItemsAt: 150,
  /** Itens por chamada (adicionar da biblioteca, tirar da galeria, liberar escolhidas). */
  batchMax: 500,
  /** 100 MB por arquivo (vídeo maior vai por link `https://`). */
  maxFileBytes: 100 * 1024 * 1024,
  /** Padrões da criação: escolha em 7 dias, disponível por 90. */
  defaultSelectionDays: 7,
  defaultAvailabilityDays: 90,
  /** Com paciente, validade obrigatória de no máximo 90 dias. */
  patientMaxAvailabilityDays: 90,
  pinLength: 6,
  /** PINs errados seguidos que travam o link. */
  pinMaxFailures: 10,
  /** Sessão do visitante: 12 h com PIN, 30 dias sem, nunca além da validade. */
  sessionWithPinSeconds: 12 * 60 * 60,
  sessionWithoutPinSeconds: 30 * 24 * 60 * 60,
  /** "Abriu" conta no máximo uma vez por pessoa a cada 30 min. */
  openWindowSeconds: 30 * 60,
  /** .zip guardado 7 dias; teto de 8 GiB; reserva de 5 GiB de disco livre. */
  zipTtlDays: 7,
  zipMaxBytes: 8 * 1024 ** 3,
  zipDiskReserveBytes: 5 * 1024 ** 3,
  /** Prova e grade saem 90 dias depois de encerrada. */
  proofRetentionDays: 90,
  /** Prova: 1600 px no lado maior; grade: 480 px. */
  proofMaxSide: 1600,
  gridWidth: 480,
  /** Prova pendente há mais de 15 min é reenfileirada (e aparece na Saúde). */
  proofStuckMinutes: 15,
  /** "Seleções paradas" do painel: sem atividade há mais de 7 dias; "prazos" nos próximos 3. */
  stalledSelectionDays: 7,
  dueSoonDays: 3,
  /**
   * Migração 0022 (ESPEC-FASE-5, G5-D10): galeria aberta com a regra antiga "Continuar aberta" e o
   * prazo vencido ganhou estes dias de prazo na subida (nunca além de "Disponível até").
   */
  legacyDeadlineGraceDays: 7,
  /** Pacote nomeado (cópia congelada na galeria, G5-D3): até 120 caracteres. */
  packageNameMax: 120,
});

/** "410 MB", "1,2 GB", "820 KB": o tamanho de um arquivo para a tela e o e-mail. */
export function formatFileSize(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  if (unit === 0) {
    return value === 1 ? '1 byte' : `${Math.round(value)} bytes`;
  }
  const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${String(rounded).replace('.', ',')} ${units[unit]}`;
}

/**
 * Espaço livre que o .zip exige antes de ser pedido (F.5.2): a estimativa × 1,1 mais a reserva de
 * disco. Sem reserva informada vale a de produção (`zipDiskReserveBytes`, 5 GiB); só o servidor
 * do e2e passa outra (`E2E_GALLERY_ZIP_DISK_RESERVE_BYTES`, que o env.ts recusa em produção), para a
 * suíte não depender do disco livre da máquina.
 */
export function zipRequiredFreeBytes(
  estimatedBytes: number,
  reserveBytes: number = GALLERY_LIMITS.zipDiskReserveBytes,
): number {
  return estimatedBytes * 1.1 + reserveBytes;
}

/**
 * Há espaço para montar o .zip (F.5.2): o disco livre cobre a conta de `zipRequiredFreeBytes`. A
 * fronteira aceita — livre igual ao exigido basta; só abaixo dele o pedido é recusado com "O
 * servidor está sem espaço…" (`requestGalleryZip`).
 */
export function zipHasRoom(
  freeBytes: number,
  estimatedBytes: number,
  reserveBytes: number = GALLERY_LIMITS.zipDiskReserveBytes,
): boolean {
  return freeBytes >= zipRequiredFreeBytes(estimatedBytes, reserveBytes);
}

/** Maior arquivo do .zip em ZIP64 (acima de 4 GiB o arquivo precisa do formato estendido). */
export const ZIP64_THRESHOLD_BYTES = 4 * 1024 ** 3;

// ---------------------------------------------------------------------------
// Marca d'água (F.3.4)

export const WATERMARK_SIZES = Object.freeze(['sm', 'md', 'lg'] as const);
export type WatermarkSize = (typeof WATERMARK_SIZES)[number];

export const WATERMARK_SIZE_LABELS: Readonly<Record<WatermarkSize, string>> = Object.freeze({
  sm: 'Pequeno',
  md: 'Médio',
  lg: 'Grande',
});

export type WatermarkConfig =
  | { kind: 'text'; text: string; opacity: number; size: WatermarkSize }
  | { kind: 'logo'; logoSha256: string; opacity: number; size: WatermarkSize };

export const WATERMARK_LIMITS = Object.freeze({
  textMin: 1,
  textMax: 40,
  opacityMin: 0.1,
  opacityMax: 0.6,
  opacityDefault: 0.25,
});

/** Muda quando o desenho da marca muda: todas as provas são refeitas. */
export const WATERMARK_RENDERER_VERSION = 1;

/** "{AGÊNCIA} · PROVA" em maiúsculas, cortado em 40 caracteres sem quebrar o " · PROVA". */
export function defaultWatermarkText(agencyName: string): string {
  const suffix = ' · PROVA';
  const name = agencyName.trim().toLocaleUpperCase('pt-BR') || 'AGÊNCIA';
  const room = WATERMARK_LIMITS.textMax - suffix.length;
  return `${Array.from(name).slice(0, room).join('').trim()}${suffix}`;
}

/** Marca padrão (decisão G-D3): texto, opacidade 25%, tamanho médio. */
export function defaultWatermark(agencyName: string): WatermarkConfig {
  return {
    kind: 'text',
    text: defaultWatermarkText(agencyName),
    opacity: WATERMARK_LIMITS.opacityDefault,
    size: 'md',
  };
}

/**
 * Hash da marca (`watermark_hash`): `sha256(canonicalJson(config) + WATERMARK_RENDERER_VERSION)`.
 * Estável (não depende da ordem das chaves) e muda com a versão do desenho.
 */
export function watermarkHash(config: WatermarkConfig): string {
  return sha256Hex(`${canonicalJson(config)}${WATERMARK_RENDERER_VERSION}`);
}

/**
 * Hash gravado na galeria (`galleries.watermark_hash`) e na prova (`proof_watermark_hash`): o da
 * marca e, com "Marcar também as miniaturas da grade" ligado, um derivado dele (a grade muda, então
 * a prova é refeita). Desligado, é exatamente `watermarkHash(config)`.
 */
export function galleryProofHash(config: WatermarkConfig, watermarkOnGrid: boolean): string {
  const hash = watermarkHash(config);
  return watermarkOnGrid ? sha256Hex(`${hash}:grade`) : hash;
}

/** Os 8 primeiros caracteres do hash, no nome do arquivo da prova e da grade. */
export function watermarkHash8(hash: string): string {
  return hash.slice(0, 8);
}

/**
 * Deslocamento do mosaico por foto (dificulta remover a marca comparando fotos): estável para o
 * mesmo item, entre 0 e `tileSize - 1` nos dois eixos.
 */
export function watermarkTileOffset(itemUlid: string, tileSize: number): { x: number; y: number } {
  if (!Number.isInteger(tileSize) || tileSize < 1) {
    throw new RangeError('O tamanho do bloco da marca precisa ser um inteiro positivo.');
  }
  const hash = sha256Hex(`marca:${itemUlid}`);
  return {
    x: Number.parseInt(hash.slice(0, 8), 16) % tileSize,
    y: Number.parseInt(hash.slice(8, 16), 16) % tileSize,
  };
}

// ---------------------------------------------------------------------------
// Extras, contador e liberação

export interface ExtrasInput {
  /** Fotos na escolha. */
  selected: number;
  /** Fotos incluídas no pacote; `null` = sem limite. */
  included: number | null;
  allowExtras: boolean;
  /** Preço da foto extra em centavos (nulo sem extras). */
  priceCents: number | null;
}

export interface ExtrasResult {
  extras: number;
  totalCents: number;
  /** A escolha passa do pacote numa galeria sem extras (não pode ser enviada assim). */
  blocked: boolean;
}

export function extrasOf(input: ExtrasInput): ExtrasResult {
  const { selected, included, allowExtras, priceCents } = input;
  if (included === null || selected <= included) {
    return { extras: 0, totalCents: 0, blocked: false };
  }
  const extras = selected - included;
  if (!allowExtras) {
    return { extras, totalCents: 0, blocked: true };
  }
  return { extras, totalCents: extras * (priceCents ?? 0), blocked: false };
}

/** Pode incluir mais uma foto? (Sem extras e no limite do pacote, não.) */
export function canAddToSelection(
  input: Omit<ExtrasInput, 'selected'> & { selected: number },
): boolean {
  return !extrasOf({ ...input, selected: input.selected + 1 }).blocked;
}

function photos(count: number): string {
  return count === 1 ? '1 foto' : `${count} fotos`;
}

/**
 * Texto do contador da barra: "12 de 25 incluídas"; acima do pacote, "27 de 25 incluídas · 2
 * extras = R$ 80,00"; sem pacote, "12 fotos na escolha".
 */
export function selectionCounterText(input: ExtrasInput): string {
  const { selected, included } = input;
  if (included === null) {
    return `${photos(selected)} na escolha`;
  }
  const base = `${selected} de ${included} incluídas`;
  const { extras, totalCents, blocked } = extrasOf(input);
  if (extras === 0 || blocked) {
    return base;
  }
  return `${base} · ${extras === 1 ? '1 extra' : `${extras} extras`} = ${formatBrl(totalCents)}`;
}

/** Resumo da revisão: "27 fotos: 25 incluídas + 2 extras × R$ 40,00 = R$ 80,00". */
export function selectionSummaryText(input: ExtrasInput): string {
  const { selected, included, priceCents } = input;
  const { extras, totalCents } = extrasOf(input);
  if (included === null || extras === 0) {
    return photos(selected);
  }
  return `${photos(selected)}: ${included} incluídas + ${extras === 1 ? '1 extra' : `${extras} extras`} × ${formatBrl(priceCents ?? 0)} = ${formatBrl(totalCents)}`;
}

export interface ReleaseCheckInput {
  /** Fotos incluídas no pacote; `null` = sem limite. */
  included: number | null;
  /** Fotos já liberadas antes desta liberação. */
  alreadyReleased: number;
  /** Fotos que esta liberação acrescenta (sem contar as já liberadas). */
  toRelease: number;
  /** As extras da última escolha estão marcadas como pagas. */
  extrasPaid: boolean;
}

export type ReleaseCheck = { kind: 'ok' } | { kind: 'needs_reason'; extraCount: number };

/**
 * Liberar passando do pacote sem as extras pagas exige um motivo ("Liberar sem pagamento",
 * registrado). A conta é por quantidade liberada ao todo.
 */
export function releaseCheck(input: ReleaseCheckInput): ReleaseCheck {
  const { included, alreadyReleased, toRelease, extrasPaid } = input;
  if (included === null || extrasPaid) {
    return { kind: 'ok' };
  }
  const extraCount = Math.max(0, alreadyReleased + toRelease - included);
  return extraCount === 0 ? { kind: 'ok' } : { kind: 'needs_reason', extraCount };
}

// ---------------------------------------------------------------------------
// Prazo, validade e estado calculado

export interface GalleryTimeInput {
  now: Date;
  status: GalleryStatus;
  selectionDueAt: Date | null;
  expiresAt: Date | null;
  /**
   * Já houve fotos liberadas (`release_version > 0`, ESPEC-FASE-5, G5-D9): com o prazo vencido, só
   * a escolha trava; o link continua abrindo para baixar o que já foi liberado. Ausente = nenhuma.
   */
  hasReleased?: boolean;
}

export interface GalleryTimeState {
  /** Passou do "Disponível até". */
  expired: boolean;
  /** Galeria aberta com o prazo de escolha vencido: a escolha travou (regra única, G5-D7). */
  deadlinePassed: boolean;
  /**
   * Prazo vencido sem nada liberado: o link e o portal mostram "Este link expirou" (G5-D7). Com
   * fotos já liberadas (G5-D9), `false`: a escolha trava, mas o link segue aberto para baixar.
   */
  linkExpired: boolean;
  /** Aberta, com o prazo nos próximos 3 dias (painel "Galerias pedindo ação"). */
  dueSoon: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * "Link expirado", "Prazo vencido" e "Expirada" são calculados, não situação (F.3.1). Desde a
 * Fase 5 o prazo vencido é regra única (a escolha trava sempre; a coluna `deadline_rule` saiu na
 * 0022) e nada é apagado: a agência prorroga, registra a escolha, encerra ou exclui (G5-D8).
 */
export function galleryTimeState(input: GalleryTimeInput): GalleryTimeState {
  const { now, status, selectionDueAt, expiresAt } = input;
  const time = now.getTime();
  const expired = expiresAt !== null && expiresAt.getTime() <= time;
  const open = status === GalleryStatus.Open;
  const deadlinePassed = open && selectionDueAt !== null && selectionDueAt.getTime() <= time;
  return {
    expired,
    deadlinePassed,
    linkExpired: deadlinePassed && input.hasReleased !== true,
    dueSoon:
      open &&
      !deadlinePassed &&
      selectionDueAt !== null &&
      selectionDueAt.getTime() - time <= GALLERY_LIMITS.dueSoonDays * DAY_MS,
  };
}

/** A escolha não pode mudar: não está aberta, expirou ou o prazo venceu. */
export function isSelectionLocked(input: GalleryTimeInput): boolean {
  if (input.status !== GalleryStatus.Open) {
    return true;
  }
  const state = galleryTimeState(input);
  return state.expired || state.deadlinePassed;
}

/** Prazos e validade de uma galeria nova ou editada (o que o Zod não confere sozinho). */
export interface GalleryDatesInput {
  now: Date;
  mode: GalleryMode;
  selectionDueAt: Date | null;
  expiresAt: Date | null;
  containsPatients: boolean;
  /** Fuso do cliente: o limite de 90 dias com paciente conta em dias do calendário dele. */
  timeZone: string;
}

/** Erros por campo (`selectionDue`, `expiresOn`), na ordem do formulário; vazio = ok. */
export function galleryDatesProblems(input: GalleryDatesInput): Record<string, string> {
  const { now, mode, selectionDueAt, expiresAt, containsPatients, timeZone } = input;
  const problems: Record<string, string> = {};
  if (mode === GalleryMode.Selection && selectionDueAt !== null && selectionDueAt <= now) {
    problems.selectionDue = GALLERY_MESSAGES.dueMustBeFuture;
  }
  if (expiresAt !== null && expiresAt <= now) {
    problems.expiresOn = GALLERY_MESSAGES.expiresMustBeFuture;
  } else if (
    mode === GalleryMode.Selection &&
    expiresAt !== null &&
    selectionDueAt !== null &&
    expiresAt <= selectionDueAt
  ) {
    problems.expiresOn = GALLERY_MESSAGES.expiresAfterDue;
  }
  if (
    containsPatients &&
    (expiresAt === null ||
      localDateIn(expiresAt, timeZone) >
        addCalendarDays(localDateIn(now, timeZone), GALLERY_LIMITS.patientMaxAvailabilityDays))
  ) {
    problems.expiresOn = GALLERY_MESSAGES.patientNeedsExpiry;
  }
  return problems;
}

/** "Disponível até" (data local) → o último instante do dia no fuso do cliente. */
export function expiresAtFromDate(date: string, timeZone: string): Date {
  return endOfLocalDay(date, timeZone);
}

// ---------------------------------------------------------------------------
// Lembretes do prazo e avisos de validade (sobre `dueReminderStage`)

/**
 * Lembretes do prazo de escolha: 3 dias antes, no dia e 2 dias depois, sempre a partir das 09:00
 * no fuso do cliente (o desenho fixa as 09:00 do "no dia"; os outros dois seguem a mesma hora
 * para nenhum e-mail sair de madrugada). Atraso aceito: 1 dia.
 */
export const GALLERY_REMINDER_STAGES: readonly ReminderStage[] = Object.freeze([
  { offsetDays: -3, notBeforeLocal: '09:00' },
  { offsetDays: 0, notBeforeLocal: '09:00' },
  { offsetDays: 2, notBeforeLocal: '09:00' },
]);

/** Avisos de validade: 7 dias e 1 dia antes de "Disponível até", às 09:00 do cliente. */
export const GALLERY_EXPIRY_STAGES: readonly ReminderStage[] = Object.freeze([
  { offsetDays: -7, notBeforeLocal: '09:00' },
  { offsetDays: -1, notBeforeLocal: '09:00' },
]);

const REMINDER_CATCH_UP_DAYS = 1;

export interface GalleryReminderInput {
  now: Date;
  dueAt: Date;
  currentStage: number;
  timeZone: string;
}

/** Próximo lembrete do prazo devido (1 antes, 2 no dia, 3 depois) ou `null`. */
export function nextReminderStage(input: GalleryReminderInput): number | null {
  return dueReminderStage({
    ...input,
    stages: GALLERY_REMINDER_STAGES,
    catchUpDays: REMINDER_CATCH_UP_DAYS,
  });
}

/** Próximo aviso de validade devido (1 = 7 dias, 2 = 1 dia) ou `null`. */
export function nextExpiryNotice(input: {
  now: Date;
  expiresAt: Date;
  currentStage: number;
  timeZone: string;
}): number | null {
  return dueReminderStage({
    now: input.now,
    dueAt: input.expiresAt,
    currentStage: input.currentStage,
    timeZone: input.timeZone,
    stages: GALLERY_EXPIRY_STAGES,
    catchUpDays: REMINDER_CATCH_UP_DAYS,
  });
}

// ---------------------------------------------------------------------------
// Acesso do visitante pelo link

export type VisitorAccessState =
  | 'ok'
  | 'not_found'
  | 'revoked'
  | 'locked'
  | 'needs_pin'
  | 'expired'
  | 'closed'
  | 'deadline_expired';

export interface VisitorAccessInput {
  now: Date;
  /** Achou a pessoa pelo hash do token. */
  found: boolean;
  galleryStatus: GalleryStatus | null;
  /** Cliente ativo (não arquivado nem excluído). */
  clientActive: boolean;
  linkRevokedAt: Date | null;
  lockedAt: Date | null;
  expiresAt: Date | null;
  /** A galeria tem PIN. */
  pinRequired: boolean;
  /** Cookie de sessão válido (assinatura, versão do link e do PIN atuais). */
  sessionValid: boolean;
  /** Prazo de escolha (ESPEC-FASE-5, G5-D7): vencido sem escolha enviada = link expirado. */
  selectionDueAt: Date | null;
  /** Galeria "Só entrega" não tem prazo de escolha. */
  mode: GalleryMode;
  /** Já houve fotos liberadas (G5-D9): o link continua abrindo para baixar. */
  hasReleased: boolean;
}

/**
 * Estado do link, na ordem de A.4 (`firstUnavailableReason`) com o prazo da Fase 5 (G.4):
 * inexistente (token desconhecido, galeria em rascunho, cliente arquivado ou excluído: 404) →
 * revogado → vencido → encerrado → **prazo vencido** (aberta, seleção, prazo passado e nada
 * liberado: "Este link expirou") → travado → precisa de PIN. Vencido e encerrado mostram o mesmo
 * texto ("ficou disponível até"). Com fotos já liberadas (G5-D9) o prazo vencido não fecha o link:
 * a escolha trava (`isSelectionLocked`) e o resto segue `ok`.
 */
export function visitorAccessState(input: VisitorAccessInput): VisitorAccessState {
  const status = input.galleryStatus;
  const exists = input.found && status !== null && GalleryStatus.clientCanSee(status);
  const expired = input.expiresAt !== null && input.expiresAt.getTime() <= input.now.getTime();
  if (!exists || !input.clientActive) {
    return 'not_found';
  }
  if (input.linkRevokedAt !== null) {
    return 'revoked';
  }
  if (expired) {
    return 'expired';
  }
  if (status === GalleryStatus.Closed) {
    return 'closed';
  }
  if (
    input.mode === GalleryMode.Selection &&
    galleryTimeState({
      now: input.now,
      status,
      selectionDueAt: input.selectionDueAt,
      expiresAt: input.expiresAt,
      hasReleased: input.hasReleased,
    }).linkExpired
  ) {
    return 'deadline_expired';
  }
  if (input.lockedAt !== null) {
    return 'locked';
  }
  return input.pinRequired && !input.sessionValid ? 'needs_pin' : 'ok';
}

/** A galeria já teve fotos liberadas (`release_version` só sobe com liberação, G5-D9). */
export function galleryHasReleased(gallery: { releaseVersion: number }): boolean {
  return gallery.releaseVersion > 0;
}

// ---------------------------------------------------------------------------
// Arquivos: nome sem extensão, editadas, ordem natural, Lightroom, colagem e .zip

// biome-ignore lint/suspicious/noControlCharactersInRegex: é exatamente o que se remove
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Nome sem caminho, sem controles e em NFC. */
function baseName(filename: string): string {
  const clean = filename.normalize('NFC').replace(CONTROL, '');
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return clean.slice(slash + 1).trim();
}

/** Separa nome e extensão ("IMG_0042.JPG" → ["IMG_0042", ".JPG"]); sem extensão, ["nome", ""]. */
export function splitExtension(filename: string): [string, string] {
  const name = baseName(filename);
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1 || !/^[\p{L}\p{N}]{1,10}$/u.test(name.slice(dot + 1))) {
    return [name, ''];
  }
  return [name.slice(0, dot), name.slice(dot)];
}

/** Nome sem extensão em minúsculas (`filename_stem`): pareamento e busca. */
export function filenameStem(filename: string): string {
  return splitExtension(filename)[0].toLocaleLowerCase('pt-BR');
}

/** De onde vem o arquivo entregue de um item liberado. */
export type GalleryDeliverySource = 'final' | 'link' | 'original';

/**
 * O que o cliente recebe ao baixar um item liberado (F.2.1-H, G-D18; revisão G13-03): a editada
 * (não excluída), senão o link `https://` do master (vídeo grande), senão o original. Vídeo
 * entregue pelo link não entra no .zip: o export leve guardado na biblioteca não é o final.
 */
export function galleryDeliverySource(input: {
  hasValidFinal: boolean;
  externalFinalUrl: string | null;
}): GalleryDeliverySource {
  if (input.hasValidFinal) {
    return 'final';
  }
  return input.externalFinalUrl !== null ? 'link' : 'original';
}

/** Sufixos que o editor costuma acrescentar ao exportar ("-editada", "-edit", "_edit", "-final", " (1)"). */
const EDITED_SUFFIX = /(?:-editada|-editado|-edit|_edit|-final| \(\d+\))$/;

function stripEditedSuffixes(stem: string): string {
  let current = stem.trim();
  for (;;) {
    const next = current.replace(EDITED_SUFFIX, '').trim();
    if (next === current) {
      return current;
    }
    current = next;
  }
}

export interface FinalCandidate {
  ulid: string;
  /** `filename_stem` do item (minúsculas, sem extensão). */
  stem: string;
}

export type FinalMatch =
  | { kind: 'matched'; ulid: string }
  | { kind: 'ambiguous'; ulids: string[] }
  | { kind: 'none' };

/**
 * Pareia o arquivo editado com o item da galeria pelo nome: primeiro igual (sem caixa nem
 * extensão), depois sem os sufixos de exportação. Mais de um candidato: `ambiguous` (a tela pede
 * para escolher).
 */
export function matchFinal(
  finalFilename: string,
  candidates: readonly FinalCandidate[],
): FinalMatch {
  const stem = filenameStem(finalFilename);
  const pick = (target: string, strip: boolean): string[] =>
    candidates
      .filter(
        (candidate) => (strip ? stripEditedSuffixes(candidate.stem) : candidate.stem) === target,
      )
      .map((candidate) => candidate.ulid);
  for (const ulids of [pick(stem, false), pick(stripEditedSuffixes(stem), true)]) {
    const unique = [...new Set(ulids)];
    if (unique.length === 1 && unique[0] !== undefined) {
      return { kind: 'matched', ulid: unique[0] };
    }
    if (unique.length > 1) {
      return { kind: 'ambiguous', ulids: unique };
    }
  }
  return { kind: 'none' };
}

const NATURAL = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

/** Ordem natural do nome do arquivo ("IMG_2" antes de "IMG_10"), estável no empate. */
export function naturalCompare(a: string, b: string): number {
  return NATURAL.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * Nomes para colar no filtro de texto do Lightroom ("Nome do arquivo › Contém"): sem extensão
 * (casa com o RAW e com o JPG), sem repetir, separados por ", ".
 */
export function lightroomList(filenames: readonly string[]): string {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const filename of filenames) {
    const [name] = splitExtension(filename);
    const key = name.toLocaleLowerCase('pt-BR');
    if (name !== '' && !seen.has(key)) {
      seen.add(key);
      names.push(name);
    }
  }
  return names.join(', ');
}

export interface PasteCandidate {
  ulid: string;
  /** O número que o cliente vê ("Foto 37"), a partir de 1. */
  number: number;
  /** `filename_stem` (minúsculas, sem extensão). */
  stem: string;
}

export interface PastedSelection {
  /** Itens achados, na ordem em que apareceram, sem repetir. */
  ulids: string[];
  /** Pedaços que não casaram com nenhuma foto (ou com mais de uma). */
  unmatched: string[];
}

/**
 * "Colar lista" do "Registrar escolha pela agência": aceita números das fotos ("12, 15 e 33",
 * "#12") e nomes de arquivo ("IMG_1203 IMG_1207", com ou sem extensão), separados por vírgula,
 * ponto e vírgula, espaço, quebra de linha ou "e". Número que não é de foto tenta o fim do nome
 * ("1203" → IMG_1203), quando só um nome casa.
 */
export function parsePastedSelection(
  text: string,
  candidates: readonly PasteCandidate[],
): PastedSelection {
  const byNumber = new Map(candidates.map((candidate) => [candidate.number, candidate.ulid]));
  const byStem = new Map<string, string[]>();
  for (const candidate of candidates) {
    byStem.set(candidate.stem, [...(byStem.get(candidate.stem) ?? []), candidate.ulid]);
  }
  const tokens = text
    .normalize('NFC')
    .replace(CONTROL, ' ')
    .split(/[\s,;]+/)
    .map((token) => token.trim())
    .filter((token) => token !== '' && token.toLocaleLowerCase('pt-BR') !== 'e');

  const ulids: string[] = [];
  const unmatched: string[] = [];
  const add = (ulid: string) => {
    if (!ulids.includes(ulid)) {
      ulids.push(ulid);
    }
  };
  for (const raw of tokens) {
    const token = raw.replace(/^#/, '');
    if (/^\d+$/.test(token)) {
      const direct = byNumber.get(Number(token));
      if (direct !== undefined) {
        add(direct);
        continue;
      }
      const suffix = new RegExp(`(?:^|\\D)0*${Number(token)}$`);
      const found = candidates.filter((candidate) => suffix.test(candidate.stem));
      if (found.length === 1 && found[0] !== undefined) {
        add(found[0].ulid);
      } else {
        unmatched.push(raw);
      }
      continue;
    }
    const found = byStem.get(filenameStem(token)) ?? [];
    if (found.length === 1 && found[0] !== undefined) {
      add(found[0]);
    } else {
      unmatched.push(raw);
    }
  }
  return { ulids, unmatched };
}

const ZIP_NAME_MAX = 180;

/** Nome seguro de uma entrada do .zip: sem pasta, sem "..", sem controle, sem começar com ponto. */
export function safeZipEntryName(filename: string): string {
  const [rawName, extension] = splitExtension(filename.replace(/[/\\]/g, '_'));
  const name = rawName
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\s]+/, '')
    .replace(/[<>:"|?*]/g, '_')
    .trim();
  const room = Math.max(1, ZIP_NAME_MAX - extension.length);
  const short = Array.from(name || 'foto')
    .slice(0, room)
    .join('')
    .trim();
  return `${short || 'foto'}${extension.toLowerCase()}`;
}

/**
 * Nome da entrada no .zip, sem repetir (sem diferenciar maiúsculas, como no Windows e no macOS):
 * o repetido vira "IMG_0001 (2).jpg". Acrescenta o nome escolhido a `taken` (em minúsculas).
 */
export function zipEntryName(filename: string, taken: Set<string>): string {
  const safe = safeZipEntryName(filename);
  const [name, extension] = splitExtension(safe);
  let candidate = safe;
  for (let copy = 2; taken.has(candidate.toLocaleLowerCase('pt-BR')); copy++) {
    candidate = `${name} (${copy})${extension}`;
  }
  taken.add(candidate.toLocaleLowerCase('pt-BR'));
  return candidate;
}

/** Os nomes de todas as entradas, na ordem, sem repetir. */
export function zipEntryNames(filenames: readonly string[]): string[] {
  const taken = new Set<string>();
  return filenames.map((filename) => zipEntryName(filename, taken));
}

// ---------------------------------------------------------------------------
// Comprovante (F.8.7)

/** Item do retrato do comprovante (`gallery_submissions.items`). */
export interface GallerySubmissionEntry {
  /** ULID do item. */
  u: string;
  /** Nome do arquivo. */
  f: string;
  /** Posição na galeria. */
  p: number;
}

export interface SubmissionSnapshotInput {
  galleryUlid: string;
  round: number;
  items: readonly GallerySubmissionEntry[];
  includedCount: number | null;
  extraCount: number;
  extraUnitPriceCents: number | null;
  submittedAt: Date;
  /** Quem enviou: nome e e-mail (ou o nome de quem registrou pela agência). */
  submittedBy: { name: string; email: string | null };
}

/** Itens do retrato em ordem (posição, depois ULID): o mesmo conjunto dá sempre o mesmo hash. */
export function sortSubmissionEntries(
  items: readonly GallerySubmissionEntry[],
): GallerySubmissionEntry[] {
  return [...items].sort((a, b) => a.p - b.p || (a.u < b.u ? -1 : a.u > b.u ? 1 : 0));
}

/** O que entra no hash do comprovante (chaves do desenho, em português). */
export function submissionSnapshot(input: SubmissionSnapshotInput): Record<string, unknown> {
  return {
    galeria: input.galleryUlid,
    rodada: input.round,
    itens: sortSubmissionEntries(input.items),
    incluidas: input.includedCount,
    extras: input.extraCount,
    preco: input.extraUnitPriceCents,
    enviado_em: input.submittedAt.toISOString(),
    quem: { nome: input.submittedBy.name, email: input.submittedBy.email },
  };
}

/** `snapshot_sha256 = sha256(canonicalJson(retrato))`. */
export function submissionSnapshotSha256(input: SubmissionSnapshotInput): string {
  return sha256Hex(canonicalJson(submissionSnapshot(input)));
}

// ---------------------------------------------------------------------------
// Nomes que o cliente vê de outras pessoas (F.4: só o primeiro nome)

/**
 * Primeiro nome para mostrar a outra pessoa da galeria ("Júlia sugeriu"), mantendo o tratamento
 * ("Dra. Ana Souza" → "Dra. Ana"). Vazio → `null`.
 */
export function galleryFirstName(name: string | null | undefined): string | null {
  const words = (name ?? '')
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '');
  const [first, second] = words;
  if (first === undefined) {
    return null;
  }
  return first.endsWith('.') && second !== undefined ? `${first} ${second}` : first;
}

// ---------------------------------------------------------------------------
// WhatsApp e PIN

/** "482 913": o PIN em dois grupos, para ler e ditar. */
export function formatGalleryPin(pin: string): string {
  return /^\d{6}$/.test(pin) ? `${pin.slice(0, 3)} ${pin.slice(3)}` : pin;
}

/** "12/12" de uma data `AAAA-MM-DD` (data de calendário, sem fuso). */
export function shortCalendarDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return match === null ? date : `${match[3]}/${match[2]}`;
}

const SHORT_WEEKDAYS = Object.freeze(['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']);

/** "sex., 15/01" no fuso informado (o `EEE` do date-fns em pt-BR dá "sexta" e o curto, "sab"). */
export function shortWeekdayDate(date: Date, timeZone: string): string {
  const isoDay = Number(formatIn(date, 'i', timeZone)); // 1 = segunda … 7 = domingo
  return `${SHORT_WEEKDAYS[isoDay % 7]}., ${formatIn(date, 'dd/MM', timeZone)}`;
}

/**
 * "Seu pacote inclui 25 fotos; cada extra custa R$ 40,00." (sem pacote, nulo; sem extras, só o
 * pacote). Vai na mensagem do WhatsApp e no convite por e-mail.
 */
export function galleryPackageText(input: {
  includedCount: number | null;
  allowExtras: boolean;
  extraPriceCents: number | null;
}): string | null {
  if (input.includedCount === null) {
    return null;
  }
  return input.allowExtras && input.extraPriceCents !== null
    ? `Seu pacote inclui ${photos(input.includedCount)}; cada extra custa ${formatBrl(input.extraPriceCents)}.`
    : `Seu pacote inclui ${photos(input.includedCount)}.`;
}

export interface WhatsAppGalleryInput {
  /** Como a agência cadastrou a pessoa ("Dra. Ana"). */
  name: string | null;
  url: string;
  mode: GalleryMode;
  /** Data da sessão (`AAAA-MM-DD`) ou nulo. */
  sessionDate: string | null;
  includedCount: number | null;
  allowExtras: boolean;
  extraPriceCents: number | null;
  selectionDueAt: Date | null;
  timeZone: string;
  /** A galeria tem PIN (o texto avisa que ele vai em mensagem separada; nunca o PIN em si). */
  hasPin: boolean;
  agencyName: string;
}

/**
 * Mensagem pronta para enviar o link: "Olá, Dra. Ana! As fotos da sessão de 12/12 estão prontas
 * para você escolher: {link}. Seu pacote inclui 25 fotos; cada extra custa R$ 40,00. Escolha até
 * sex., 15/01. O PIN vai numa mensagem separada. Qualquer dúvida, responda aqui. — {agência}".
 */
export function whatsAppGalleryText(input: WhatsAppGalleryInput): string {
  const name = (input.name ?? '').trim();
  const parts: string[] = [name === '' ? 'Olá!' : `Olá, ${name}!`];
  const photosOf =
    input.sessionDate === null
      ? 'As suas fotos'
      : `As fotos da sessão de ${shortCalendarDate(input.sessionDate)}`;
  if (input.mode === GalleryMode.Delivery) {
    parts.push(`${photosOf} estão liberadas para baixar: ${input.url}.`);
  } else {
    parts.push(`${photosOf} estão prontas para você escolher: ${input.url}.`);
    const packageText = galleryPackageText(input);
    if (packageText !== null) {
      parts.push(packageText);
    }
    if (input.selectionDueAt !== null) {
      parts.push(`Escolha até ${shortWeekdayDate(input.selectionDueAt, input.timeZone)}.`);
    }
  }
  if (input.hasPin) {
    parts.push('O PIN vai numa mensagem separada.');
  }
  parts.push(`Qualquer dúvida, responda aqui. — ${input.agencyName.trim()}`);
  return parts.join(' ');
}

/** Link do WhatsApp com a mensagem pronta (sem telefone, a pessoa escolhe o contato). */
export function whatsAppGalleryUrl(phone: string | null, input: WhatsAppGalleryInput): string {
  return whatsAppUrl(phone, whatsAppGalleryText(input));
}

// ---------------------------------------------------------------------------
// Textos (F.2): o que aconteceu e o que fazer

export const GALLERY_MESSAGES = Object.freeze({
  // Criar e configurar (F.2.1-A, F.5.1)
  galleryNotFound:
    'Não encontramos esta galeria. Ela pode ter sido excluída. Volte para a lista de galerias e tente de novo.',
  settingsSaved: 'Configurações da galeria salvas.',
  titleRequired: 'Dê um título à galeria.',
  titleTooLong: `Use até ${GALLERY_LIMITS.titleMax} caracteres no título.`,
  messageTooLong: `Use até ${GALLERY_LIMITS.messageMax} caracteres no recado para o cliente.`,
  includedInvalid: `Informe de 1 a ${GALLERY_LIMITS.includedMax} fotos incluídas, ou deixe vazio para não ter limite.`,
  extraPriceRequired: "Informe o preço da foto extra ou desmarque 'Permitir fotos extras'.",
  extraPriceTooHigh: 'O preço da foto extra passa de R$ 10.000,00. Confira o valor.',
  dueMustBeFuture: 'O prazo para escolher precisa ser depois de agora.',
  expiresMustBeFuture: "'Disponível até' precisa ser uma data depois de hoje.",
  expiresAfterDue: "'Disponível até' precisa ser depois do prazo para escolher.",
  patientNeedsExpiry:
    'Galeria com fotos de paciente precisa de data de validade de no máximo 90 dias.',
  patientHelp:
    'Com fotos de paciente, a galeria exige PIN e data de validade de no máximo 90 dias, e não aparece para quem só acompanha no portal. Foto de paciente é dado de saúde (LGPD).',
  invalidDate: 'A data não é válida. Escolha a data no calendário.',
  created: 'Galeria criada. Agora envie as fotos.',
  staleForm:
    'Outra pessoa salvou esta galeria enquanto você editava. Recarregue a página e salve de novo.',
  modeLocked:
    'O modo da galeria só muda enquanto ela é rascunho. Para mudar o modo, crie outra galeria.',
  packageLocked: (included: number | null, priceCents: number | null) =>
    `A escolha já foi enviada com ${included === null ? 'o pacote sem limite' : `o pacote de ${photos(included)}`}${priceCents === null ? '' : ` e ${formatBrl(priceCents)} por extra`}. Reabra a seleção para mudar o pacote ou o preço.`,

  // Fotos (F.2.1-B)
  uploading: (done: number, total: number) => `Enviando ${done} de ${total}…`,
  proofsProgress: (ready: number, total: number) =>
    `Prévias prontas: ${ready} de ${total}. Pode fechar a página: o servidor continua.`,
  alreadyInLibrary: (filename: string) =>
    `${filename} já estava na biblioteca e entrou na galeria.`,
  proofsFailed: (count: number) =>
    `${count === 1 ? '1 foto não pôde ser preparada' : `${count} fotos não puderam ser preparadas`} (o arquivo parece corrompido). Tire-as da galeria e envie de novo.`,
  diskFull:
    'O servidor está sem espaço para receber fotos agora. Avise o administrador (Configurações › Saúde do sistema) e tente de novo depois.',
  manyItems:
    'Galerias com mais de 150 fotos costumam atrasar a escolha. Marque alguns Destaques para ajudar.',
  tooManyItems: 'Uma galeria aceita até 1.000 fotos. Divida em duas galerias.',
  notAttachedSubmitted:
    'A foto foi para a biblioteca, mas não entrou na galeria: a escolha já foi enviada. Reabra a seleção para acrescentar fotos.',
  notAttachedClosed:
    'A foto foi para a biblioteca, mas não entrou na galeria: a galeria está encerrada. Reative a galeria para acrescentar fotos.',
  finalNoMatch: (filename: string) =>
    `${filename} foi para a biblioteca, mas não achamos na galeria uma foto com o mesmo nome. Escolha a foto dela na aba Entrega.`,
  finalAmbiguous: (filename: string) =>
    `${filename} foi para a biblioteca, mas o nome combina com mais de uma foto da galeria. Escolha a foto dela na aba Entrega.`,
  finalMatched: (filename: string) => `${filename} entrou como editada da foto de mesmo nome.`,
  itemsAdded: (added: number, already: number) =>
    `${added === 1 ? '1 foto entrou' : `${added} fotos entraram`} na galeria.${already === 0 ? '' : ` ${already === 1 ? '1 já estava' : `${already} já estavam`} nela.`}`,
  itemsRemoved: (count: number) =>
    `${count === 1 ? '1 foto saiu' : `${count} fotos saíram`} da galeria. As fotos continuam na biblioteca.`,
  itemHighlighted: (on: boolean) =>
    on ? 'Foto marcada como destaque.' : 'Destaque tirado da foto.',
  alreadyInGallery: (filename: string) => `${filename} já estava nesta galeria.`,
  addLockedSubmitted: 'A escolha já foi enviada. Reabra a seleção para acrescentar fotos.',
  itemsLockedClosed: 'A galeria está encerrada. Reative a galeria para mudar as fotos.',
  assetInGallery: (title: string) =>
    `Esta foto está na galeria "${title}". Tire-a da galeria antes de excluir.`,
  libraryItemsGone:
    'Algumas fotos não estão mais na biblioteca. Atualize a página e tente de novo.',
  removeLockedSubmitted: 'A escolha já foi enviada. Reabra a seleção para mudar as fotos.',
  removeHint: 'A foto continua na biblioteca.',
  itemsGone: 'Algumas fotos não estão mais na galeria. Atualize a página e tente de novo.',
  tooManyAtOnce: `Escolha até ${GALLERY_LIMITS.batchMax} fotos por vez.`,
  invalidChoice: 'Escolha uma das opções e tente de novo.',
  externalUrlHttps: 'Use um link que comece com https://.',
  externalUrlTooLong: 'O link é longo demais (até 2.000 caracteres). Use um link mais curto.',

  // Marca d'água (F.2.1-C)
  watermarkWarning:
    "A marca d'água dificulta, mas não impede prints. A proteção de verdade é que o arquivo em alta só sai depois da liberação.",
  watermarkSaved: (total: number) =>
    `Marca d'água salva. As prévias estão sendo refeitas (0 de ${total}). Enquanto isso, o cliente vê as anteriores.`,
  watermarkDefaultNote: 'Dificulta, mas não impede prints. Vale para galerias novas.',
  watermarkTextRequired: "Escreva o texto da marca d'água (até 40 caracteres).",
  watermarkOpacity: 'Escolha uma opacidade entre 10% e 60%.',
  watermarkLogoMissing: "Envie o logo da marca d'água em Configurações › Galerias antes de usá-lo.",
  watermarkLogoWrongType:
    "Envie o logo da marca d'água em PNG ou WebP, de preferência com fundo transparente.",
  watermarkLogoSaved: "Logo da marca d'água salvo. Escolha 'Logo da agência' na marca para usá-lo.",
  watermarkDefaultSaved:
    "Marca d'água padrão salva. Ela vale para as galerias criadas daqui em diante.",
  previewPhotoOnly:
    "A prévia da marca d'água usa uma foto. Escolha uma foto da galeria e tente de novo.",
  previewConfigInvalid:
    "Não entendemos a marca d'água desta prévia. Confira o texto, a opacidade e o tamanho e tente de novo.",

  // Pessoas e PIN (F.2.1-D)
  reviewerNameRequired: 'Informe o nome da pessoa.',
  reviewerNameTooLong: `Use até ${GALLERY_LIMITS.reviewerNameMax} caracteres no nome.`,
  reviewerEmailInvalid: 'O e-mail não parece certo. Confira e tente de novo.',
  reviewerPhoneInvalid: 'O WhatsApp precisa ter DDD e número, como (81) 99999-0000.',
  reviewerEmailTaken:
    "Este e-mail já tem um link ativo nesta galeria. Use 'Copiar link' ou 'Gerar link novo'.",
  reviewerHelp: 'Um link por pessoa: assim a gente sabe quem escolheu o quê.',
  portalReviewerNoLink: 'Esta pessoa entra pelo portal e não usa link.',
  reviewerNotFound:
    'Não encontramos esta pessoa na galeria. Ela pode ter sido removida. Atualize a página e tente de novo.',
  reviewerSaved: (name: string) => `Pessoa salva: ${name}.`,
  reviewerRemoved: (name: string) =>
    `${name} saiu da galeria. O link dela deixou de valer; as escolhas e os pedidos continuam com o nome.`,
  linkNeedsPublished: 'Publique a galeria para gerar o link desta pessoa.',
  linkClosed: 'A galeria está encerrada. Reative a galeria para gerar ou mudar links.',
  portalReviewerReadOnly:
    'Esta pessoa entra pelo portal: o nome e o e-mail vêm do cadastro dela. Para mudar, edite o acesso dela no cliente.',
  linkIssued: 'Link novo gerado. O link anterior desta pessoa deixou de valer.',
  linkIssuedEmailed: (email: string) =>
    `Link novo gerado e enviado para ${email}. O link anterior desta pessoa deixou de valer.`,
  linkEmailFailed:
    'O link novo foi gerado, mas o e-mail não saiu agora. Copie o link e envie pelo WhatsApp, ou tente de novo em alguns minutos.',
  reviewerNoEmail: 'Esta pessoa não tem e-mail. Copie o link ou envie pelo WhatsApp.',
  linkRevoked: 'Link desativado. Quem tinha este link não entra mais na galeria.',
  linkUnlocked: 'Link desbloqueado. A pessoa pode digitar o PIN de novo.',
  pinDisabled: 'PIN desligado. Quem tem o link entra sem digitar números.',
  pinRevealedNone: 'Esta galeria não tem PIN. Use "Proteger com PIN" para gerar um.',
  lastDecider: 'Esta é a única pessoa que decide. Adicione outra antes de remover.',
  pinShown: (pin: string) =>
    `PIN da galeria: ${formatGalleryPin(pin)}. Mande numa mensagem separada do link.`,
  patientNeedsPin: 'Galeria com fotos de paciente precisa de PIN.',
  creatorCannotShare: 'Peça a um gestor para publicar e enviar o link.',

  // Publicar (F.2.1-E)
  publishNeedsItems: 'Envie ao menos uma foto antes de publicar.',
  publishProofsPending: (count: number) =>
    `Ainda estamos preparando ${count === 1 ? '1 prévia' : `${count} prévias`} com a marca d'água. Leva poucos minutos; a página atualiza sozinha.`,
  publishProofsFailed: (count: number) =>
    `${count === 1 ? '1 foto não pôde ser preparada' : `${count} fotos não puderam ser preparadas`}. Tire-as da galeria ou envie de novo.`,
  publishNeedsDecider:
    "Adicione quem decide antes de publicar: uma pessoa com o papel 'Decide e envia' ou um aprovador do cliente com acesso ao portal.",
  publishPatientNeedsPinAndExpiry:
    'Galeria com fotos de paciente precisa de PIN e de data de validade. Defina em Configurações › Acesso.',
  published: 'Galeria publicada. Envie o link para cada pessoa.',
  publishedInvitesFailed: (count: number) =>
    `Galeria publicada, mas ${count === 1 ? '1 convite por e-mail não saiu' : `${count} convites por e-mail não saíram`} agora. Copie os links e envie pelo WhatsApp, ou reenvie o e-mail em alguns minutos.`,
  alreadyPublished: 'A galeria já foi publicada. Atualize a página para ver a situação atual.',

  // Acompanhar e escolha recebida (F.2.1-F, G)
  neverOpened: 'Ainda não abriu',
  linkLockedAgency: 'Link bloqueado depois de 10 PINs errados.',
  lightroomCopied: (count: number) =>
    `${count === 1 ? '1 nome copiado' : `${count} nomes copiados`}. No Lightroom: Biblioteca › Filtro › Texto › Nome do arquivo › Contém, e cole.`,
  extrasPaid: (dateLabel: string, by: string) =>
    `Extras marcadas como pagas em ${dateLabel} por ${by}.`,
  extrasAlreadyPaid: (dateLabel: string, by: string) =>
    `As extras já estavam marcadas como pagas em ${dateLabel} por ${by}.`,
  noExtras: 'Esta escolha não tem fotos extras.',
  reopenReasonRequired: 'Escreva o motivo (de 5 a 500 caracteres). O cliente vai ver.',
  reopened: (name: string) => `Seleção reaberta. Avisamos ${name}.`,
  alreadyOpen: 'A seleção já está aberta.',
  registerReasonRequired: 'Escreva o motivo do registro pela agência (de 3 a 300 caracteres).',
  registerNeedsItems: 'Escolha ao menos uma foto para registrar.',
  pasteUnmatched: (tokens: readonly string[]) =>
    `Não achamos ${tokens.length === 1 ? 'esta foto' : 'estas fotos'} na galeria: ${tokens.join(', ')}. Confira os números ou nomes e cole de novo.`,

  // Entrega (F.2.1-H)
  finalsMatched: (matched: number, unmatched: number) =>
    `${matched === 1 ? '1 editada pareada' : `${matched} editadas pareadas`} pelo nome.${unmatched === 0 ? '' : ` ${unmatched === 1 ? '1 sem par' : `${unmatched} sem par`}: escolha a foto de cada uma.`}`,
  extrasUnpaid: (count: number) =>
    `${count === 1 ? '1 foto extra ainda não foi marcada como paga' : `${count} fotos extras ainda não foram marcadas como pagas`}.`,
  releaseNeedsReason: (count: number) =>
    `${count === 1 ? '1 foto extra ainda não foi marcada como paga' : `${count} fotos extras ainda não foram marcadas como pagas`}. Marque como pagas ou informe o motivo para liberar mesmo assim.`,
  unpaidReasonRequired: 'Escreva o motivo para liberar sem pagamento (de 3 a 300 caracteres).',
  releaseStale: 'Outra pessoa liberou fotos enquanto você decidia. Confira a lista de novo.',
  released: (count: number, name: string | null) =>
    `Download liberado: ${photos(count)}.${name === null ? '' : ` Avisamos ${name}.`}`,
  releaseNeedsItems: 'Escolha ao menos uma foto para liberar.',

  // Prorrogar o prazo (ESPEC-FASE-5, G.4 e G.5)
  deadlineFormHelp:
    'Quando o prazo vencer, o link para de abrir. As fotos continuam guardadas e você pode prorrogar o prazo.',
  extendDueRequired: 'Escolha a nova data e hora do prazo para escolher.',
  extendDueMustBeFuture: 'O novo prazo precisa ser depois de agora.',
  extendAfterExpiry: (expiresLabel: string) =>
    `'Disponível até' (${expiresLabel}) vem antes do novo prazo. Mude 'Disponível até' em Configurações › Acesso e prorrogue de novo.`,
  extendAlreadySubmitted: 'A escolha já foi enviada. Não há prazo para prorrogar.',
  extendNotOpen:
    'Esta galeria não está esperando a escolha agora (rascunho, encerrada ou só entrega). Publique ou reative a galeria antes de prorrogar o prazo.',
  deadlineExtended: (dueLabel: string, name: string | null) =>
    `Prazo prorrogado para ${dueLabel}. O link voltou a abrir.${name === null ? '' : ` Avisamos ${name}.`}`,
  agencyLinkExpired: (dueLabel: string) => `Link expirado — prazo vencido em ${dueLabel}`,
  agencyDeadlineReleased: (dueLabel: string) =>
    `Prazo vencido em ${dueLabel} — a escolha travou; as fotos liberadas seguem para baixar`,

  // Pacote de fotos (ESPEC-FASE-5, G5-D1 a G5-D6)
  packageArchived:
    "Este pacote foi arquivado agora há pouco. Escolha outro ou use 'Personalizado'.",
  packageNotFound: "Não encontramos este pacote no catálogo. Escolha outro ou use 'Personalizado'.",
  packageContractGone:
    "O contrato deste cliente não tem mais um combinado de fotos. Escolha outro pacote ou use 'Personalizado'.",
  // "Pacote Essencial" vira "Seu pacote Essencial" (sem repetir "pacote"); nunca o valor total.
  packageBanner: (name: string | null, included: number, extraPriceCents: number | null) => {
    const short = name?.replace(/^\s*pacote\s+/iu, '').trim() ?? '';
    return `${short === '' ? 'Seu pacote' : `Seu pacote ${short}`} inclui ${photos(included)}.${extraPriceCents === null ? '' : ` Cada foto extra custa ${formatBrl(extraPriceCents)}.`}`;
  },
  packageNoneInCatalog:
    'Nenhum pacote cadastrado. Preencha os campos abaixo ou cadastre pacotes em Comercial › Catálogo.',

  // Encerrar, reativar e excluir (F.2.1-I)
  reactivateNeedsExpiry: 'A data de disponibilidade já passou. Escolha uma nova data para reabrir.',
  deleteNeedsClosed: 'Encerre a galeria antes de excluir.',
  deleteConfirmTitle: 'Digite o título da galeria para confirmar.',
  closed: 'Galeria encerrada. O link e o portal mostram que ela não está mais disponível.',
  reactivated: 'Galeria reativada. Os links voltaram a abrir.',
  deleted: (title: string) =>
    `A galeria "${title}" foi excluída. As fotos continuam na biblioteca do cliente.`,
  deleteWarning:
    'Excluir apaga as prévias, os links, as escolhas e o comprovante. As fotos continuam na biblioteca do cliente.',

  // Cliente pelo link (F.2.3)
  welcome: (name: string | null) =>
    `${name === null ? 'Olá.' : `Olá, ${name}.`} Suas fotos estão prontas para escolher. Você não precisa criar conta.`,
  welcomeDelivery: (name: string | null) =>
    `${name === null ? 'Olá.' : `Olá, ${name}.`} Suas fotos estão prontas para baixar. Você não precisa criar conta.`,
  reopenedNotice: (agency: string, reason: string) =>
    `A ${agency} reabriu a seleção. Motivo: ${reason}`,
  privacyNotice: (agency: string) =>
    `Usamos seu nome e suas escolhas só para registrar a seleção com a ${agency}.`,
  pinPrompt: (agency: string) => `Digite o PIN de 6 números que a ${agency} enviou.`,
  pinFormat: 'O PIN tem 6 números. Confira e digite de novo.',
  pinWrong: (agency: string, remaining: number) =>
    `PIN incorreto. Confira o PIN enviado pela ${agency}. ${remaining === 1 ? 'Resta 1 tentativa' : `Restam ${remaining} tentativas`} antes de uma pausa de 15 minutos.`,
  pinRateLimitedIp: 'Muitas tentativas a partir desta rede. Aguarde 15 minutos e tente de novo.',
  linkLocked: (agency: string) =>
    `Muitas tentativas erradas. Este link foi bloqueado por segurança. Fale com a ${agency} para receber um novo.`,
  notFound: (agency: string) =>
    `Não encontramos esta galeria. Confira se o link chegou inteiro na mensagem ou peça um novo à ${agency}.`,
  revoked: (agency: string) => `Este link não vale mais. Peça um novo à ${agency}.`,
  expired: (dateLabel: string, agency: string) =>
    `Esta galeria ficou disponível até ${dateLabel}. Fale com a ${agency} para reabrir.`,
  deadlineLocked: (dateLabel: string, agency: string) =>
    `O prazo para escolher terminou em ${dateLabel}. Fale com a ${agency} para receber um novo prazo.`,
  // Prazo vencido = link expirado (ESPEC-FASE-5, G5-D7 a G5-D9): nada é apagado.
  deadlineExpiredTitle: 'Este link expirou',
  deadlineExpired: (dueLabel: string, agency: string) =>
    `O prazo para escolher as fotos terminou em ${dueLabel}. Suas fotos continuam guardadas com a ${agency}. Fale com ela para receber um novo prazo.`,
  deadlineReleasedNotice: (dueLabel: string, untilLabel: string | null) =>
    `O prazo para escolher terminou em ${dueLabel}. Você ainda pode baixar as fotos já liberadas${untilLabel === null ? '.' : ` até ${untilLabel}.`}`,
  portalDeadlineCard: (dueLabel: string, agency: string) =>
    `Prazo encerrado em ${dueLabel} · Fale com a ${agency}`,
  alreadySubmitted: (name: string, dateLabel: string, agency: string) =>
    `A escolha já foi enviada por ${name} em ${dateLabel}. Para mudar, fale com a ${agency}.`,
  selectionChanged:
    'A escolha mudou enquanto você revisava (outra pessoa incluiu ou tirou fotos). Confira a lista de novo e envie.',
  priceChanged: (priceCents: number) =>
    `O preço da foto extra mudou para ${formatBrl(priceCents)}. Confira o total e envie de novo.`,
  offline: 'Não deu para salvar agora (sem conexão). Toque de novo quando a internet voltar.',
  tooManyActions: 'Muitas ações em pouco tempo. Espere um minuto e tente de novo.',
  rateLimited: (wait: string) =>
    `Muitas tentativas em pouco tempo. Espere ${wait} e tente de novo.`,
  reloadForImages: 'Recarregue a página para ver as fotos.',
  reviewerCannotSubmit: (deciderName: string) =>
    `Quem envia a escolha é ${deciderName}. Você pode sugerir fotos e pedir ajustes.`,
  noExtrasAtLimit: (included: number) =>
    `Seu pacote inclui ${photos(included)} e você já escolheu ${included}. Tire uma foto da escolha para incluir outra.`,
  firstExtra: (included: number, priceCents: number) =>
    `Esta foto passa do seu pacote de ${included}. Cada foto extra custa ${formatBrl(priceCents)}.`,
  submitNeedsItems: 'Escolha ao menos uma foto antes de enviar.',
  acknowledgeExtras: (extras: number, totalCents: number) =>
    `Confirme que está de acordo com ${extras === 1 ? 'a foto extra' : `as ${extras} fotos extras`} (${formatBrl(totalCents)}) antes de enviar.`,
  extrasAgreement: (extras: number, totalCents: number, agency: string) =>
    `Estou de acordo com ${extras === 1 ? 'a foto extra' : `as ${extras} fotos extras`} (${formatBrl(totalCents)}), cobradas pela ${agency}.`,
  submitLockWarning: (agency: string) =>
    `Depois de enviar, a escolha fica travada. Para mudar, só falando com a ${agency}.`,
  submitted: (dateLabel: string, agency: string) =>
    `Recebemos sua escolha em ${dateLabel}. A ${agency} já foi avisada e avisa você quando as fotos editadas forem liberadas.`,
  commentNeedsContent: 'Escolha um atalho ou escreva o pedido.',
  commentTooLong: `Use até ${GALLERY_LIMITS.commentMax} caracteres no pedido.`,
  commentAfterSubmit: (agency: string) =>
    `Sua escolha já foi enviada. Para pedir ajustes, fale com a ${agency}.`,
  commentSaved: (label: string) => `Pedido salvo: ${label}.`,
  proofNotice:
    "As prévias têm marca d'água e resolução reduzida. As fotos finais são liberadas depois da escolha.",
  suggesterNotice: (deciderName: string) =>
    `Você pode sugerir fotos e pedir ajustes. Quem envia a escolha é ${deciderName}.`,
  deliveredTitle: 'Suas fotos estão liberadas.',
  mobileDownloadTip:
    'No celular, baixe foto por foto: toque em Baixar. No iPhone, a foto vai para Arquivos; abra e toque em Compartilhar › Salvar imagem. O .zip funciona melhor no computador.',
  zipPreparing:
    'Estamos preparando o arquivo. Pode fechar esta página: avisamos por e-mail quando ficar pronto.',
  zipPreparingNoEmail: 'Estamos preparando o arquivo. Volte a esta página em alguns minutos.',
  zipFailed: 'Não conseguimos preparar o arquivo. Tente de novo ou baixe as fotos uma a uma.',
  zipNothingReleased: (agency: string) =>
    `Ainda não há fotos liberadas para baixar. A ${agency} avisa quando as fotos forem liberadas.`,
  zipNothingReleasedAgency:
    'Ainda não há fotos liberadas. Libere as fotos na aba Entrega e peça o .zip de novo.',
  zipOnlyLinks:
    'Os vídeos liberados vêm pelo link do arquivo original e não entram no .zip. Toque em Baixar em cada vídeo.',
  zipLinksNotice: (count: number) =>
    `${count === 1 ? '1 vídeo vem' : `${count} vídeos vêm`} pelo link do arquivo original e não ${count === 1 ? 'entra' : 'entram'} no .zip: toque em Baixar no próprio vídeo.`,
  zipChanged: 'As fotos liberadas acabaram de mudar. Toque em "Baixar todas" de novo.',
  zipChangedAgency: 'As fotos liberadas acabaram de mudar. Toque em "Preparar .zip" de novo.',
  zipNoDisk: (agency: string) =>
    `O servidor está sem espaço para montar o arquivo agora. Baixe as fotos uma a uma; a ${agency} já foi avisada.`,
  zipTooLarge:
    'As fotos liberadas passam de 8 GB juntas, o limite do arquivo .zip. Baixe as fotos uma a uma.',
  zipClosed: (agency: string) =>
    `Esta galeria não está mais disponível para baixar. Fale com a ${agency} para reabrir.`,

  // Link, sessão e PIN (F.2.3, F.8)
  pinPaused: (wait: string) =>
    `Muitas tentativas de PIN neste link. Aguarde ${wait} e tente de novo.`,
  sessionEnded:
    'Sua visita a esta galeria terminou (o link ou o PIN mudou, ou faz tempo que você entrou). Recarregue a página para entrar de novo.',
  selectionNotOpen:
    'A escolha desta galeria não está aberta agora. Atualize a página para ver a situação atual.',
  deciderCannotSuggest: 'Você decide a escolha: toque no coração para incluir a foto direto.',
  overPackageNoExtras: (included: number, excess: number) =>
    `Seu pacote inclui ${photos(included)} e esta galeria não aceita extras. Tire ${photos(excess)} da escolha para enviar.`,
  packageChanged: (included: number | null) =>
    included === null
      ? 'O pacote mudou: agora não há limite de fotos. Confira o total e envie de novo.'
      : `O pacote mudou para ${photos(included)}. Confira o total e envie de novo.`,
  suggestionSaved: (on: boolean) => (on ? 'Sugestão salva.' : 'Sugestão tirada.'),
  selectionSaved: (on: boolean) => (on ? 'Foto incluída na escolha.' : 'Foto tirada da escolha.'),

  // Agência: reabrir, registrar, extras, liberar, editadas e pedidos (F.2.1-G, H)
  selectionRegistered: (count: number, name: string | null) =>
    `Escolha registrada pela agência: ${photos(count)}.${name === null ? '' : ` Avisamos ${name}.`}`,
  registerNotOpen:
    'A escolha já foi enviada ou a galeria não está aberta. Reabra a seleção para registrar outra escolha.',
  releaseNothingNew: 'Essas fotos já estavam liberadas. Nada mudou.',
  releaseNotPublished: 'Publique a galeria antes de liberar o download.',
  finalSet: (filename: string) => `${filename} agora é a versão editada desta foto.`,
  finalRemoved: 'Versão editada tirada. O download volta a entregar o arquivo original.',
  finalSameAsItem: 'Escolha um arquivo diferente da própria foto para ser a versão editada.',
  externalUrlSaved: 'Link do arquivo final salvo.',
  externalUrlRemoved: 'Link do arquivo final tirado.',
  externalUrlVideoOnly: 'O link do arquivo final vale só para vídeo. Para foto, envie a editada.',
  commentResolved: (on: boolean) =>
    on ? 'Ajuste marcado como feito.' : 'Ajuste marcado como pendente de novo.',
  commentReplied: 'Resposta enviada. O cliente vê na foto.',
  commentNotFound:
    'Não encontramos este pedido de ajuste. Ele pode ter saído com a foto. Atualize a página.',
  submissionNotFound:
    'Não encontramos esta escolha. Ela pode ter sido apagada com a galeria. Atualize a página.',
  downloadNotReady: 'O arquivo ainda está sendo preparado. Volte em alguns minutos.',

  // Portal e listas
  portalEmpty: (agency: string) =>
    `Nenhuma galeria por aqui ainda. Quando a ${agency} publicar suas fotos, elas aparecem nesta página.`,
  agencyEmpty:
    "Nenhuma galeria ainda. Crie a primeira com 'Nova galeria' e envie as fotos da sessão.",
  dashboardEmpty: 'Nenhuma galeria pedindo ação hoje.',
  preparing: 'Preparando',
});
