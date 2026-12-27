import { z } from 'zod';
import { MaterialItemKind } from '../enums/material-item-kind';
import {
  isCalendarDate,
  MATERIAL_HINT_MAX,
  MATERIAL_ITEMS_MAX,
  MATERIAL_LABEL_MAX,
  MATERIAL_MESSAGE_MAX,
  MATERIAL_MESSAGES,
  MATERIAL_NOTE_MAX,
  MATERIAL_RESPONSE_MAX,
  MATERIAL_TITLE_MAX,
} from '../rules/material-requests';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';

/**
 * Formulários dos pedidos de material (ESPEC-FASE-5, A-D19 a A-D26; trilha A2). Texto de uma linha
 * sem NUL nem marcas de direção (`cleanSingleLineText`); texto de várias linhas com as quebras
 * normalizadas (`cleanMultilineText`). Cliente, pedido, item e mídia chegam por ULID e são
 * conferidos no caso de uso pela policy (ULID malformado → 404 no carregamento).
 */

export const MATERIAL_FORM_FIELDS = Object.freeze({
  clientUlid: 'clientUlid',
  title: 'title',
  message: 'message',
  dueOn: 'dueOn',
  contentIdeaUlid: 'contentIdeaUlid',
  itemLabel: 'itemLabel',
  itemHint: 'itemHint',
  itemKind: 'itemKind',
  itemRequired: 'itemRequired',
});

/** Texto opcional de várias linhas: vazio vira `null`. */
function optionalMultiline(max: number, message: string) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanMultilineText(value ?? ''))
    .refine((value) => value.length <= max, message)
    .transform((value) => (value.trim() === '' ? null : value));
}

/** Texto opcional de uma linha: vazio vira `null`. */
function optionalSingleLine(max: number, message: string) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanSingleLineText(value ?? '').trim())
    .refine((value) => value.length <= max, message)
    .transform((value) => (value === '' ? null : value));
}

export const materialItemInputSchema = z.object({
  label: z
    .string(MATERIAL_MESSAGES.itemLabelRequired)
    .overwrite(cleanSingleLineText)
    .trim()
    .min(1, { error: MATERIAL_MESSAGES.itemLabelRequired, abort: true })
    .max(MATERIAL_LABEL_MAX, MATERIAL_MESSAGES.itemLabelTooLong),
  hint: optionalMultiline(MATERIAL_HINT_MAX, MATERIAL_MESSAGES.itemHintTooLong),
  kind: z.enum(MaterialItemKind.values, { error: MATERIAL_MESSAGES.itemKind }),
  required: z.boolean().default(true),
});

export type MaterialItemInput = z.output<typeof materialItemInputSchema>;

export const materialRequestFormSchema = z.object({
  /** Só ao editar um rascunho. */
  requestUlid: z.string().optional().nullable(),
  clientUlid: z
    .string(MATERIAL_MESSAGES.client)
    .trim()
    .min(1, { error: MATERIAL_MESSAGES.client, abort: true }),
  title: z
    .string(MATERIAL_MESSAGES.titleRequired)
    .overwrite(cleanSingleLineText)
    .trim()
    .min(1, { error: MATERIAL_MESSAGES.titleRequired, abort: true })
    .max(MATERIAL_TITLE_MAX, MATERIAL_MESSAGES.titleTooLong),
  message: optionalMultiline(MATERIAL_MESSAGE_MAX, MATERIAL_MESSAGES.messageTooLong),
  dueOn: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim())
    .refine((value) => value === '' || isCalendarDate(value), MATERIAL_MESSAGES.dueOnInvalid)
    .transform((value) => (value === '' ? null : value)),
  /** Ligação opcional com um tema da pauta (A-D26), do mesmo cliente. */
  contentIdeaUlid: z
    .string()
    .optional()
    .nullable()
    .transform((value) => {
      const trimmed = (value ?? '').trim();
      return trimmed === '' ? null : trimmed;
    }),
  items: z
    .array(materialItemInputSchema, MATERIAL_MESSAGES.itemsRequired)
    .min(1, MATERIAL_MESSAGES.itemsRequired)
    .max(MATERIAL_ITEMS_MAX, MATERIAL_MESSAGES.itemsTooMany),
});

