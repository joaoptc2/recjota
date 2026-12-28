import 'server-only';
import { z } from 'zod';
import { formatDate, formatDateTime } from '@/server/lib/dates';
import { galleryDueDateTimeLabel } from '@/shared/galleries-view';
import { firstName } from '@/shared/rules/approvals';
import { formatIn } from '@/shared/rules/datetime';
import { formatFileSize } from '@/shared/rules/galleries';
import { formatBrl } from '@/shared/rules/money';
import { define } from './define';

/**
 * E-mails das galerias depois do convite (ESPEC-FASES-2-4, F.9): escolha recebida (equipe),
 * comprovante (quem enviou), seleção reaberta, fotos liberadas e .zip pronto. Todos falam de um
 * cliente (`aboutClient`, com o `clientUlid` como marcador da exclusão LGPD) e levam o ULID da
 * galeria nos dados. Os que levam o link pessoal do visitante são sensíveis (o job sai do Redis ao
 * terminar); o .zip pronto leva para a galeria, nunca para o arquivo.
 */

const httpUrl = z.url({ protocol: /^https?$/ });
const isoDate = z.iso.datetime({ offset: true });
const galleryUlid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

function photos(count: number): string {
  return count === 1 ? '1 foto' : `${count} fotos`;
}

/** "27 fotos · 25 incluídas + 2 extras (R$ 80,00)" ou "12 fotos". */
export function submissionCountText(data: {
  itemCount: number;
  extraCount: number;
  extraTotalCents: number;
}): string {
  if (data.extraCount === 0) {
    return photos(data.itemCount);
  }
  const included = data.itemCount - data.extraCount;
  return `${photos(data.itemCount)} · ${included} incluídas + ${data.extraCount === 1 ? '1 extra' : `${data.extraCount} extras`} (${formatBrl(data.extraTotalCents)})`;
}

export const gallerySubmittedData = z.object({
  clientName: z.string().min(1),
  galleryTitle: z.string().min(1),
  galleryUlid,
  /** Quem enviou (ou "a agência", no registro pela agência). */
  submittedByName: z.string().min(1),
  channel: z.enum(['link', 'portal', 'agency']),
  itemCount: z.number().int().min(0),
  extraCount: z.number().int().min(0),
  extraTotalCents: z.number().int().min(0),
  submittedAt: isoDate,
  timezone: z.string().min(1),
  /** Aba "Escolha" no painel. */
  galleryUrl: httpUrl,
});

export const galleryReceiptData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  galleryTitle: z.string().min(1),
  galleryUlid,
  channel: z.enum(['link', 'portal', 'agency']),
  itemCount: z.number().int().min(0),
  extraCount: z.number().int().min(0),
  extraTotalCents: z.number().int().min(0),
  submittedAt: isoDate,
  timezone: z.string().min(1),
  /** Motivo de quem registrou pela agência (só no canal `agency`). */
  reason: z.string().nullable(),
  /** Os 12 primeiros caracteres do SHA-256 do comprovante (conferência). */
  receiptCode: z.string().regex(/^[0-9a-f]{12}$/),
  /** O link pessoal da pessoa (ou a página do portal). */
  galleryUrl: httpUrl,
});

export const galleryReopenedData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  galleryTitle: z.string().min(1),
  galleryUlid,
  reason: z.string().min(1),
  dueAt: isoDate.nullable(),
  timezone: z.string().min(1),
  galleryUrl: httpUrl,
});

export const galleryReleasedData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  galleryTitle: z.string().min(1),
  galleryUlid,
  count: z.number().int().min(1),
  expiresAt: isoDate.nullable(),
  timezone: z.string().min(1),
  galleryUrl: httpUrl,
});

export const galleryZipReadyData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  galleryTitle: z.string().min(1),
  galleryUlid,
  sizeBytes: z.number().int().min(0),
  /** Até quando o .zip fica guardado. */
  expiresAt: isoDate,
  timezone: z.string().min(1),
  /** A galeria (o arquivo é baixado de lá, com a sessão da pessoa). */
  galleryUrl: httpUrl,
});

/** Estágio do lembrete do prazo de escolha (F.9): 3 dias antes, no dia, 2 dias depois. */
export const GALLERY_REMINDER_KINDS = ['before', 'today', 'after'] as const;
export type GalleryReminderKind = (typeof GALLERY_REMINDER_KINDS)[number];

