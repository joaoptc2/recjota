import { z } from 'zod';
import { parseDayKey } from '../rules/calendar';
import {
  CAMPAIGN_DEFAULT_COLOR,
  CAMPAIGN_MESSAGES,
  CAMPAIGN_NAME_MAX,
  CAMPAIGN_OBJECTIVE_MAX,
} from '../rules/campaigns';
import { cleanSingleLineText } from '../rules/text';
import { HEX_COLOR_6 } from './settings';

/**
 * Formulário de campanha (`SaveCampaign`, POSTS-112): nome obrigatório,
 * objetivo opcional, início e fim opcionais (dias no fuso do cliente; o fim
 * não pode vir antes do início — o Laravel não conferia) e a cor
 * (`#RRGGBB`; vazia vale `#6366F1`). O cliente da campanha nova chega por
 * ULID e é conferido no caso de uso; na edição ele não muda.
 */

export const CAMPAIGN_FORM_FIELDS = Object.freeze({
  clientUlid: 'clientUlid',
  name: 'name',
  objective: 'objective',
  startsOn: 'startsOn',
  endsOn: 'endsOn',
  color: 'color',
});

/** Dia `AAAA-MM-DD` opcional ('' = sem data); valor que não é um dia que existe → mensagem. */
const optionalDay = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').trim())
  .refine((value) => value === '' || parseDayKey(value) !== null, CAMPAIGN_MESSAGES.date)
  .transform((value) => (value === '' ? null : value));

export const campaignFormSchema = z
  .object({
    clientUlid: z
      .string()
      .optional()
      .nullable()
      .transform((value) => (value ?? '').trim() || null),
    name: z
      .string(CAMPAIGN_MESSAGES.nameRequired)
      .overwrite(cleanSingleLineText)
      .trim()
      .min(1, { error: CAMPAIGN_MESSAGES.nameRequired, abort: true })
      .max(CAMPAIGN_NAME_MAX, CAMPAIGN_MESSAGES.nameTooLong),
    objective: z
      .string()
      .optional()
      .nullable()
      .transform((value) => cleanSingleLineText(value ?? '').trim())
      .refine(
        (value) => [...value].length <= CAMPAIGN_OBJECTIVE_MAX,
        CAMPAIGN_MESSAGES.objectiveTooLong,
      )
      .transform((value) => (value === '' ? null : value)),
    startsOn: optionalDay,
    endsOn: optionalDay,
    color: z
      .string()
      .optional()
      .nullable()
      .transform((value) => (value ?? '').trim())
      .refine((value) => value === '' || HEX_COLOR_6.test(value), CAMPAIGN_MESSAGES.color)
      .transform((value) => (value === '' ? CAMPAIGN_DEFAULT_COLOR : value.toUpperCase())),
  })
  .superRefine((data, context) => {
    // `AAAA-MM-DD` ordena como data.
    if (data.startsOn !== null && data.endsOn !== null && data.endsOn < data.startsOn) {
      context.addIssue({
        code: 'custom',
        path: ['endsOn'],
        message: CAMPAIGN_MESSAGES.endBeforeStart,
      });
    }
  });

export type CampaignFormInput = z.input<typeof campaignFormSchema>;
export type CampaignFormData = z.output<typeof campaignFormSchema>;
