import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import type { CalendarMoveData } from '@/shared/calendar-view';
import { dayKeyIn, moveSuccessMessage } from '@/shared/rules/calendar';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import { movePostToDay } from './actions/move-post-to-day';

/**
 * Função pronta para a Server Action do calendário: arrastar um post para um
 * dia, ou escolher o dia pelo menu "Reagendar". Devolve `ActionResult` em
 * pt-BR: o sucesso com "“{legenda}” foi para {dd/mm/aaaa HH:MM}." (POSTS-098)
 * e a recusa com a frase do caso de uso ("Um post publicado não pode ser
 * reagendado."), que a tela mostra como **erro** — no Laravel a recusa saía
 * no mesmo alerta verde do sucesso (TELAS-221; Adaptações para a VPS, item
 * 10). Nunca erro 500 por entrada estranha.
 */
export async function movePostToDayAction(
  postUlid: unknown,
  day: unknown,
  now: Date = new Date(),
): Promise<ActionResult<CalendarMoveData>> {
  try {
    const ctx = await getRequestContext();
    const { post, timeZone } = await movePostToDay(ctx, { postUlid, day }, now);
    if (post.scheduledAt === null) {
      // Inalcançável: o "mover para o dia" sempre grava uma data.
      throw new Error('Post sem data depois de mover para um dia');
    }
    return {
      ok: true,
      message: moveSuccessMessage(post.caption, post.scheduledAt, timeZone, now),
      data: {
        ulid: post.ulid,
        dayKey: dayKeyIn(post.scheduledAt, timeZone),
        dateTimeLabel: formatDateTimeIn(post.scheduledAt, timeZone),
      },
    };
  } catch (error) {
    return actionFailure(error);
  }
}