export const galleryReminderData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  galleryTitle: z.string().min(1),
  galleryUlid,
  stage: z.enum(GALLERY_REMINDER_KINDS),
  dueAt: isoDate,
  // `deadlineRule` saiu na Fase 5 (G5-D7, regra única); um job antigo na fila com o campo passa
  // assim mesmo (o objeto do Zod descarta chaves que não conhece).
  timezone: z.string().min(1),
  /** O link pessoal da pessoa (ou a página do portal). */
  galleryUrl: httpUrl,
});

/** Prazo prorrogado (ESPEC-FASE-5, G5-D8): o mesmo link voltou a abrir. */
export const galleryDeadlineExtendedData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  galleryTitle: z.string().min(1),
  galleryUlid,
  dueAt: isoDate,
  timezone: z.string().min(1),
  galleryUrl: httpUrl,
});

/** "Novo prazo para escolher suas fotos — {cliente}" (G.5). */
export function galleryDeadlineExtendedSubject(data: { clientName: string }): string {
  return `Novo prazo para escolher suas fotos — ${data.clientName}`;
}

/** A frase principal do e-mail de prazo prorrogado. */
export function galleryDeadlineExtendedSentence(
  data: z.output<typeof galleryDeadlineExtendedData>,
  agencyName: string,
): string {
  return `A ${agencyName} deu um novo prazo para escolher as fotos de "${data.galleryTitle}": até ${galleryDueDateTimeLabel(new Date(data.dueAt), data.timezone)}. O mesmo link voltou a abrir.`;
}

/** Aviso de validade (F.9): 7 dias e 1 dia antes de "Disponível até". */
export const galleryExpiringData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  galleryTitle: z.string().min(1),
  galleryUlid,
  stage: z.enum(['week', 'day']),
  expiresAt: isoDate,
  /** Já há fotos liberadas para baixar (o texto manda baixar antes de sair do ar). */
  hasDownloads: z.boolean(),
  timezone: z.string().min(1),
  galleryUrl: httpUrl,
});

/** Título do lembrete do prazo (o texto da F.9). */
export function galleryReminderHeading(stage: GalleryReminderKind): string {
  switch (stage) {
    case 'before':
      return 'Faltam 3 dias para escolher suas fotos';
    case 'today':
      return 'Hoje é o último dia para escolher';
    case 'after':
      return 'O prazo para escolher passou';
  }
}

/** Assunto do lembrete do prazo: o título, com o cliente no fim como os outros e-mails. */
export function galleryReminderSubject(data: {
  stage: GalleryReminderKind;
  clientName: string;
}): string {
  return `${galleryReminderHeading(data.stage)} — ${data.clientName}`;
}

/** A frase principal do lembrete (texto e HTML usam a mesma). */
export function galleryReminderSentence(
  data: z.output<typeof galleryReminderData>,
  agencyName: string,
): string {
  const due = formatDateTime(data.dueAt, data.timezone);
  switch (data.stage) {
    case 'before':
      return `Faltam 3 dias para escolher as fotos de "${data.galleryTitle}". Escolha até ${due}.`;
    case 'today':
      return `Hoje é o último dia para escolher as fotos de "${data.galleryTitle}": o prazo termina em ${due}.`;
    case 'after':
      // G5-D7/D8 (G.5): o link expirou, mas nada foi apagado; sem botão.
      return `O prazo para escolher terminou em ${formatIn(new Date(data.dueAt), 'dd/MM', data.timezone)}. Suas fotos continuam guardadas: fale com a ${agencyName} para combinar um novo prazo.`;
  }
}

/** "Sua galeria fica disponível até 15/03/2027 — {cliente}" (a data no fuso do cliente). */
export function galleryExpiringSubject(data: z.output<typeof galleryExpiringData>): string {
  return `Sua galeria fica disponível até ${formatDate(data.expiresAt, data.timezone)} — ${data.clientName}`;
}

/** A frase principal do aviso de validade. */
export function galleryExpiringSentence(data: z.output<typeof galleryExpiringData>): string {
  const until = formatDateTime(data.expiresAt, data.timezone);
  const when = data.stage === 'day' ? 'amanhã' : 'em 7 dias';
  return data.hasDownloads
    ? `A galeria "${data.galleryTitle}" sai do ar ${when} (${until}). Baixe as fotos liberadas antes disso.`
    : `A galeria "${data.galleryTitle}" sai do ar ${when} (${until}). Depois disso, só a agência consegue reabrir.`;
}

