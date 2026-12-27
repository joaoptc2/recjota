import 'server-only';
import { z } from 'zod';
import { formatDateTime } from '@/server/lib/dates';
import { firstName } from '@/shared/rules/approvals';
import { define } from './define';

/**
 * Pessoas da aprovação (ESPEC-FASE-5, frente A, A-D1 a A-D12): os e-mails "revise" e "acompanhe" por papel.
 * Grupo criado vazio pela trilha F0 e preenchido pela trilha A1: `definitions.ts` já junta
 * `...approvalRoleTemplates` (e `render.tsx`, `...approvalRoleMailComponents`), então a trilha só edita este
 * arquivo e `approval-role-mails.tsx`.
 *
 * - `approval-review-requested`: quem **revisa** recebe o link "comentar" (decidir é de quem
 *   aprova pela clínica).
 * - `approval-follow-up`: quem **acompanha** recebe o link "só ver", a cada envio.
 *
 * Os dois levam o link com o token (`sensitive`: o job sai do Redis ao terminar) e falam de um
 * cliente (`aboutClient`: o ULID do cliente é o marcador da exclusão LGPD). A legenda sai literal.
 */

const httpUrl = z.url({ protocol: /^https?$/ });

const postFields = {
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  postTypeLabel: z.string().min(1),
  /** Legenda até 180 caracteres, ou "Sem legenda.". */
  captionExcerpt: z.string(),
  scheduledAt: z.iso.datetime({ offset: true }).nullable(),
  /** Até quando o link vale de verdade. */
  linkExpiresAt: z.iso.datetime({ offset: true }),
  timezone: z.string().min(1),
  linkUrl: httpUrl,
};

export const approvalReviewRequestedData = z.object({
  ...postFields,
  /** Prazo do pedido (quem decide responde até aqui): o revisor comenta antes. */
  dueAt: z.iso.datetime({ offset: true }).nullable(),
});
export type ApprovalReviewRequestedData = z.output<typeof approvalReviewRequestedData>;

export const approvalFollowUpData = z.object(postFields);
export type ApprovalFollowUpData = z.output<typeof approvalFollowUpData>;

export function approvalReviewSentences(data: ApprovalReviewRequestedData) {
  return {
    subject: `Revise um post — ${data.clientName}`,
    heading: 'Um post para você revisar',
    greeting: firstName(data.recipientName),
    lead: `A equipe preparou um conteúdo para ${data.clientName} e quer a sua opinião. Comente o que achar; quem decide é a clínica.`,
    scheduled:
      data.scheduledAt === null
        ? null
        : `Previsto para ${formatDateTime(data.scheduledAt, data.timezone)}.`,
    due:
      data.dueAt === null
        ? null
        : `Se puder comentar até ${formatDateTime(data.dueAt, data.timezone)}, a sua opinião chega antes da decisão.`,
    button: 'Ver e comentar',
    noPassword: 'Não precisa de senha: o botão abre direto o post.',
    footer: `Este link é pessoal, serve para comentar (não para aprovar) e vale até ${formatDateTime(data.linkExpiresAt, data.timezone)}. Se o post mudar, ele deixa de valer e a equipe envia um novo.`,
  };
}

export function approvalFollowUpSentences(data: ApprovalFollowUpData) {
  return {
    subject: `Para acompanhar: um post de ${data.clientName}`,
    heading: 'Um post para você acompanhar',
    greeting: firstName(data.recipientName),
    lead: `A equipe enviou um conteúdo de ${data.clientName} para aprovação. Você acompanha e não precisa fazer nada.`,
    scheduled:
      data.scheduledAt === null
        ? null
        : `Previsto para ${formatDateTime(data.scheduledAt, data.timezone)}.`,
    button: 'Ver o post',
    noPassword: 'Não precisa de senha: o botão abre direto o post.',
    footer: `Este link é pessoal, só para ver, e vale até ${formatDateTime(data.linkExpiresAt, data.timezone)}. Se precisa opinar, peça à agência para mudar o seu papel para Revisa.`,
  };
}

function lines(...parts: Array<string | null>): string {
  return parts.filter((part): part is string => part !== null).join('\n');
}

export const approvalRoleTemplates = {
  'approval-review-requested': define({
    schema: approvalReviewRequestedData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => approvalReviewSentences(data).subject,
    text: (data, branding) => {
      const s = approvalReviewSentences(data);
      return lines(
        s.heading,
        '',
        s.greeting === null ? null : `Olá, ${s.greeting}.`,
        s.greeting === null ? null : '',
        s.lead,
        '',
        data.postTypeLabel,
        data.captionExcerpt,
        s.scheduled,
        '',
        `${s.button}: ${data.linkUrl}`,
        '',
        s.noPassword,
        s.due,
        '',
        'Obrigado,',
        branding.name,
        '',
        s.footer,
      );
    },
  }),
  'approval-follow-up': define({
    schema: approvalFollowUpData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => approvalFollowUpSentences(data).subject,
    text: (data, branding) => {
      const s = approvalFollowUpSentences(data);
      return lines(
        s.heading,
        '',
        s.greeting === null ? null : `Olá, ${s.greeting}.`,
        s.greeting === null ? null : '',
        s.lead,
        '',
        data.postTypeLabel,
        data.captionExcerpt,
        s.scheduled,
        '',
        `${s.button}: ${data.linkUrl}`,
        '',
        s.noPassword,
        '',
        branding.name,
        '',
        s.footer,
      );
    },
  }),
};
