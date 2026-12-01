import 'server-only';
import { z } from 'zod';
import { formatDateTime } from '@/server/lib/dates';
import type { AgencyBranding } from '../branding';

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

export interface MailTemplateDefinition<S extends z.ZodType> {
  schema: S;
  subject(data: z.output<S>, branding: AgencyBranding): string;
  text(data: z.output<S>, branding: AgencyBranding): string;
  /**
   * O conteúdo tem segredo (link com token)? O job é apagado do Redis assim
   * que termina, com sucesso ou falha (AUTH-024).
   */
  sensitive: boolean;
}

function define<S extends z.ZodType>(definition: MailTemplateDefinition<S>) {
  return definition;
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
