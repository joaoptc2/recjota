import 'server-only';
import { z } from 'zod';
import { formatDateTime } from '@/server/lib/dates';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import { firstName } from '@/shared/rules/approvals';
import type { AgencyBranding } from '../branding';
import { type QuoteMailContent, quoteMailText } from './commercial-definitions';
import { define, type MailAttachmentRef } from './define';

/**
 * E-mails do contrato (ESPEC-FASES-2-4, G.7 e A.13; passos C7a e C7b). Todo contrato é de um
 * cliente: todos declaram `aboutClient` (o marcador `clientUlid` vai fora dos dados) e levam o ULID
 * do contrato nos dados (`contractUlid`), que a exclusão LGPD também acha na fila. Os que levam o
 * link com o token (`contract-signature-request`, `contract-signature-reminder`) são sensíveis: o
 * job sai do Redis ao terminar. Nenhum leva o código por e-mail (esse é o `email-otp`), o CPF ou o
 * e-mail completo de outra pessoa. O `contract-signed` vai com o PDF final anexo, o SHA-256 dele e
 * o endereço da verificação pública no corpo.
 *
 * Mesmo conteúdo no texto e no HTML (`contractMailContent`), no formato dos e-mails do orçamento.
 */

const httpUrl = z.url({ protocol: /^https?$/ });
const isoDate = z.iso.datetime({ offset: true });
const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

const base = {
  clientName: z.string().min(1),
  contractUlid: ulid,
  /** "2026/045". */
  number: z.string().min(1),
};

export const contractSignatureRequestData = z.object({
  ...base,
  recipientName: z.string().nullable(),
  title: z.string().min(1),
  /** "Rafael J., Sócio-administrador" (quem assinou pela RecJota). */
  agencySignerLabel: z.string().min(1),
  deadlineAt: isoDate,
  /** O link pessoal com o token (`/contrato/<token>`). */
  contractUrl: httpUrl,
});

export const contractAgencyTurnData = z.object({
  ...base,
  recipientName: z.string().nullable(),
  contractUrl: httpUrl,
});

export const contractSignerDeclinedData = z.object({
  ...base,
  signerName: z.string().min(1),
  reason: z.string().nullable(),
  contractUrl: httpUrl,
});

export const contractSignedData = z.object({
  ...base,
  recipientName: z.string().nullable(),
  version: z.number().int().min(1),
  completedAt: isoDate,
  finalPdfSha256: sha256,
  /** "XXXX-XXXX-XXXX-XXXX". */
  verificationCode: z.string().min(16),
  verifyUrl: httpUrl,
  attachment: z.object({ storagePath: z.string().min(1), filename: z.string().min(1) }).nullable(),
});

export const contractVoidedData = z.object({
  ...base,
  recipientName: z.string().nullable(),
  kind: z.enum(['canceled', 'corrected']),
  reason: z.string().nullable(),
});

export type ContractMailName =
  | 'contract-signature-request'
  | 'contract-signature-reminder'
  | 'contract-agency-turn'
  | 'contract-signer-declined'
  | 'contract-signed'
  | 'contract-voided';

