import 'server-only';
import { z } from 'zod';
import { formatDateTime } from '@/server/lib/dates';
import { firstName } from '@/shared/rules/approvals';
import { approvalRoleTemplates } from './approval-role-definitions';
import { commercialTemplates } from './commercial-definitions';
import { consentTemplates } from './consent-definitions';
import { contentPlanTemplates } from './content-plan-definitions';
import { contractTemplates } from './contract-definitions';
import { define } from './define';
import { financeChargeTemplates } from './finance-charge-definitions';
import { financeTemplates } from './finance-definitions';
import { financeRecurrenceTemplates } from './finance-recurrence-definitions';
import { galleryTemplates } from './gallery-definitions';
import { materialTemplates } from './material-definitions';
import { operationalTemplates } from './operational';
import { otpTemplates } from './otp-definitions';

export type { MailAttachmentRef, MailTemplateDefinition } from './define';

/**
 * Catálogo dos e-mails: nome do template → dados aceitos (zod), assunto e
 * versão em texto puro. Sem JSX aqui: `send.ts` valida os dados na hora de
 * enfileirar sem carregar o renderizador; o HTML é montado no worker
 * (`render.tsx`). Cada módulo acrescenta os seus templates.
 */

const httpUrl = z.url({ protocol: /^https?$/ });

export const passwordResetData = z.object({
  name: z.string().min(1),
  resetUrl: httpUrl,
  expiresInMinutes: z.number().int().positive(),
});

export const userInvitedData = z.object({
  acceptUrl: httpUrl,
  inviterName: z.string().nullable(),
  roleLabel: z.string().min(1),
  clientName: z.string().nullable(),
  /** Vencimento do convite (ISO 8601, UTC). */
  expiresAt: z.iso.datetime({ offset: true }),
  /** Fuso para mostrar o vencimento (do cliente do convite ou da agência). */
  timezone: z.string().min(1),
});

/**
 * "Aprovação pendente" (`PostAwaitingApproval`, APROVACAO-152 a APROVACAO-154).
 * O conteúdo é fixado no envio (o worker não relê o post: cliente arquivado
 * ou post excluído no meio não perdem o e-mail, APROVACAO-292/321); o link
 * com o token só existe aqui (job apagado do Redis ao terminar).
 */
export const approvalRequestedData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  postTypeLabel: z.string().min(1),
  /** Legenda até 180 caracteres, ou "Sem legenda.". */
  captionExcerpt: z.string(),
  scheduledAt: z.iso.datetime({ offset: true }).nullable(),
  dueAt: z.iso.datetime({ offset: true }).nullable(),
  /** Até quando o link vale de verdade (no Laravel o e-mail dizia o prazo, APROVACAO-196). */
  linkExpiresAt: z.iso.datetime({ offset: true }),
  timezone: z.string().min(1),
  approvalUrl: httpUrl,
});

/** "Faltam poucas horas" (`ApprovalDeadlineApproaching`, APROVACAO-156, APROVACAO-157). */
export const approvalDeadlineData = z.object({
  clientName: z.string().min(1),
  /** Legenda até 180 caracteres, ou o rótulo do tipo. */
  postLabel: z.string().min(1),
  dueAt: z.iso.datetime({ offset: true }),
  timezone: z.string().min(1),
  approvalUrl: httpUrl,
});

/** "{nome} {verbo} um post" (`ApprovalDecided`, APROVACAO-159, APROVACAO-160). */
export const approvalDecidedData = z.object({
  /** `decided_by_name` (`null` → "O cliente"). */
  deciderName: z.string().nullable(),
  verb: z.string().min(1),
  clientName: z.string().min(1),
  /** Legenda até 120 caracteres, ou o rótulo do tipo. */
  postLabel: z.string().min(1),
  postVersion: z.number().int().positive(),
  note: z.string().nullable(),
  postUrl: httpUrl,
  /** Revisão de vídeo (trilha V, V-D7): "3ª rodada; o combinado é 2.", só acima do limite. */
  roundNote: z.string().nullable().optional(),
});

/**
 * Convite da galeria (ESPEC-FASES-2-4, F.9: `gallery-invite`): o link pessoal da pessoa, com o
 * pacote, o preço da extra e o prazo. O PIN nunca vai aqui (vai em mensagem separada). O ULID da
 * galeria vai nos dados: é por ele que a exclusão LGPD acha o e-mail na fila.
 */
