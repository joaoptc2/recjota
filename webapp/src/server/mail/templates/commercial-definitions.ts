import 'server-only';
import { z } from 'zod';
import { formatDateTime } from '@/server/lib/dates';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import { firstName } from '@/shared/rules/approvals';
import { formatBrl } from '@/shared/rules/money';
import type { AgencyBranding } from '../branding';
import { define, type MailAttachmentRef } from './define';

/**
 * E-mails do orçamento (ESPEC-FASES-2-4, G.7 e A.13; passos C5 e C6). Todos levam o ULID do
 * orçamento nos dados (`quoteUlid`): é por ele que a exclusão LGPD (do cliente, ou do contato pelo
 * `eraseLead`) acha o job na fila mesmo antes da conversão, quando ainda não há `clientUlid`. Os que
 * falam de um cliente declaram `aboutClient` (o marcador `clientUlid` vai fora dos dados). O que
 * leva o link com o token (`quote-sent`) é sensível: o job sai do Redis ao terminar. Nenhum leva o
 * código por e-mail (esse é o `email-otp`) nem o e-mail completo de quem aceitou.
 *
 * O texto e o HTML usam o mesmo conteúdo (`quoteMailContent`): título, parágrafos, botão e notas.
 */

const httpUrl = z.url({ protocol: /^https?$/ });
const isoDate = z.iso.datetime({ offset: true });
const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cents = z.number().int().min(0);

const base = {
  /** Cliente de que o e-mail fala (nulo: orçamento de contato, ainda sem cliente). */
  clientName: z.string().nullable(),
  quoteUlid: ulid,
  /** "2026/113". */
  number: z.string().min(1),
};

export const quoteSentData = z.object({
  ...base,
  recipientName: z.string().nullable(),
  title: z.string().min(1),
  version: z.number().int().min(1),
  totalOnceCents: cents,
  totalMonthlyCents: cents,
  validUntil: day,
  /** O link pessoal com o token (`/orcamento/<token>`). */
  quoteUrl: httpUrl,
});

/** Lembrete da rotina `lembrar-comercial` (passo C8): leva o link novo, reemitido. */
export const quoteExpiringData = z.object({
  ...base,
  recipientName: z.string().nullable(),
  title: z.string().min(1),
  version: z.number().int().min(1),
  validUntil: day,
  /** `three_days` (faltam 3 dias) ou `last_day` (hoje é o último dia). */
  stage: z.enum(['three_days', 'last_day']),
  /** O link pessoal novo (`/orcamento/<token>`); o anterior do mesmo e-mail foi revogado. */
  quoteUrl: httpUrl,
});

export const quoteAcceptedReceiptData = z.object({
  ...base,
  recipientName: z.string().nullable(),
  version: z.number().int().min(1),
  acceptedAt: isoDate,
  signerName: z.string().min(1),
  /** "a•••@clinica.com.br" (nunca o e-mail inteiro). */
  maskedEmail: z.string().nullable(),
  contentSha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** O PDF da versão aceita, se já estava pronto no aceite. */
  attachment: z.object({ storagePath: z.string().min(1), filename: z.string().min(1) }).nullable(),
});

export const quoteAcceptedAgencyData = z.object({
  ...base,
  partyName: z.string().min(1),
  signerName: z.string().min(1),
  channel: z.enum(['link', 'portal', 'agency_reported']),
  totalOnceCents: cents,
  totalMonthlyCents: cents,
  acceptedAt: isoDate,
  /** Orçamento de contato: o próximo passo é cadastrar o cliente. */
  needsClient: z.boolean(),
  quoteUrl: httpUrl,
});

export const quoteDeclinedAgencyData = z.object({
  ...base,
  partyName: z.string().min(1),
  reasonLabel: z.string().min(1),
  note: z.string().nullable(),
  quoteUrl: httpUrl,
});

export const quoteChangeRequestedData = z.object({
  ...base,
  partyName: z.string().min(1),
  message: z.string().min(1),
  quoteUrl: httpUrl,
});

