import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import { clients, posts } from '@/server/db/schema';
import { DomainError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { displayTimezone } from '@/server/modules/clients/queries';
import { ApprovalStatus, PostStatus } from '@/shared/enums';
import { isStorableInstant, sameMinute, truncateToMinute } from '@/shared/rules/datetime';
import {
  cannotRescheduleMessage,
  isApprovedVersionCurrent,
  requiresApproval,
  rescheduleSummary,
} from '@/shared/rules/post-lifecycle';
import { POST_FORM_MESSAGES } from '@/shared/schemas/posts';
import { recordPostVersion } from '../persistence';
import { findPostByUlid, type PostRow } from '../records';
import { POST_MESSAGES } from '../rules';
import { clearedFailureColumns, keepsFailedContainer, transitionPost } from '../transition';

export interface RescheduleResult {
  post: PostRow;
  /** A data mudou (nasceu a versão "Reagendado de … para …"). */
  changed: boolean;
}

/**
 * Fuso do cliente do post, para quem vai reagendá-lo. Cliente arquivado (soft delete) →
 * 404: o calendário e o seletor não mostram os posts dele e o composer não os grava
 * (`clientById` do salvamento), então o reagendamento por ULID enviado à mão também não
 * os move — nem para quem vê todos os clientes, que passaria na policy. No Laravel o
 * `findOrFail` sob o escopo de tenant não olhava o cliente, e o post se movia.
 */
export async function rescheduleTimeZone(tx: Transaction, post: PostRow): Promise<string> {
  const [client] = await tx
    .select({ timezone: clients.timezone })
    .from(clients)
    .where(and(eq(clients.id, post.clientId), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(POST_MESSAGES.clientArchived);
  }
  return displayTimezone(client.timezone);
}

/**
 * Reagendar (`ReschedulePost`, POSTS-053 a POSTS-056): o caso de uso que o
 * arrastar do calendário (passo C2) e o menu de ação do celular chamam.
 * Post publicando ou publicado não se move ("Um post publicado não pode ser
 * reagendado.", 409: negar por estado é frase, não 403, POSTS-151); data
 * no passado é aceita (POSTS-056, POSTS-230). Mesma data (no minuto) não
 * gera versão; data nova incrementa `current_version` e grava "Reagendado
 * de {antes} para {depois}" no fuso do cliente.
 *
 * Diferenças do Laravel (ARQUITETURA, seção 18): roda numa transação com o
 * post travado e autoriza `reschedule` aqui (POSTS-324); a data é gravada
 * no minuto (POSTS-339); aprovação que valia para a versão anterior
 * continua valendo (só a data mudou: `approved_version` acompanha a versão
 * nova; no Laravel a aprovação ficava presa à versão antiga e o despachante
 * pulava o post sem aviso, POSTS-229); e um post "Falhou" reagendado para
 * uma data volta para a fila (POSTS-340): com a aprovação valendo (ou sem
 * aprovação exigida) vai para "Agendado" com as tentativas e o erro
 * zerados (o container que uma falha transitória no `media_publish`
 * manteve fica: só a data mudou, e o motor o reconsulta em vez de publicar
 * em dobro, INSTAGRAM-226); sem ela, volta para rascunho, para ser enviado
 * de novo ao cliente. O aviso do adiamento por cota sai quando uma pessoa
 * muda a data.
 */
export async function reschedulePost(
  ctx: RequestContext,
  postUlid: string,
  scheduledAt: Date | null,
): Promise<RescheduleResult> {
  // `Invalid Date` (RangeError no `toISOString`) ou ano de cinco dígitos (erro de
  // banco): recusa no campo, antes de abrir a transação.
  if (scheduledAt !== null && !isStorableInstant(scheduledAt)) {
    throw ValidationError.field('scheduledAt', POST_FORM_MESSAGES.scheduledAt);
  }
  return withTransaction(async (tx) => {
    const before = await findPostByUlid(postUlid, tx, { forUpdate: true });
    assertCan(ctx, postPolicy, 'reschedule', before);
    return applyReschedule(tx, ctx, before, scheduledAt);
  });
}

/**
 * O reagendamento em si, para quem já carregou o post **travado** (`FOR
 * UPDATE`) na própria transação e já autorizou `reschedule`: o "mover para o
 * dia" do calendário (`movePostToDay`), que precisa ler a hora atual do post
 * na mesma transação em que grava a nova. Confere o cliente (arquivado → 404,
 * `rescheduleTimeZone`) e o status (publicando ou publicado → 409 com a
 * frase), compara no minuto, grava a versão "Reagendado de … para …" e a
 * auditoria. Quem já leu o fuso com `rescheduleTimeZone` na mesma transação
 * (o cliente já foi conferido) o passa em `knownTimeZone`, e a consulta não
 * se repete.
 */
export async function applyReschedule(
  tx: Transaction,
  ctx: RequestContext,
  before: PostRow,
  scheduledAt: Date | null,
  knownTimeZone?: string,
): Promise<RescheduleResult> {
  if (scheduledAt !== null && !isStorableInstant(scheduledAt)) {
    throw ValidationError.field('scheduledAt', POST_FORM_MESSAGES.scheduledAt);
  }
  const timeZone = knownTimeZone ?? (await rescheduleTimeZone(tx, before));
  if (!PostStatus.isMovableInCalendar(before.status)) {
    throw new DomainError(cannotRescheduleMessage(before.status), {
      code: 'post_not_movable',
      status: 409,
    });
  }
  if (sameMinute(before.scheduledAt, scheduledAt)) {
    return { post: before, changed: false };
  }
  const version = before.currentVersion + 1;
  const next = truncateToMinute(scheduledAt);
  const approvalStillValid = isApprovedVersionCurrent(before);
  const base = {
    scheduledAt: next,
    currentVersion: version,
    approvedVersion: approvalStillValid ? version : before.approvedVersion,
  };

  let post: PostRow;
  if (before.status === PostStatus.Failed && next !== null) {
    post =
      approvalStillValid || !requiresApproval(before)
        ? await transitionPost(tx, before, PostStatus.Scheduled, {
            ...base,
            // Só a data mudou: o container mantido pela falha transitória fica, e o motor o
            // reconsulta em vez de publicar outro (INSTAGRAM-090, INSTAGRAM-226).
            ...clearedFailureColumns({ keepContainer: keepsFailedContainer(before) }),
          })
        : await transitionPost(tx, before, PostStatus.Draft, {
            ...base,
            // A aprovação era de outra versão (dado vindo do Laravel, POSTS-309): volta para
            // rascunho, mas só a data mudou, então o container fica também aqui.
            ...clearedFailureColumns({ keepContainer: keepsFailedContainer(before) }),
            approvalStatus: ApprovalStatus.Pending,
            approvedVersion: null,
          });
  } else {
    // O aviso do adiamento por cota ("reagendado automaticamente para {data}") fala da data que
    // o motor escolheu; a data nova é de uma pessoa, e a página não o mostra mais.
    const [saved] = await tx
      .update(posts)
      .set(before.status === PostStatus.Failed ? base : { ...base, lastError: null })
      .where(eq(posts.id, before.id))
      .returning();
    if (saved === undefined) {
      throw new NotFoundError(POST_MESSAGES.postNotFound);
    }
    post = saved;
  }

  await recordPostVersion(
    tx,
    post,
    rescheduleSummary(before.scheduledAt, post.scheduledAt, timeZone),
    ctx.user?.id ?? null,
  );
  await auditModelChange(
    { model: 'Post', event: 'updated', subjectId: post.id, before, after: post, causer: ctx },
    tx,
  );
  return { post, changed: true };
}