/** O conteúdo de cada e-mail do contrato (texto e HTML usam o mesmo). */
export function contractMailContent(
  name: ContractMailName,
  data: unknown,
  branding: AgencyBranding,
): QuoteMailContent {
  switch (name) {
    case 'contract-signature-request':
    case 'contract-signature-reminder': {
      const d = contractSignatureRequestData.parse(data);
      const reminder = name === 'contract-signature-reminder';
      return {
        subject: reminder
          ? `Lembrete: contrato ${d.number} aguarda sua assinatura — ${branding.name}`
          : `Contrato ${d.number} para assinar — ${branding.name}`,
        preview: `${d.title} · assine até ${formatDateTime(d.deadlineAt, AGENCY_TIMEZONE)}`,
        heading: reminder
          ? `O contrato ${d.number} ainda espera a sua assinatura`
          : `Contrato ${d.number} pronto para você assinar`,
        greeting: firstName(d.recipientName),
        paragraphs: [
          `O contrato ${d.number} (${d.title}) já foi assinado pela ${branding.name} (${d.agencySignerLabel}) e agora espera a sua assinatura.`,
          `Você pode ler, baixar o PDF e assinar pelo celular, sem criar conta, até ${formatDateTime(d.deadlineAt, AGENCY_TIMEZONE)} (horário de Recife). Para assinar, enviamos um código de confirmação para este e-mail.`,
          reminder ? 'O link do e-mail anterior deixou de valer: use o deste e-mail.' : '',
        ].filter((paragraph) => paragraph !== ''),
        quote: null,
        button: { href: d.contractUrl, label: 'Ler e assinar o contrato' },
        notes: [
          'O link é pessoal. Se você não esperava este e-mail, ignore: nada acontece sem a sua confirmação.',
        ],
      };
    }
    case 'contract-agency-turn': {
      const d = contractAgencyTurnData.parse(data);
      return {
        subject: `Falta a sua assinatura no contrato ${d.number} (${d.clientName})`,
        preview: 'O contratante só recebe o link depois da sua assinatura',
        heading: `Falta a sua assinatura no contrato ${d.number}`,
        greeting: firstName(d.recipientName),
        paragraphs: [
          `O contrato ${d.number} de ${d.clientName} foi enviado para assinatura e você é quem assina pela ${branding.name}.`,
          'Abra o contrato e toque em "Assinar pela RecJota": enviamos um código para o seu e-mail. Depois da sua assinatura, o link vai sozinho para o contratante.',
        ],
        quote: null,
        button: { href: d.contractUrl, label: 'Abrir o contrato' },
        notes: [],
      };
    }
    case 'contract-signer-declined': {
      const d = contractSignerDeclinedData.parse(data);
      return {
        subject: `${d.signerName} não vai assinar o contrato ${d.number} — ${d.clientName}`,
        preview: 'O signatário recusou a assinatura',
        heading: `${d.signerName} não vai assinar o contrato ${d.number}`,
        greeting: null,
        paragraphs: [
          `${d.signerName} respondeu pelo link que não vai assinar o contrato ${d.number} de ${d.clientName}.`,
          'Converse com o cliente e, se for o caso, corrija o contrato (as assinaturas recomeçam) ou cancele.',
        ],
        quote: d.reason,
        button: { href: d.contractUrl, label: 'Abrir o contrato' },
        notes: [],
      };
    }
    case 'contract-signed': {
      const d = contractSignedData.parse(data);
      return {
        subject: `Contrato ${d.number} assinado por todos — ${branding.name}`,
        preview: `Assinado em ${formatDateTime(d.completedAt, AGENCY_TIMEZONE)}`,
        heading: `Contrato ${d.number} assinado por todos`,
        greeting: firstName(d.recipientName),
        paragraphs: [
          `O contrato ${d.number}, versão ${d.version}, foi assinado por todos em ${formatDateTime(d.completedAt, AGENCY_TIMEZONE)} (horário de Recife).`,
          d.attachment === null
            ? 'O PDF final, com a página de evidências, fica disponível no link do contrato.'
            : 'O PDF final, com a página de evidências da assinatura eletrônica, vai anexo a este e-mail.',
          `SHA-256 do PDF assinado: ${d.finalPdfSha256}`,
          `Para conferir se um arquivo é este contrato, use o código ${d.verificationCode} em ${d.verifyUrl}`,
        ],
        quote: null,
        button: null,
        notes: ['Guarde este e-mail: ele registra a conclusão e o código do documento assinado.'],
      };
    }
    case 'contract-voided': {
      const d = contractVoidedData.parse(data);
      const corrected = d.kind === 'corrected';
      return {
        subject: corrected
          ? `Contrato ${d.number} corrigido — assine a versão nova`
          : `Contrato ${d.number} cancelado — ${branding.name}`,
        preview: corrected ? 'As assinaturas recomeçam' : 'O link de assinatura foi desativado',
        heading: corrected
          ? `O contrato ${d.number} foi corrigido`
          : `Contrato ${d.number} cancelado`,
        greeting: firstName(d.recipientName),
        paragraphs: corrected
          ? [
              `A ${branding.name} corrigiu o contrato ${d.number}. As assinaturas da versão anterior foram anuladas e todos assinam de novo.`,
              'Você recebe o link da versão nova quando for a sua vez. O link anterior deixou de valer.',
            ]
          : [
              `A ${branding.name} cancelou o contrato ${d.number}. O link de assinatura deixou de valer.`,
              `Se tiver dúvidas, fale com a ${branding.name}.`,
            ],
        quote: d.reason,
        button: null,
        notes: [],
      };
    }
  }
}

function contractTemplate<S extends z.ZodType>(
  name: ContractMailName,
  schema: S,
  options: { sensitive: boolean; attachments?: (data: z.output<S>) => MailAttachmentRef[] },
) {
  return define({
    schema,
    sensitive: options.sensitive,
    aboutClient: () => true,
    subject: (data, branding) => contractMailContent(name, data, branding).subject,
    text: (data, branding) => quoteMailText(contractMailContent(name, data, branding), branding),
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
  });
}

export const contractTemplates = {
  'contract-signature-request': contractTemplate(
    'contract-signature-request',
    contractSignatureRequestData,
    { sensitive: true },
  ),
  'contract-signature-reminder': contractTemplate(
    'contract-signature-reminder',
    contractSignatureRequestData,
    { sensitive: true },
  ),
  'contract-agency-turn': contractTemplate('contract-agency-turn', contractAgencyTurnData, {
    sensitive: false,
  }),
  'contract-signer-declined': contractTemplate(
    'contract-signer-declined',
    contractSignerDeclinedData,
    { sensitive: false },
  ),
  'contract-signed': contractTemplate('contract-signed', contractSignedData, {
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
  'contract-voided': contractTemplate('contract-voided', contractVoidedData, { sensitive: false }),
};