export const galleryInviteData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  galleryTitle: z.string().min(1),
  galleryUlid: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  mode: z.enum(['selection', 'delivery']),
  /** "Seu pacote inclui 25 fotos; cada extra custa R$ 40,00." (nulo sem pacote). */
  packageText: z.string().nullable(),
  dueAt: z.iso.datetime({ offset: true }).nullable(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  timezone: z.string().min(1),
  hasPin: z.boolean(),
  galleryUrl: httpUrl,
});

export function galleryInviteSubject(data: z.output<typeof galleryInviteData>): string {
  return data.mode === 'delivery'
    ? `Suas fotos estão liberadas para baixar — ${data.clientName}`
    : `Suas fotos estão prontas para escolher — ${data.clientName}`;
}

export function approvalDueText(data: { dueAt: string | null; timezone: string }): string | null {
  return data.dueAt === null ? null : formatDateTime(data.dueAt, data.timezone);
}

export function deciderLabel(data: { deciderName: string | null }): string {
  return data.deciderName ?? 'O cliente';
}

export function invitationExpiryText(data: z.output<typeof userInvitedData>): string {
  return formatDateTime(data.expiresAt, data.timezone);
}

/** "**Fulano** convidou você para entrar como **Gestor** no cliente **Acme**." (AUTH-197) */
export function invitationSentence(data: z.output<typeof userInvitedData>): string {
  const who = data.inviterName ? `${data.inviterName} convidou você` : 'Você foi convidado';
  const where = data.clientName ? ` no cliente ${data.clientName}` : '';
  return `${who} para entrar como ${data.roleLabel}${where}.`;
}

