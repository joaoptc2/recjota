import 'server-only';
import { z } from 'zod';
import { firstName } from '@/shared/rules/approvals';
import type { AgencyBranding } from '../branding';
import { define } from './define';

/**
 * O e-mail do código (ESPEC-FASES-2-4, A.5 e A.13; passo C2): um template só, `email-otp`, para
 * todas as áreas (aceite do orçamento, assinatura do contrato, assinatura pela agência; depois o PIN
 * por e-mail da galeria e a autorização de imagem). O código vai **só no corpo** — nunca no assunto,
 * que aparece na notificação do celular e na lista da caixa de entrada — e o job é sensível (sai do
 * Redis assim que termina, com sucesso ou falha). A chave do código nos dados é `otpCode`: o logger
 * redige `otp`, e `code` só com 32 caracteres ou mais (ESPEC Parte C, C-1).
 *
 * Os dados levam o ULID do documento (`subjectUlid`), que a exclusão LGPD acha na fila mesmo quando o
 * documento é de um contato (sem cliente, sem `clientUlid`).
 */

const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

export const emailOtpData = z.object({
  recipientName: z.string().nullable(),
  /** O código de 6 números (só no corpo do e-mail). */
  otpCode: z.string().regex(/^\d{6}$/),
  /** O que o código confirma, completando "Seu código para …": "aceitar o orçamento 2026/113". */
  action: z.string().trim().min(1).max(200),
  expiresInMinutes: z.number().int().positive(),
  /** ULID do documento (orçamento, contrato): marcador da limpeza da fila na exclusão LGPD. */
  subjectUlid: ulid.nullable(),
});

export type EmailOtpData = z.output<typeof emailOtpData>;

/** Assunto sem o código e sem o documento (aparece na notificação do celular). */
export function emailOtpSubject(branding: AgencyBranding): string {
  return `Seu código de confirmação — ${branding.name}`;
}

export function emailOtpSentences(data: EmailOtpData, branding: AgencyBranding) {
  const minutes = data.expiresInMinutes === 1 ? '1 minuto' : `${data.expiresInMinutes} minutos`;
  return {
    greeting: firstName(data.recipientName),
    lead: `Seu código para ${data.action} é:`,
    validity: `Ele vale por ${minutes} e só pode ser usado uma vez.`,
    warning: `Não compartilhe este código com ninguém: a ${branding.name} nunca pede o código por telefone ou WhatsApp.`,
    notYou:
      'Se você não pediu este código, ignore este e-mail: sem o código, nada é confirmado em seu nome.',
  };
}

export const otpTemplates = {
  'email-otp': define({
    schema: emailOtpData,
    sensitive: true,
    subject: (_data, branding) => emailOtpSubject(branding),
    text: (data, branding) => {
      const s = emailOtpSentences(data, branding);
      return [
        ...(s.greeting === null ? [] : [`Olá, ${s.greeting}.`, '']),
        s.lead,
        '',
        data.otpCode,
        '',
        s.validity,
        s.warning,
        '',
        s.notYou,
        '',
        branding.name,
      ].join('\n');
    },
  }),
};