function greeting(name: string | null): string[] {
  const first = firstName(name);
  return first === null ? [] : [`Olá, ${first}.`, ''];
}

/**
 * Aviso de fotos que saem do servidor pelo tempo de guarda (ESPEC-FASE-5, G.4): um e-mail por
 * pessoa, cliente e estágio (15 dias e 1 dia antes), com as galerias e as datas no fuso da agência.
 * Gestor não liga "Guardar até eu excluir": o texto manda pedir ao proprietário ou a um admin.
 */
export const galleryPurgeScheduledData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  daysBefore: z.number().int().min(0).max(60),
  galleries: z
    .array(z.object({ title: z.string().min(1), purgeDate: z.string().min(1) }))
    .min(1)
    .max(50),
  canHold: z.boolean(),
  /** Configurações › Galerias ou a galeria (uma só). */
  panelUrl: httpUrl,
});

export function galleryPurgeScheduledSubject(
  data: z.output<typeof galleryPurgeScheduledData>,
): string {
  const count = data.galleries.length;
  const what = count === 1 ? 'Fotos de 1 galeria saem' : `Fotos de ${count} galerias saem`;
  const when = data.daysBefore === 1 ? 'amanhã' : `em ${data.daysBefore} dias`;
  return `${what} do servidor ${when} — ${data.clientName}`;
}

/** A frase final do aviso: quem pode guardar e o que fazer. */
export function galleryPurgeScheduledTail(canHold: boolean): string {
  return canHold
    ? 'Para guardar, abra a galeria e toque em Guardar até eu excluir.'
    : 'Para guardar alguma, peça ao proprietário ou a um admin para ligar Guardar até eu excluir.';
}

