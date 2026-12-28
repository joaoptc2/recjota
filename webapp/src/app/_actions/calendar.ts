'use server';

import { refresh } from 'next/cache';
import type { ActionResult } from '@/server/lib/action-result';
import { movePostToDayAction } from '@/server/modules/calendar/form-actions';
import type { CalendarMoveData } from '@/shared/calendar-view';

/**
 * Server Action do calendário: só repassa para
 * `src/server/modules/calendar/form-actions.ts` (caso de uso) e atualiza a
 * tela (`refresh()`) quando o post mudou — ou quando a recusa vem de um
 * estado que mudou por fora (post publicado, excluído): a tela mostra o que
 * está gravado agora.
 */
export async function moverPostParaDia(
  postUlid: string,
  day: string,
): Promise<ActionResult<CalendarMoveData>> {
  const result = await movePostToDayAction(postUlid, day);
  if (result.ok || result.status === 404 || result.status === 409) {
    refresh();
  }
  return result;
}