export const quoteRenewalRequestedData = z.object({
  ...base,
  partyName: z.string().min(1),
  message: z.string().nullable(),
  quoteUrl: httpUrl,
});

export const quoteCanceledData = z.object({
  ...base,
  recipientName: z.string().nullable(),
  title: z.string().min(1),
  reason: z.string().nullable(),
});

export type QuoteMailName =
  | 'quote-sent'
  | 'quote-expiring'
  | 'quote-accepted-receipt'
  | 'quote-accepted-agency'
  | 'quote-declined-agency'
  | 'quote-change-requested'
  | 'quote-renewal-requested'
  | 'quote-canceled';

export interface QuoteMailContent {
  subject: string;
  preview: string;
  heading: string;
  greeting: string | null;
  paragraphs: string[];
  /** Texto do cliente, mostrado literal (sem HTML nem Markdown interpretados). */
  quote: string | null;
  button: { href: string; label: string } | null;
  notes: string[];
}

function totals(once: number, monthly: number): string {
  const parts: string[] = [];
  if (once > 0 || monthly === 0) {
    parts.push(formatBrl(once));
  }
  if (monthly > 0) {
    parts.push(`${formatBrl(monthly)}/mês`);
  }
  return parts.join(' + ');
}

function dateBr(date: string): string {
  const [year, month, dayOfMonth] = date.split('-');
  return `${dayOfMonth}/${month}/${year}`;
}

function recife(iso: string): string {
  return `${formatDateTime(iso, AGENCY_TIMEZONE)} (horário de Recife)`;
}

function about(data: { clientName: string | null }, partyName?: string): string {
  return data.clientName ?? partyName ?? 'contato';
}

const CHANNEL_LABELS = Object.freeze({
  link: 'pelo link',
  portal: 'pelo portal',
  agency_reported: 'informado pela agência',
});

