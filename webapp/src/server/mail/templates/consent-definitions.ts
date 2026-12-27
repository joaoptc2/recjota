import 'server-only';
import { z } from 'zod';
import { firstName } from '@/shared/rules/approvals';
import { consentDateLabel } from '@/shared/rules/consents';
import { define } from './define';

/**
 * Autorizações de imagem (ESPEC-FASE-5, frente C, C.6): revogação, vencimento próximo e vencido,
 * **sempre sem nome de pessoa** (CFM-D11): o e-mail fala do cliente, do termo (pelo link) e de
 * contagens. Grupo criado vazio pela trilha F0 e preenchido pela trilha C1: `definitions.ts` já
 * junta `...consentTemplates` (e `render.tsx`, `...consentMailComponents`).
 *
 * Todos falam de um cliente (`aboutClient`, com o `clientUlid` como marcador da exclusão LGPD). O
 * link é do painel, sem token (quem abre entra com a própria conta): nenhum é sensível.
 */

const httpUrl = z.url({ protocol: /^https?$/ });
const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.number().int().min(0);

const consentFields = {
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  consentUlid: ulid,
  /** Página do termo no painel. */
  consentUrl: httpUrl,
};

export const consentRevokedData = z.object({
  ...consentFields,
  /** Posts que saíram do fluxo (voltaram a rascunho). */
  draftedCount: count,
  /** Publicados que precisam ser retirados à mão. */
  takedownCount: count,
});
export type ConsentRevokedData = z.output<typeof consentRevokedData>;

export const consentExpiringData = z.object({
  ...consentFields,
  validUntil: calendarDate,
  /** Posts aguardando, aprovados ou agendados que dependem do termo. */
  postCount: count,
});
export type ConsentExpiringData = z.output<typeof consentExpiringData>;

export const consentExpiredData = z.object({
  ...consentFields,
  validUntil: calendarDate,
  draftedCount: count,
  takedownCount: count,
});
export type ConsentExpiredData = z.output<typeof consentExpiredData>;

function posts(n: number): string {
  return n === 1 ? '1 post' : `${n} posts`;
}

function takedownSentence(n: number): string | null {
  if (n === 0) {
    return null;
  }
  return n === 1
    ? '1 post já publicado usa estas mídias: tire-o do Instagram à mão e marque "Já retirei do ar" na página da autorização.'
    : `${n} posts já publicados usam estas mídias: tire-os do Instagram à mão e marque "Já retirei do ar" na página da autorização.`;
}

export function consentRevokedSentences(data: ConsentRevokedData) {
  return {
    subject: `Autorização de imagem revogada — ${data.clientName}`,
    greeting: firstName(data.recipientName),
    lead:
      data.draftedCount > 0
        ? `Uma autorização de imagem de ${data.clientName} foi revogada. ${posts(data.draftedCount)} que usava${data.draftedCount === 1 ? '' : 'm'} as mídias dela voltou${data.draftedCount === 1 ? '' : 'aram'} para rascunho.`
        : `Uma autorização de imagem de ${data.clientName} foi revogada. Nenhum post em andamento usava as mídias dela.`,
    takedown: takedownSentence(data.takedownCount),
    button: 'Abrir a autorização',
  };
}

export function consentExpiringSentences(data: ConsentExpiringData) {
  const date = consentDateLabel(data.validUntil);
  return {
    subject: `Autorização de imagem vence em breve — ${data.clientName}`,
    greeting: firstName(data.recipientName),
    lead: `Uma autorização de imagem de ${data.clientName} vence em ${date}, e ${posts(data.postCount)} depende${data.postCount === 1 ? '' : 'm'} dela.`,
    next: 'Peça a renovação do termo e cadastre a autorização nova, ou troque as mídias desses posts antes do vencimento.',
    button: 'Abrir a autorização',
  };
}

export function consentExpiredSentences(data: ConsentExpiredData) {
  const date = consentDateLabel(data.validUntil);
  return {
    subject: `Autorização de imagem vencida — ${data.clientName}`,
    greeting: firstName(data.recipientName),
    lead:
      data.draftedCount > 0
        ? `Uma autorização de imagem de ${data.clientName} venceu em ${date}. ${posts(data.draftedCount)} que dependia${data.draftedCount === 1 ? '' : 'm'} dela voltou${data.draftedCount === 1 ? '' : 'aram'} para rascunho.`
        : `Uma autorização de imagem de ${data.clientName} venceu em ${date}. Nenhum post em andamento dependia dela.`,
    takedown: takedownSentence(data.takedownCount),
    next: 'Para usar as mídias de novo, cadastre a autorização renovada e ligue as mídias a ela.',
    button: 'Abrir a autorização',
  };
}

function lines(...parts: Array<string | null>): string {
  return parts.filter((part): part is string => part !== null).join('\n');
}

export const consentTemplates = {
  'consent-revoked': define({
    schema: consentRevokedData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => consentRevokedSentences(data).subject,
    text: (data, branding) => {
      const s = consentRevokedSentences(data);
      return lines(
        s.greeting === null ? null : `Olá, ${s.greeting}.`,
        '',
        s.lead,
        s.takedown,
        '',
        `${s.button}: ${data.consentUrl}`,
        '',
        branding.name,
      );
    },
  }),
  'consent-expiring': define({
    schema: consentExpiringData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => consentExpiringSentences(data).subject,
    text: (data, branding) => {
      const s = consentExpiringSentences(data);
      return lines(
        s.greeting === null ? null : `Olá, ${s.greeting}.`,
        '',
        s.lead,
        s.next,
        '',
        `${s.button}: ${data.consentUrl}`,
        '',
        branding.name,
      );
    },
  }),
  'consent-expired': define({
    schema: consentExpiredData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => consentExpiredSentences(data).subject,
    text: (data, branding) => {
      const s = consentExpiredSentences(data);
      return lines(
        s.greeting === null ? null : `Olá, ${s.greeting}.`,
        '',
        s.lead,
        s.takedown,
        s.next,
        '',
        `${s.button}: ${data.consentUrl}`,
        '',
        branding.name,
      );
    },
  }),
};
