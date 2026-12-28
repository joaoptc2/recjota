import 'server-only';
import { z } from 'zod';
import { firstName } from '@/shared/rules/approvals';
import { fullDueLabel, MATERIAL_ITEMS_MAX } from '@/shared/rules/material-requests';
import { define } from './define';

/**
 * Pedidos de material (ESPEC-FASE-5, frente A, A-D19 a A-D26): pedido enviado, lembretes do prazo e
 * "Pronto para conferir". Grupo criado vazio pela trilha F0 e preenchido pela trilha A2:
 * `definitions.ts` já junta `...materialTemplates` (e `render.tsx`, `...materialMailComponents`).
 *
 * Todos falam de um cliente (`aboutClient`, com o `clientUlid` como marcador da exclusão LGPD). Os
 * links são do portal ou do painel, sem token (quem abre entra com a própria conta), então nenhum é
 * sensível. Nada técnico no texto do cliente.
 */

const httpUrl = z.url({ protocol: /^https?$/ });
const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const requestFields = {
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  requestTitle: z.string().min(1),
  requestUlid: ulid,
  dueOn: calendarDate.nullable(),
  /** O que falta (rótulos dos itens), até o limite de itens do pedido. */
  items: z.array(z.string().min(1)).max(MATERIAL_ITEMS_MAX),
};

export const materialRequestedData = z.object({
  ...requestFields,
  /** Recado da agência (texto livre, mostrado literal). */
  message: z.string().nullable(),
  /** Pedido no portal (`/portal/pedidos/<ulid>`). */
  portalUrl: httpUrl,
});

export type MaterialRequestedData = z.output<typeof materialRequestedData>;

export const materialReminderData = z.object({
  ...requestFields,
  stage: z.enum(['before', 'today', 'after']),
  portalUrl: httpUrl,
});

export type MaterialReminderData = z.output<typeof materialReminderData>;

export const materialReadyData = z.object({
  recipientName: z.string().nullable(),
  clientName: z.string().min(1),
  requestTitle: z.string().min(1),
  requestUlid: ulid,
  /** Itens que chegaram (rótulos). */
  items: z.array(z.string().min(1)).max(MATERIAL_ITEMS_MAX),
  /** Pedido no painel (`/painel/pedidos/<ulid>`). */
  requestUrl: httpUrl,
});

export type MaterialReadyData = z.output<typeof materialReadyData>;

function dueSentence(dueOn: string | null): string | null {
  return dueOn === null ? null : `Prazo: ${fullDueLabel(dueOn)}.`;
}

export function materialRequestedSentences(data: MaterialRequestedData, agencyName: string) {
  return {
    subject: `${agencyName} pediu material: ${data.requestTitle}`,
    greeting: firstName(data.recipientName),
    lead: `${agencyName} precisa de material de ${data.clientName} para "${data.requestTitle}". Envie pelo portal, item por item: fotos e vídeos direto do celular, ou a resposta escrita.`,
    due: dueSentence(data.dueOn),
    itemsTitle: data.items.length === 1 ? 'O que falta:' : `O que falta (${data.items.length}):`,
    button: 'Abrir o pedido',
    footer:
      'Se não tiver algum item, toque em "Não tenho isso" no pedido, e a agência combina outra saída.',
  };
}

export function materialReminderSentences(data: MaterialReminderData) {
  const due = data.dueOn === null ? '' : fullDueLabel(data.dueOn);
  const lead =
    data.stage === 'before'
      ? `O prazo do pedido "${data.requestTitle}" vence em 2 dias (${due}).`
      : data.stage === 'today'
        ? `Hoje é o último dia do pedido "${data.requestTitle}".`
        : `O prazo do pedido "${data.requestTitle}" venceu em ${due}, e ainda falta material.`;
  return {
    subject:
      data.stage === 'after'
        ? `Pedido de material atrasado: ${data.requestTitle}`
        : `Lembrete do pedido de material: ${data.requestTitle}`,
    greeting: firstName(data.recipientName),
    lead,
    itemsTitle: data.items.length === 1 ? 'Ainda falta:' : `Ainda faltam (${data.items.length}):`,
    button: 'Abrir o pedido',
    footer: 'Se não tiver algum item, toque em "Não tenho isso" no pedido para avisar a agência.',
  };
}

export function materialReadySentences(data: MaterialReadyData) {
  return {
    subject: `Material pronto para conferir — ${data.clientName}`,
    greeting: firstName(data.recipientName),
    lead: `Todos os itens obrigatórios de "${data.requestTitle}" chegaram. Abra o pedido para aceitar ou pedir de novo.`,
    itemsTitle: 'Chegaram:',
    button: 'Conferir o pedido',
  };
}

function lines(...parts: Array<string | null | readonly string[]>): string {
  return parts
    .flatMap((part) => (part === null ? [] : typeof part === 'string' ? [part] : [...part]))
    .join('\n');
}

export const materialTemplates = {
  'material-requested': define({
    schema: materialRequestedData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data, branding) => materialRequestedSentences(data, branding.name).subject,
    text: (data, branding) => {
      const s = materialRequestedSentences(data, branding.name);
      return lines(
        s.greeting === null ? null : `Olá, ${s.greeting}.`,
        '',
        s.lead,
        s.due,
        data.message === null ? null : ['', data.message],
        '',
        s.itemsTitle,
        data.items.map((item) => `- ${item}`),
        '',
        `${s.button}: ${data.portalUrl}`,
        '',
        s.footer,
        '',
        branding.name,
      );
    },
  }),
  'material-reminder': define({
    schema: materialReminderData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => materialReminderSentences(data).subject,
    text: (data, branding) => {
      const s = materialReminderSentences(data);
      return lines(
        s.greeting === null ? null : `Olá, ${s.greeting}.`,
        '',
        s.lead,
        '',
        s.itemsTitle,
        data.items.map((item) => `- ${item}`),
        '',
        `${s.button}: ${data.portalUrl}`,
        '',
        s.footer,
        '',
        branding.name,
      );
    },
  }),
  'material-ready': define({
    schema: materialReadyData,
    sensitive: false,
    aboutClient: () => true,
    subject: (data) => materialReadySentences(data).subject,
    text: (data, branding) => {
      const s = materialReadySentences(data);
      return lines(
        s.greeting === null ? null : `Olá, ${s.greeting}.`,
        '',
        s.lead,
        '',
        s.itemsTitle,
        data.items.map((item) => `- ${item}`),
        '',
        `${s.button}: ${data.requestUrl}`,
        '',
        branding.name,
      );
    },
  }),
};
