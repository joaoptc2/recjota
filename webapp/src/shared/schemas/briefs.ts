import { z } from 'zod';
import {
  AGENCY_BRIEF_STATUSES,
  BRIEF_BODY_MAX,
  BRIEF_MESSAGES,
  BRIEF_TITLE_MAX,
} from '../rules/briefs';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';

/**
 * Formulário "Novo briefing" e a troca de situação (tela do webapp,
 * POSTS-117; colunas da migration de `briefs`, POSTS-114). O cliente chega
 * por ULID e é conferido no caso de uso pela policy.
 */

export const BRIEF_FORM_FIELDS = Object.freeze({
  clientUlid: 'clientUlid',
  title: 'title',
  body: 'body',
});

export const briefFormSchema = z.object({
  clientUlid: z
    .string(BRIEF_MESSAGES.client)
    .trim()
    .min(1, { error: BRIEF_MESSAGES.client, abort: true }),
  title: z
    .string(BRIEF_MESSAGES.titleRequired)
    .overwrite(cleanSingleLineText)
    .trim()
    .min(1, { error: BRIEF_MESSAGES.titleRequired, abort: true })
    .max(BRIEF_TITLE_MAX, BRIEF_MESSAGES.titleTooLong),
  // Várias linhas: as quebras de linha ficam (normalizadas para \n), sem NUL nem marcas de direção.
  body: z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanMultilineText(value ?? ''))
    .refine((value) => value.length <= BRIEF_BODY_MAX, BRIEF_MESSAGES.bodyTooLong)
    .transform((value) => (value.trim() === '' ? null : value)),
});

export type BriefFormInput = z.input<typeof briefFormSchema>;
export type BriefFormData = z.output<typeof briefFormSchema>;

/** Mudar a situação: ULID e uma das situações da agência (sem "Rascunho"). */
export const briefStatusSchema = z.object({
  // ULID malformado é "não encontrado" (404) no carregamento do briefing.
  briefUlid: z.string(BRIEF_MESSAGES.briefNotFound),
  status: z.enum(AGENCY_BRIEF_STATUSES as [string, ...string[]], { error: BRIEF_MESSAGES.status }),
});
