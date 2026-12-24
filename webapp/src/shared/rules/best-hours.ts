import { formatIn } from './datetime';
import { formatNumberPtBr } from './media';

/**
 * Melhores horários de uma conta (`MetricsSummary::bestPostingHours`,
 * POSTS-081 a POSTS-083, POSTS-299): só com 30 ou mais posts publicados e
 * medidos (`engagement_rate` não nulo na métrica mais recente); agrupa pela
 * hora de `published_at` no fuso do cliente, média do engajamento com 2
 * casas, descarta horas com menos de 2 posts, ordena pelo engajamento e
 * devolve as 3 primeiras. Sem base, devolve vazio — a tela diz que ainda
 * não há base e não inventa.
 */

export const MIN_POSTS_FOR_BEST_HOURS = 30;
export const BEST_HOURS_LIMIT = 3;

export interface MeasuredPost {
  publishedAt: Date;
  engagementRate: number;
}

export interface BestHour {
  hour: number;
  engagement: number;
  posts: number;
}

/**
 * `round($v, 2)` do PHP 8.2/8.3: arredonda antes a 15 algarismos
 * significativos (a média 23,45 / 10 dá 2,34499999… em ponto flutuante e o
 * PHP devolve 2,35) e depois meio para longe do zero.
 */
function round2(value: number): number {
  const pre = Number(Math.abs(value).toPrecision(15));
  const sign = value < 0 ? -1 : 1;
  return (sign * Math.round(Number((pre * 100).toPrecision(15)))) / 100;
}

export function bestPostingHours(
  posts: readonly MeasuredPost[],
  timeZone: string,
  limit = BEST_HOURS_LIMIT,
): BestHour[] {
  if (posts.length < MIN_POSTS_FOR_BEST_HOURS) {
    return [];
  }
  const groups = new Map<number, number[]>();
  for (const post of posts) {
    const hour = Number(formatIn(post.publishedAt, 'H', timeZone));
    const list = groups.get(hour) ?? [];
    list.push(post.engagementRate);
    groups.set(hour, list);
  }
  return (
    [...groups.entries()]
      .map(([hour, rates]) => ({
        hour,
        engagement: round2(rates.reduce((sum, rate) => sum + rate, 0) / rates.length),
        posts: rates.length,
      }))
      .filter((item) => item.posts >= 2)
      // Desempate pela hora (no Laravel, a ordem de chegada dos grupos).
      .sort((a, b) => b.engagement - a.engagement || a.hour - b.hour)
      .slice(0, limit)
  );
}

/**
 * "Melhores horários desta conta pelo histórico: 18h (8,0% de engajamento),
 * 09h (1,0% de engajamento)." (POSTS-177). Vazio → `null`.
 */
export function bestHoursSentence(hours: readonly BestHour[]): string | null {
  if (hours.length === 0) {
    return null;
  }
  const parts = hours.map(
    (item) =>
      `${String(item.hour).padStart(2, '0')}h (${formatNumberPtBr(item.engagement, 1)}% de engajamento)`,
  );
  return `Melhores horários desta conta pelo histórico: ${parts.join(', ')}.`;
}

/**
 * Sem base para sugerir (no Laravel a tela não mostrava nada): diz quantos
 * posts medidos a conta tem e quantos faltam, sem inventar horário.
 */
export function bestHoursUnavailableSentence(measured: number): string {
  const missing = Math.max(0, MIN_POSTS_FOR_BEST_HOURS - measured);
  if (measured === 0) {
    return `Melhores horários: indisponível. A conta ainda não tem post publicado com métricas; a sugestão aparece a partir de ${MIN_POSTS_FOR_BEST_HOURS}.`;
  }
  const have = measured === 1 ? '1 post publicado' : `${measured} posts publicados`;
  return missing === 0
    ? `Melhores horários: indisponível. A conta tem ${have} com métricas, mas nenhum horário reúne ao menos 2 posts para comparar.`
    : `Melhores horários: indisponível. A conta tem ${have} com métricas; a sugestão aparece a partir de ${MIN_POSTS_FOR_BEST_HOURS} (faltam ${missing}).`;
}