/** O conteúdo de cada e-mail do orçamento (texto e HTML usam o mesmo). */
export function quoteMailContent(
  name: QuoteMailName,
  data: unknown,
  branding: AgencyBranding,
): QuoteMailContent {
  switch (name) {
    case 'quote-sent': {
      const d = quoteSentData.parse(data);
      return {
        subject: `Orçamento ${d.number} — ${branding.name}`,
        preview: `${d.title} · válido até ${dateBr(d.validUntil)}`,
        heading: `Orçamento ${d.number}${d.version > 1 ? ` · versão ${d.version}` : ''}`,
        greeting: firstName(d.recipientName),
        paragraphs: [
          `Segue o orçamento da ${branding.name}: ${d.title}.`,
          `Total ${totals(d.totalOnceCents, d.totalMonthlyCents)}, válido até ${dateBr(d.validUntil)}.`,
          'Você pode ler, baixar o PDF e aceitar pelo celular, sem criar conta. Para aceitar, enviamos um código de confirmação para o seu e-mail.',
        ],
        quote: null,
        button: { href: d.quoteUrl, label: 'Ver e aceitar o orçamento' },
        notes: [
          'O link é pessoal. Se você não esperava este e-mail, ignore: nada acontece sem a sua confirmação.',
        ],
      };
    }
    case 'quote-expiring': {
      const d = quoteExpiringData.parse(data);
      const lastDay = d.stage === 'last_day';
      return {
        subject: lastDay
          ? `Hoje é o último dia do orçamento ${d.number} — ${branding.name}`
          : `Faltam 3 dias para o orçamento ${d.number} vencer — ${branding.name}`,
        preview: `${d.title} · válido até ${dateBr(d.validUntil)}`,
        heading: lastDay
          ? `Hoje é o último dia do orçamento ${d.number}`
          : `Faltam 3 dias para o orçamento ${d.number} vencer`,
        greeting: firstName(d.recipientName),
        paragraphs: [
          `O orçamento da ${branding.name} (${d.title}) vale até ${dateBr(d.validUntil)}.`,
          lastDay
            ? 'Se quiser seguir, aceite hoje pelo link abaixo. Depois disso, preços e prazos podem mudar.'
            : 'Se quiser seguir, aceite pelo link abaixo antes do vencimento. Se tiver alguma dúvida, responda a este e-mail.',
        ],
        quote: null,
        button: { href: d.quoteUrl, label: 'Ver e aceitar o orçamento' },
        notes: [
          'Este link é novo e pessoal; o link do e-mail anterior não abre mais. Se você não esperava este e-mail, ignore: nada acontece sem a sua confirmação.',
        ],
      };
    }
    case 'quote-accepted-receipt': {
      const d = quoteAcceptedReceiptData.parse(data);
      return {
        subject: `Orçamento ${d.number} aceito — comprovante`,
        preview: `Aceito em ${formatDateTime(d.acceptedAt, AGENCY_TIMEZONE)}`,
        heading: `Orçamento ${d.number} aceito`,
        greeting: firstName(d.recipientName),
        paragraphs: [
          `O orçamento ${d.number}, versão ${d.version}, foi aceito por ${d.signerName} em ${recife(d.acceptedAt)}.`,
          ...(d.maskedEmail === null ? [] : [`E-mail confirmado por código: ${d.maskedEmail}.`]),
          `Código do conteúdo aceito (SHA-256): ${d.contentSha256}`,
          'Próximo passo: a RecJota envia o contrato para você assinar.',
        ],
        quote: null,
        button: null,
        notes: [
          d.attachment === null
            ? 'O PDF do orçamento fica disponível no mesmo link que você recebeu.'
            : 'O PDF do orçamento aceito vai anexo a este e-mail.',
        ],
      };
    }
    case 'quote-accepted-agency': {
      const d = quoteAcceptedAgencyData.parse(data);
      return {
        subject: `Orçamento ${d.number} aceito — ${about(d, d.partyName)}`,
        preview: `${d.signerName} aceitou ${CHANNEL_LABELS[d.channel]}`,
        heading: `${d.signerName} aceitou o orçamento ${d.number}`,
        greeting: null,
        paragraphs: [
          `${d.signerName} aceitou o orçamento ${d.number} (${totals(d.totalOnceCents, d.totalMonthlyCents)}) ${CHANNEL_LABELS[d.channel]} em ${recife(d.acceptedAt)}.`,
          d.needsClient
            ? 'O orçamento é de um contato: cadastre o cliente com os dados do aceite para gerar o contrato.'
            : 'Gere o contrato para mandar para assinatura.',
        ],
        quote: null,
        button: { href: d.quoteUrl, label: 'Abrir o orçamento' },
        notes: [],
      };
    }
    case 'quote-declined-agency': {
      const d = quoteDeclinedAgencyData.parse(data);
      return {
        subject: `Orçamento ${d.number} recusado — ${about(d, d.partyName)}`,
        preview: `Motivo: ${d.reasonLabel}`,
        heading: `O orçamento ${d.number} foi recusado`,
        greeting: null,
        paragraphs: [
          `${about(d, d.partyName)} respondeu que não vai seguir com o orçamento ${d.number}. Motivo: ${d.reasonLabel}.`,
          'Se fizer sentido, crie uma versão nova e envie de novo.',
        ],
        quote: d.note,
        button: { href: d.quoteUrl, label: 'Abrir o orçamento' },
        notes: [],
      };
    }
    case 'quote-change-requested': {
      const d = quoteChangeRequestedData.parse(data);
      return {
        subject: `Pedido de ajuste no orçamento ${d.number} — ${about(d, d.partyName)}`,
        preview: 'O cliente pediu uma mudança',
        heading: `Pedido de ajuste no orçamento ${d.number}`,
        greeting: null,
        paragraphs: [
          `${about(d, d.partyName)} pediu um ajuste no orçamento ${d.number}. O orçamento continua enviado; para mudar, crie uma versão nova.`,
        ],
        quote: d.message,
        button: { href: d.quoteUrl, label: 'Abrir o orçamento' },
        notes: [],
      };
    }
    case 'quote-renewal-requested': {
      const d = quoteRenewalRequestedData.parse(data);
      return {
        subject: `Pedido de versão atualizada do orçamento ${d.number} — ${about(d, d.partyName)}`,
        preview: 'O cliente quer uma versão nova',
        heading: `Pedido de versão atualizada do orçamento ${d.number}`,
        greeting: null,
        paragraphs: [
          `${about(d, d.partyName)} abriu um link que não vale mais (vencido ou substituído) e pediu uma versão atualizada do orçamento ${d.number}.`,
          'Crie uma versão nova e envie de novo, ou responda pelo WhatsApp.',
        ],
        quote: d.message,
        button: { href: d.quoteUrl, label: 'Abrir o orçamento' },
        notes: [],
      };
    }
    case 'quote-canceled': {
      const d = quoteCanceledData.parse(data);
      return {
        subject: `Orçamento ${d.number} cancelado — ${branding.name}`,
        preview: d.title,
        heading: `Orçamento ${d.number} cancelado`,
        greeting: firstName(d.recipientName),
        paragraphs: [
          `A ${branding.name} cancelou o orçamento ${d.number} (${d.title}). O link que você recebeu não aceita mais aceite.`,
          `Se ainda tiver interesse, fale com a ${branding.name} para receber um orçamento novo.`,
        ],
        quote: d.reason,
        button: null,
        notes: [],
      };
    }
  }
}

