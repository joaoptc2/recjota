import { z } from 'zod';
import { PostStatus } from '../enums/post-status';
import { PostType } from '../enums/post-type';
import {
  CALENDAR_FILTER_ALL,
  CALENDAR_MESSAGES,
  CALENDAR_VIEWS,
  type CalendarView,
  type CivilDate,
  DEFAULT_CALENDAR_VIEW,
  parseDayKey,
} from '../rules/calendar';

/**
 * Estado do calendário na URL (POSTS-087, TELAS-056; Adaptações para a VPS,
 * item 6): `?cliente=&view=&anchor=&status=&type=&accountId=&campaignId=`,
 * com os nomes do Laravel (um link antigo com `view`/`anchor` continua
 * valendo). Conta e campanha vão por **ULID** (no Laravel, id inteiro,
 * TELAS-229).
 *
 * Valor inválido nunca derruba a tela nem filtra por algo que não existe
 * (divergências de POSTS-315 e TELAS-133): visão desconhecida → Mês; âncora
 * que não é `AAAA-MM-DD` de uma data que existe → hoje; status ou tipo fora
 * dos enums → todos; conta ou campanha que não é ULID → sem filtro (e a
 * consulta ainda confere se é do cliente escolhido, POSTS-330).
 */

export type CalendarStatusFilter = PostStatus | typeof CALENDAR_FILTER_ALL;
export type CalendarTypeFilter = PostType | typeof CALENDAR_FILTER_ALL;

export interface CalendarQuery {
  view: CalendarView;
  /** Âncora pedida na URL (`null` = hoje no fuso do calendário). */
  anchor: CivilDate | null;
  status: CalendarStatusFilter;
  type: CalendarTypeFilter;
  accountId: string | null;
  campaignId: string | null;
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);

const calendarQuerySchema = z.object({
  view: z.preprocess(first, z.enum(CALENDAR_VIEWS)).catch(DEFAULT_CALENDAR_VIEW),
  anchor: z.preprocess(first, z.string().transform(parseDayKey)).catch(null),
  status: z
    .preprocess(first, z.enum([CALENDAR_FILTER_ALL, ...PostStatus.values]))
    .catch(CALENDAR_FILTER_ALL),
  type: z
    .preprocess(first, z.enum([CALENDAR_FILTER_ALL, ...PostType.values]))
    .catch(CALENDAR_FILTER_ALL),
  accountId: z.preprocess(first, z.string().regex(ULID).nullable()).catch(null),
  campaignId: z.preprocess(first, z.string().regex(ULID).nullable()).catch(null),
});

/** Lê o estado do calendário dos `searchParams` (o que não vale vira o padrão). */
export function parseCalendarQuery(
  params: Readonly<Record<string, string | string[] | undefined>>,
): CalendarQuery {
  const parsed = calendarQuerySchema.parse({
    view: params.view,
    anchor: params.anchor,
    status: params.status,
    type: params.type,
    accountId: params.accountId,
    campaignId: params.campaignId,
  });
  return {
    view: parsed.view,
    anchor: parsed.anchor ?? null,
    status: parsed.status,
    type: parsed.type,
    accountId: parsed.accountId ?? null,
    campaignId: parsed.campaignId ?? null,
  };
}

/**
 * Entrada do "mover para o dia" (arrastar ou menu "Reagendar"): o post por
 * ULID e o dia `AAAA-MM-DD`. A Server Action recebe o que o navegador mandar
 * (até um valor que não é texto, ou com NUL): tudo passa por aqui antes.
 */
export const movePostToDaySchema = z.object({
  // ULID malformado é "não encontrado" (404) no carregamento do post, como nas outras telas.
  postUlid: z.string('Post não encontrado.'),
  day: z.string(CALENDAR_MESSAGES.invalidDay).transform((value, context) => {
    const date = parseDayKey(value.trim());
    if (date === null) {
      context.addIssue({ code: 'custom', message: CALENDAR_MESSAGES.invalidDay });
      return z.NEVER;
    }
    return date;
  }),
});

export type MovePostToDayInput = z.input<typeof movePostToDaySchema>;