export const mailTemplates = {
  'password-reset': define({
    schema: passwordResetData,
    sensitive: true,
    subject: (_data, branding) => `Redefinição de senha — ${branding.name}`,
    text: (data, branding) =>
      [
        `Olá, ${data.name}.`,
        '',
        `Recebemos um pedido para redefinir a senha da sua conta no ${branding.name}.`,
        `Para criar uma nova senha, abra o link abaixo (vale por ${data.expiresInMinutes} minutos):`,
        data.resetUrl,
        '',
        'Se você não pediu a redefinição, ignore este e-mail: a sua senha continua a mesma.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'user-invited': define({
    schema: userInvitedData,
    sensitive: true,
    aboutClient: (data) => data.clientName !== null,
    subject: (_data, branding) => `Convite para o ${branding.name}`,
    text: (data, branding) =>
      [
        `Você foi convidado para o ${branding.name}`,
        '',
        invitationSentence(data),
        '',
        `Aceitar o convite: ${data.acceptUrl}`,
        '',
        `O link é pessoal e vale até ${invitationExpiryText(data)}.`,
        'Se você não esperava este convite, ignore este e-mail: nada acontece sem o aceite.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'approval-requested': define({
    schema: approvalRequestedData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => `Aprovação pendente — ${data.clientName}`,
    text: (data, branding) => {
      const greeting = firstName(data.recipientName);
      const due = approvalDueText(data);
      return [
        'Um post espera por você',
        '',
        ...(greeting === null ? [] : [`Olá, ${greeting}.`, '']),
        `A equipe preparou um conteúdo para ${data.clientName} e precisa do seu aval.`,
        '',
        data.postTypeLabel,
        data.captionExcerpt,
        ...(data.scheduledAt === null
          ? []
          : [`Previsto para ${formatDateTime(data.scheduledAt, data.timezone)}.`]),
        '',
        `Ver e aprovar: ${data.approvalUrl}`,
        '',
        'Não precisa de senha: o botão abre direto a tela de aprovação.',
        ...(due === null ? [] : [`Se puder responder até ${due}, mantemos o calendário no lugar.`]),
        'Se preferir ajustes, dá para pedir por essa mesma tela — a equipe recebe o seu recado com suas palavras.',
        '',
        'Obrigado,',
        branding.name,
        '',
        `Este link é pessoal e vale até ${formatDateTime(data.linkExpiresAt, data.timezone)}. Se o post mudar, ele deixa de valer e a equipe envia um novo.`,
      ].join('\n');
    },
  }),
  'approval-deadline': define({
    schema: approvalDeadlineData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => `Faltam poucas horas — ${data.clientName}`,
    text: (data, branding) =>
      [
        'Faltam poucas horas',
        '',
        `O prazo para decidir sobre este post de ${data.clientName} termina em ${formatDateTime(data.dueAt, data.timezone)}.`,
        '',
        data.postLabel,
        '',
        `Decidir agora: ${data.approvalUrl}`,
        '',
        'Um toque resolve. Se precisar de mais tempo, fale com a equipe da agência para reagendar.',
        '',
        branding.name,
      ].join('\n'),
  }),
  'approval-decided': define({
    schema: approvalDecidedData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => `${deciderLabel(data)} ${data.verb} um post — ${data.clientName}`,
    text: (data, branding) =>
      [
        `${deciderLabel(data)} ${data.verb} um post`,
        '',
        `Cliente: ${data.clientName}`,
        `Post: ${data.postLabel}`,
        `Versão decidida: ${data.postVersion}`,
        ...(data.roundNote == null ? [] : [`Rodadas: ${data.roundNote}`]),
        ...(data.note === null ? [] : ['', data.note]),
        '',
        `Abrir no painel: ${data.postUrl}`,
        '',
        branding.name,
      ].join('\n'),
  }),
  'gallery-invite': define({
    schema: galleryInviteData,
    sensitive: true,
    aboutClient: () => true,
    subject: (data) => galleryInviteSubject(data),
    text: (data, branding) => {
      const greeting = firstName(data.recipientName);
      return [
        data.mode === 'delivery' ? 'Suas fotos estão liberadas' : 'Suas fotos estão prontas',
        '',
        ...(greeting === null ? [] : [`Olá, ${greeting}.`, '']),
        data.mode === 'delivery'
          ? `As fotos de "${data.galleryTitle}" estão liberadas para baixar.`
          : `As fotos de "${data.galleryTitle}" estão prontas para você escolher. Você não precisa criar conta.`,
        ...(data.packageText === null ? [] : [data.packageText]),
        ...(data.dueAt === null
          ? []
          : [`Escolha até ${formatDateTime(data.dueAt, data.timezone)}.`]),
        '',
        `${data.mode === 'delivery' ? 'Ver e baixar as fotos' : 'Ver as fotos'}: ${data.galleryUrl}`,
        '',
        ...(data.hasPin
          ? ['A galeria pede um PIN de 6 números. Ele vai numa mensagem separada.']
          : []),
        ...(data.expiresAt === null
          ? []
          : [`A galeria fica disponível até ${formatDateTime(data.expiresAt, data.timezone)}.`]),
        'Este link é pessoal: não encaminhe. Qualquer dúvida, responda este e-mail.',
        '',
        branding.name,
      ].join('\n');
    },
  }),
  ...operationalTemplates,
  ...galleryTemplates,
  // Código por e-mail (ESPEC-FASES-2-4, A.5; passo C2)
  ...otpTemplates,
  // Orçamento (ESPEC-FASES-2-4, G.7; passos C5 e C6)
  ...commercialTemplates,
  // Financeiro (ESPEC-FASES-2-4, H.5; passo F4-3): troca da chave Pix e recibo
  ...financeTemplates,
  // Contrato (ESPEC-FASES-2-4, G.7; passos C7a e C7b)
  ...contractTemplates,
  // Financeiro (ESPEC-FASES-2-4, H.8; passo F4-5): aviso de reajuste e de fim do fee
  ...financeRecurrenceTemplates,
  // Cobrança (ESPEC-FASES-2-4, H.7 a H.9; passo F4-6): cobrança, lembrete e "Já paguei"
  ...financeChargeTemplates,
  // Fase 5 (ESPEC-FASE-5, trilha F0): grupos que cada trilha preenche no próprio arquivo, sem
  // editar este (pessoas da aprovação A1, autorizações de imagem C1, pedidos de material A2, pauta
  // A3). A galeria da Fase 5 (G2) acrescenta os seus em `gallery-definitions.ts`.
  ...approvalRoleTemplates,
  ...consentTemplates,
  ...materialTemplates,
  ...contentPlanTemplates,
} as const;

export type MailTemplateName = keyof typeof mailTemplates;
export type MailTemplateInput<N extends MailTemplateName> = z.input<
  (typeof mailTemplates)[N]['schema']
>;
export type MailTemplateData<N extends MailTemplateName> = z.output<
  (typeof mailTemplates)[N]['schema']
>;

export const MAIL_TEMPLATE_NAMES = Object.keys(mailTemplates) as MailTemplateName[];

export function isMailTemplateName(value: string): value is MailTemplateName {
  return Object.hasOwn(mailTemplates, value);
}