/** A versão em texto puro do conteúdo. */
export function quoteMailText(content: QuoteMailContent, branding: AgencyBranding): string {
  return [
    content.heading,
    '',
    ...(content.greeting === null ? [] : [`Olá, ${content.greeting}.`, '']),
    ...content.paragraphs.flatMap((paragraph) => [paragraph, '']),
    ...(content.quote === null ? [] : [content.quote, '']),
    ...(content.button === null ? [] : [`${content.button.label}: ${content.button.href}`, '']),
    ...content.notes.flatMap((note) => [note, '']),
    branding.name,
  ].join('\n');
}

function quoteTemplate<S extends z.ZodType>(
  name: QuoteMailName,
  schema: S,
  options: { sensitive: boolean; attachments?: (data: z.output<S>) => MailAttachmentRef[] },
) {
  return define({
    schema,
    sensitive: options.sensitive,
    aboutClient: (data) => (data as { clientName: string | null }).clientName !== null,
    subject: (data, branding) => quoteMailContent(name, data, branding).subject,
    text: (data, branding) => quoteMailText(quoteMailContent(name, data, branding), branding),
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
  });
}

export const commercialTemplates = {
  'quote-sent': quoteTemplate('quote-sent', quoteSentData, { sensitive: true }),
  // Lembrete do orçamento (passo C8): leva o link novo, então é sensível como o `quote-sent`.
  'quote-expiring': quoteTemplate('quote-expiring', quoteExpiringData, { sensitive: true }),
  'quote-accepted-receipt': quoteTemplate('quote-accepted-receipt', quoteAcceptedReceiptData, {
    sensitive: false,
    attachments: (data) =>
      data.attachment === null
        ? []
        : [
            {
              storagePath: data.attachment.storagePath,
              filename: data.attachment.filename,
              contentType: 'application/pdf',
            },
          ],
  }),
  'quote-accepted-agency': quoteTemplate('quote-accepted-agency', quoteAcceptedAgencyData, {
    sensitive: false,
  }),
  'quote-declined-agency': quoteTemplate('quote-declined-agency', quoteDeclinedAgencyData, {
    sensitive: false,
  }),
  'quote-change-requested': quoteTemplate('quote-change-requested', quoteChangeRequestedData, {
    sensitive: false,
  }),
  'quote-renewal-requested': quoteTemplate('quote-renewal-requested', quoteRenewalRequestedData, {
    sensitive: false,
  }),
  'quote-canceled': quoteTemplate('quote-canceled', quoteCanceledData, { sensitive: false }),
};
