import { dayKeyIn } from './calendar';
import { formatIn, localInputToUtc } from './datetime';
import { limitText } from './text';

/**
 * Campanhas — código puro (servidor e navegador). O Laravel tem a tabela, o
 * model, a policy e o `SaveCampaign`, mas nenhuma tela (POSTS-113): a tela de
 * campanhas é do webapp (docs/ARQUITETURA.md, seção 20). As datas são
 * **dias** digitados no fuso do cliente: o início vale da 00:00 e o fim até
 * as 23:59 desse dia, gravados em UTC (o `Display::toUtc` do `SaveCampaign`).
 */

/** Cor padrão da migration e do `SaveCampaign` (POSTS-110, POSTS-112). */
export const CAMPAIGN_DEFAULT_COLOR = '#6366F1';
/** `string` (255) da migration: nome e objetivo. */
export const CAMPAIGN_NAME_MAX = 255;
export const CAMPAIGN_OBJECTIVE_MAX = 255;

export const CAMPAIGN_MESSAGES = Object.freeze({
  nameRequired: 'Informe o nome da campanha.',
  nameTooLong: `O nome pode ter no máximo ${CAMPAIGN_NAME_MAX} caracteres. Abrevie e tente de novo.`,
  objectiveTooLong: `O objetivo pode ter no máximo ${CAMPAIGN_OBJECTIVE_MAX} caracteres. Resuma e tente de novo.`,
  date: 'A data não é válida. Escolha o dia de novo no calendário.',
  endBeforeStart: 'O fim não pode ser antes do início. Confira as duas datas e tente de novo.',
  color: 'A cor precisa estar no formato #RRGGBB, por exemplo #6366F1.',
  client: 'Escolha o cliente da campanha na lista e tente de novo.',
  campaignNotFound:
    'Esta campanha não existe mais (pode ter sido excluída). Volte para a lista de campanhas.',
  clientArchived:
    'O cliente desta campanha foi arquivado, e as campanhas dele não mudam mais. Volte para a lista de campanhas.',
  created: 'Campanha criada. Ela já aparece no composer e no filtro do calendário deste cliente.',
  saved: 'Campanha salva.',
});

export type CampaignPhase = 'running' | 'upcoming' | 'ended' | 'undated';

export const CAMPAIGN_PHASE_LABELS: Readonly<Record<CampaignPhase, string>> = Object.freeze({
  running: 'Em andamento',
  upcoming: 'Programada',
  ended: 'Encerrada',
  undated: 'Sem período',
});

export const CAMPAIGN_PHASE_CLASSES: Readonly<Record<CampaignPhase, string>> = Object.freeze({
  running:
    'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30',
  upcoming:
    'bg-indigo-50 text-indigo-700 ring-indigo-600/20 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/30',
  ended:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
  undated:
    'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
});

/**
 * Situação da campanha agora: sem nenhuma data, "Sem período"; fim no
 * passado, "Encerrada"; início no futuro, "Programada"; senão, "Em
 * andamento".
 */
export function campaignPhase(
  startsAt: Date | null,
  endsAt: Date | null,
  now: Date,
): CampaignPhase {
  if (startsAt === null && endsAt === null) {
    return 'undated';
  }
  if (endsAt !== null && endsAt.getTime() < now.getTime()) {
    return 'ended';
  }
  if (startsAt !== null && startsAt.getTime() > now.getTime()) {
    return 'upcoming';
  }
  return 'running';
}

/** "01/03/2026 a 31/03/2026", "A partir de 01/03/2026", "Até 31/03/2026" ou "Sem período definido". */
export function campaignPeriodLabel(
  startsAt: Date | null,
  endsAt: Date | null,
  timeZone: string,
): string {
  const day = (date: Date) => formatIn(date, 'dd/MM/yyyy', timeZone);
  if (startsAt !== null && endsAt !== null) {
    return `${day(startsAt)} a ${day(endsAt)}`;
  }
  if (startsAt !== null) {
    return `A partir de ${day(startsAt)}`;
  }
  if (endsAt !== null) {
    return `Até ${day(endsAt)}`;
  }
  return 'Sem período definido';
}

/** Início do dia `AAAA-MM-DD` no fuso do cliente (00:00; horário que não existe avança). */
export function campaignStartUtc(day: string, timeZone: string): Date | null {
  return localInputToUtc(`${day}T00:00`, timeZone);
}

/** Fim do dia `AAAA-MM-DD` no fuso do cliente (23:59). */
export function campaignEndUtc(day: string, timeZone: string): Date | null {
  return localInputToUtc(`${day}T23:59`, timeZone);
}

/** Valor do campo `type="date"` para uma data gravada (o dia no fuso do cliente). */
export function campaignDayInput(date: Date | null, timeZone: string): string {
  return date === null ? '' : dayKeyIn(date, timeZone);
}

/** "3 posts", "1 post", "Nenhum post ainda". */
export function campaignPostsLabel(count: number): string {
  if (count === 0) {
    return 'Nenhum post ainda';
  }
  return count === 1 ? '1 post' : `${count} posts`;
}

/** Retorno da edição: "Campanha “{nome, 40}” salva." */
export function campaignSavedMessage(name: string): string {
  return `Campanha “${limitText(name, 40)}” salva.`;
}
