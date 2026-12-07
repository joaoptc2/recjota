import 'server-only';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { displayTimezone } from '@/server/modules/clients/queries';
import {
  applyReschedule,
  type RescheduleResult,
} from '@/server/modules/posts/actions/reschedule-post';
import { findPostByUlid } from '@/server/modules/posts/records';
import { CALENDAR_MESSAGES, movedScheduledAt } from '@/shared/rules/calendar';
import { movePostToDaySchema } from '@/shared/schemas/calendar';

export interface MovePostToDayResult extends RescheduleResult {
  /** Fuso do cliente do post (o retorno mostra a data nele). */
  timeZone: string;
}

/**
 * Soltar um post num dia do calendário, ou escolher o dia pelo menu
 * "Reagendar" (POSTS-097; Adaptações para a VPS, item 3): o dia escolhido com
 * a hora e o minuto que o post já tinha, no fuso **do cliente do post**
 * (também na visão agregada), e o reagendamento do passo C1
 * (`applyReschedule`: publicando/publicado → 409 "Um post publicado não pode
 * ser reagendado."; data no passado aceita, POSTS-230; mesma data no minuto
 * não gera versão, POSTS-231).
 *
 * Diferenças do Laravel: o post chega por ULID e é carregado **sem** escopo
 * (cliente alheio → 403 pela policy, não o 404 do `findOrFail` com escopo,
 * POSTS-162); a hora atual é lida na mesma transação, com o post travado,
 * em que a nova é gravada (duas pessoas arrastando ao mesmo tempo não
 * combinam a hora de uma com o dia da outra); soltar no mesmo dia mantém o
 * instante (a segunda ocorrência de um horário repetido não vira a primeira,
 * e segundos vindos do Laravel não geram versão, POSTS-339).
 */
export async function movePostToDay(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<MovePostToDayResult> {
  const parsed = movePostToDaySchema.safeParse(input);
  if (!parsed.success) {
    throw ValidationError.fromIssues(
      parsed.error.issues,
      parsed.error.issues[0]?.message ?? CALENDAR_MESSAGES.invalidDay,
    );
  }
  const { postUlid, day } = parsed.data;
  return withTransaction(async (tx) => {
    const before = await findPostByUlid(postUlid, tx, { forUpdate: true });
    assertCan(ctx, postPolicy, 'reschedule', before);
    const [client] = await tx
      .select({ timezone: clients.timezone })
      .from(clients)
      .where(eq(clients.id, before.clientId))
      .limit(1);
    const timeZone = displayTimezone(client?.timezone ?? null);
    const scheduledAt = movedScheduledAt(before.scheduledAt, day, timeZone, now);
    if (scheduledAt === null) {
      throw ValidationError.field('day', CALENDAR_MESSAGES.invalidDay);
    }
    const result = await applyReschedule(tx, ctx, before, scheduledAt);
    return { ...result, timeZone };
  });
}