export type MaterialRequestFormInput = z.input<typeof materialRequestFormSchema>;
export type MaterialRequestFormData = z.output<typeof materialRequestFormSchema>;

/** O cliente responde um item: "Marcar como enviado" (com texto, se for de texto) ou "Não tenho isso". */
export const materialMarkSchema = z.object({
  itemUlid: z.string(MATERIAL_MESSAGES.itemNotFound),
  outcome: z.enum(['sent', 'unavailable'], { error: MATERIAL_MESSAGES.itemNotFound }),
  text: optionalMultiline(MATERIAL_RESPONSE_MAX, MATERIAL_MESSAGES.textTooLong),
  note: optionalSingleLine(MATERIAL_NOTE_MAX, MATERIAL_MESSAGES.noteTooLong),
});

export type MaterialMarkData = z.output<typeof materialMarkSchema>;

/** A agência confere um item: "Aceitar", "Pedir de novo" (recado obrigatório) ou "Dispensar". */
export const materialReviewSchema = z
  .object({
    itemUlid: z.string(MATERIAL_MESSAGES.itemNotFound),
    outcome: z.enum(['accept', 'redo', 'dismiss'], { error: MATERIAL_MESSAGES.itemNotFound }),
    note: optionalSingleLine(MATERIAL_NOTE_MAX, MATERIAL_MESSAGES.noteTooLong),
  })
  .superRefine((value, context) => {
    if (value.outcome === 'redo' && value.note === null) {
      context.addIssue({
        code: 'custom',
        path: ['note'],
        message: MATERIAL_MESSAGES.redoNoteRequired,
      });
    }
  });

export type MaterialReviewData = z.output<typeof materialReviewSchema>;

/** "Registrar em nome do cliente": o que chegou por fora (WhatsApp, e-mail). */
export const materialOnBehalfSchema = z.object({
  itemUlid: z.string(MATERIAL_MESSAGES.itemNotFound),
  text: optionalMultiline(MATERIAL_RESPONSE_MAX, MATERIAL_MESSAGES.textTooLong),
  note: optionalSingleLine(MATERIAL_NOTE_MAX, MATERIAL_MESSAGES.noteTooLong),
});

export type MaterialOnBehalfData = z.output<typeof materialOnBehalfSchema>;

/** Pedido por ULID (enviar, cancelar, concluir). */
export const materialRequestRefSchema = z.object({
  requestUlid: z.string(MATERIAL_MESSAGES.requestNotFound),
});

/** Arquivo por ULID ("Remover"). */
export const materialFileRefSchema = z.object({
  mediaUlid: z.string(MATERIAL_MESSAGES.fileNotFound),
});

/**
 * Linhas do checklist como o formulário manda (campos repetidos, na mesma ordem). Linha sem item
 * e sem dica é ignorada (as linhas em branco do formulário); "Obrigatório" vem de um `<select>`,
 * para os campos repetidos ficarem alinhados (caixa desmarcada não vai no envio).
 */
export function itemsFromRows(rows: {
  labels: readonly string[];
  hints: readonly string[];
  kinds: readonly string[];
  required: readonly string[];
}): Array<{ label: string; hint: string; kind: string; required: boolean }> {
  const count = Math.max(rows.labels.length, rows.hints.length, rows.kinds.length);
  const items: Array<{ label: string; hint: string; kind: string; required: boolean }> = [];
  for (let index = 0; index < count; index++) {
    const label = rows.labels[index] ?? '';
    const hint = rows.hints[index] ?? '';
    if (label.trim() === '' && hint.trim() === '') {
      continue;
    }
    items.push({
      label,
      hint,
      kind: rows.kinds[index] ?? '',
      required: (rows.required[index] ?? 'sim') !== 'nao',
    });
  }
  return items;
}