export const galleryTemplates = {
  'gallery-submitted': define({
    schema: gallerySubmittedData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => `Escolha recebida — ${data.clientName}: ${photos(data.itemCount)}`,
    text: (data, branding) =>
      [
        'Escolha recebida',
        '',
        data.channel === 'agency'
          ? `A escolha de "${data.galleryTitle}" foi registrada pela agência em ${formatDateTime(data.submittedAt, data.timezone)}.`
          : `${data.submittedByName} enviou a escolha de "${data.galleryTitle}" em ${formatDateTime(data.submittedAt, data.timezone)}.`,
        `Cliente: ${data.clientName}`,
        submissionCountText(data),
        '',
        `Abrir a escolha: ${data.galleryUrl}`,
        '',
        branding.name,
      ].join('\n'),
  }),
  'gallery-receipt': define({
    schema: galleryReceiptData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) =>
      data.channel === 'agency'
        ? `Sua escolha foi registrada — ${data.clientName}`
        : `Recebemos sua escolha — ${data.clientName}`,
    text: (data, branding) =>
      [
        data.channel === 'agency' ? 'Sua escolha foi registrada' : 'Recebemos sua escolha',
        '',
        ...greeting(data.recipientName),
        data.channel === 'agency'
          ? `A ${branding.name} registrou a escolha de "${data.galleryTitle}" em ${formatDateTime(data.submittedAt, data.timezone)}.`
          : `Recebemos sua escolha de "${data.galleryTitle}" em ${formatDateTime(data.submittedAt, data.timezone)}.`,
        submissionCountText(data),
        ...(data.reason === null ? [] : [`Motivo: ${data.reason}`]),
        `Código do comprovante: ${data.receiptCode}`,
        '',
        `Ver a galeria: ${data.galleryUrl}`,
        '',
        `A ${branding.name} avisa você quando as fotos editadas forem liberadas. Para mudar a escolha, fale com a ${branding.name}.`,
        '',
        branding.name,
      ].join('\n'),
  }),
  'gallery-reopened': define({
    schema: galleryReopenedData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => `Sua seleção foi reaberta — ${data.clientName}`,
    text: (data, branding) =>
      [
        'Sua seleção foi reaberta',
        '',
        ...greeting(data.recipientName),
        `A ${branding.name} reabriu a seleção de "${data.galleryTitle}". Você pode mudar a escolha e enviar de novo.`,
        `Motivo: ${data.reason}`,
        ...(data.dueAt === null
          ? []
          : [`Escolha até ${formatDateTime(data.dueAt, data.timezone)}.`]),
        '',
        `Ver as fotos: ${data.galleryUrl}`,
        '',
        'Este link é pessoal: não encaminhe.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'gallery-released': define({
    schema: galleryReleasedData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => `Suas fotos estão liberadas para baixar — ${data.clientName}`,
    text: (data, branding) =>
      [
        'Suas fotos estão liberadas',
        '',
        ...greeting(data.recipientName),
        `${photos(data.count)} de "${data.galleryTitle}" ${data.count === 1 ? 'está liberada' : 'estão liberadas'} para baixar.`,
        '',
        `Baixar as fotos: ${data.galleryUrl}`,
        '',
        'No celular, baixe foto por foto. O .zip funciona melhor no computador.',
        ...(data.expiresAt === null
          ? []
          : [`A galeria fica disponível até ${formatDateTime(data.expiresAt, data.timezone)}.`]),
        'Este link é pessoal: não encaminhe.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'gallery-zip-ready': define({
    schema: galleryZipReadyData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => `Seu arquivo .zip está pronto — ${data.clientName}`,
    text: (data, branding) =>
      [
        'Seu arquivo .zip está pronto',
        '',
        ...greeting(data.recipientName),
        `O arquivo com as fotos de "${data.galleryTitle}" (${formatFileSize(data.sizeBytes)}) está pronto.`,
        `Abra a galeria e toque em "Baixar todas": ${data.galleryUrl}`,
        '',
        `O arquivo fica guardado até ${formatDateTime(data.expiresAt, data.timezone)}.`,
        'Este link é pessoal: não encaminhe.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'gallery-reminder': define({
    schema: galleryReminderData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => galleryReminderSubject(data),
    text: (data, branding) =>
      [
        galleryReminderHeading(data.stage),
        '',
        ...greeting(data.recipientName),
        galleryReminderSentence(data, branding.name),
        '',
        ...(data.stage === 'after'
          ? ['Qualquer dúvida, responda este e-mail.']
          : [
              `Ver as fotos: ${data.galleryUrl}`,
              '',
              'Este link é pessoal: não encaminhe. Qualquer dúvida, responda este e-mail.',
            ]),
        '',
        branding.name,
      ].join('\n'),
  }),
  'gallery-purge-scheduled': define({
    schema: galleryPurgeScheduledData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => galleryPurgeScheduledSubject(data),
    text: (data, branding) =>
      [
        'Fotos de galerias vão sair do servidor',
        '',
        ...greeting(data.recipientName),
        `As fotos destas galerias de ${data.clientName} saem do servidor pelo tempo de guarda:`,
        ...data.galleries.map((gallery) => `- ${gallery.title}: ${gallery.purgeDate}`),
        '',
        'A escolha e o comprovante continuam guardados; só as fotos saem.',
        galleryPurgeScheduledTail(data.canHold),
        '',
        `Abrir no painel: ${data.panelUrl}`,
        '',
        branding.name,
      ].join('\n'),
  }),
  'gallery-deadline-extended': define({
    schema: galleryDeadlineExtendedData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => galleryDeadlineExtendedSubject(data),
    text: (data, branding) =>
      [
        'Novo prazo para escolher suas fotos',
        '',
        ...greeting(data.recipientName),
        galleryDeadlineExtendedSentence(data, branding.name),
        '',
        `Escolher as fotos: ${data.galleryUrl}`,
        '',
        'Este link é pessoal: não encaminhe. Qualquer dúvida, responda este e-mail.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'gallery-expiring': define({
    schema: galleryExpiringData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => galleryExpiringSubject(data),
    text: (data, branding) =>
      [
        'Sua galeria vai sair do ar',
        '',
        ...greeting(data.recipientName),
        galleryExpiringSentence(data),
        '',
        `${data.hasDownloads ? 'Baixar as fotos' : 'Ver a galeria'}: ${data.galleryUrl}`,
        '',
        `Para mais tempo, fale com a ${branding.name}.`,
        'Este link é pessoal: não encaminhe.',
        '',
        branding.name,
      ].join('\n'),
  }),
} as const;
