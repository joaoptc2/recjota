import 'server-only';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import { clientRestrictedContext, type RequestContext } from '@/server/authz/context';
import { Permission } from '@/server/authz/permissions';
import { postPolicy } from '@/server/authz/policies';
import { allowsGlobally, assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import { approvals, clients, comments, MorphType, posts } from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { createLogger } from '@/server/lib/logger';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { findPostByUlid, type PostRow } from '@/server/modules/posts/records';
import { POST_MESSAGES } from '@/server/modules/posts/rules';
import { transitionPost } from '@/server/modules/posts/transition';
import type { MagicLinkComment, MagicLinkDecisionData } from '@/shared/approvals-view';
import { ApprovalStatus, DecisionChannel, PostStatus } from '@/shared/enums';
import {
  APPROVAL_MESSAGES,
  decisionSuccessMessage,
  magicLinkUnavailableReason,
  postStatusAfterDecision,
} from '@/shared/rules/approvals';
import { truncateToMinute } from '@/shared/rules/datetime';
import { magicLinkDecisionSchema, portalDecisionSchema } from '@/shared/schemas/approvals';
import { visibleComments } from '../comments-view';
import { consumeLinkUse } from '../links';
import { MagicLinkUnavailableError } from '../magic-link-errors';
import { MailOutbox, notifyDecision } from '../notify';
import {
  type ApprovalRow,
  clientBasics,
  decisionTeamOf,
  findLinkByToken,
  findPendingApproval,
  lockLinkById,
  settingsOfClient,
} from '../records';

/**
 * Decisão do cliente (`DecideApproval`, `SchedulePostAfterApproval`) pelos
 * dois canais: o link mágico (sem login) e o portal/fila (passo D2). Três
 * saídas: aprovar (um toque), pedir ajustes (comentário obrigatório) e
 * reprovar (motivo obrigatório); fica gravado quem decidiu, por qual canal e
 * para qual versão.
 *
 * Concorrência (no Laravel não havia trava, APROVACAO-307): o post e o
 * pedido pendente são travados (`FOR UPDATE`, nesta ordem — a mesma da
 * edição, que trava o post e depois revoga os links: sem impasse) e a
 * gravação em `approvals` é condicional a `status = 'pending'`. Duas
 * decisões que se cruzam (dois aprovadores, duplo envio, link + portal,
 * "Aprovar todos" + link) gravam uma vez só; a segunda recebe "Este post já
 * foi decidido." ou "Este post não está aguardando decisão." — nunca o texto
 * cru da máquina de estados (Adaptações para a VPS, item 18).
 */

const log = createLogger({ component: 'approvals' });

/** Erro do campo com a mesma frase como mensagem geral (a tela do link a mostra no alerta). */
function fieldError(field: string, message: string): ValidationError {
  return new ValidationError({ [field]: [message] }, message);
}

export interface DecisionInput {
  post: PostRow;
  approval: ApprovalRow;
  decision: ApprovalStatus;
  note: string | null;
  via: DecisionChannel;
  deciderId: number | null;
  deciderName: string | null;
  now: Date;
}

/** Decisão já validada, com post e pedido travados por quem chama. */
export async function applyDecision(
  tx: Transaction,
  ctx: RequestContext,
  input: DecisionInput,
  outbox: MailOutbox,
): Promise<{ post: PostRow; approval: ApprovalRow }> {
  const { post, approval, decision, note, now } = input;
  if (!ApprovalStatus.isDecision(decision)) {
    throw fieldError('decision', APPROVAL_MESSAGES.invalidDecision);
  }
  if (approval.status !== ApprovalStatus.Pending) {
    throw new DomainError(APPROVAL_MESSAGES.alreadyDecided, {
      code: 'approval_already_decided',
      status: 409,
    });
  }
  if (decision !== ApprovalStatus.Approved && note === null) {
    throw fieldError(
      'note',
      decision === ApprovalStatus.Rejected
        ? APPROVAL_MESSAGES.rejectNeedsReason
        : APPROVAL_MESSAGES.changesNeedNote,
    );
  }
  // A tela mostrava a versão X; se o post mudou, a decisão não vale (APROVACAO-037).
  if (approval.postVersion !== post.currentVersion) {
    throw new DomainError(APPROVAL_MESSAGES.versionChanged, {
      code: 'approval_version_changed',
      status: 409,
    });
  }

  const [decided] = await tx
    .update(approvals)
    .set({
      status: decision,
      decidedBy: input.deciderId,
      decidedByName: input.deciderName,
      decidedAt: now,
      decisionNote: note,
      decidedVia: input.via,
    })
    .where(and(eq(approvals.id, approval.id), eq(approvals.status, ApprovalStatus.Pending)))
    .returning();
  if (decided === undefined) {
    throw new DomainError(APPROVAL_MESSAGES.alreadyDecided, {
      code: 'approval_already_decided',
      status: 409,
    });
  }

  // Nota (em qualquer decisão) vira mensagem visível ao cliente (APROVACAO-039).
  if (note !== null) {
    await tx.insert(comments).values({
      clientId: post.clientId,
      commentableType: MorphType.Post,
      commentableId: post.id,
      userId: input.deciderId,
      guestName: input.deciderId === null ? input.deciderName : null,
      body: note,
      isInternal: false,
      postVersion: post.currentVersion,
    });
  }

  if (!PostStatus.canTransitionTo(post.status, postStatusAfterDecision(decision))) {
    throw new DomainError(APPROVAL_MESSAGES.notAwaiting, {
      code: 'approval_not_pending',
      status: 409,
    });
  }
  let updated = await transitionPost(tx, post, postStatusAfterDecision(decision), {
    approvalStatus: decision,
    // Fica registrado QUAL versão foi aprovada (APROVACAO-040).
    approvedVersion:
      decision === ApprovalStatus.Approved ? post.currentVersion : post.approvedVersion,
  });

  if (decision === ApprovalStatus.Approved) {
    updated = await schedulePostAfterApproval(tx, updated, now);
  }

  await auditModelChange(
    {
      model: 'Post',
      event: 'updated',
      subjectId: post.id,
      before: post,
      after: updated,
      // Pelo link mágico não há usuário: a auditoria fica sem causador; quem
      // decidiu fica em `decided_by_name`/`decided_via` (APROVACAO-332).
      causer: ctx,
    },
    tx,
  );

  // Avisa a equipe (gestores e criadores vinculados; APROVACAO-042).
  const client = await clientBasics(post.clientId, tx);
  const team = await decisionTeamOf(post.clientId, tx);
  for (const member of team) {
    await notifyDecision(tx, outbox, {
      member,
      post: updated,
      client: { name: client.name, timezone: client.timezone },
      decision,
      decidedByName: input.deciderName,
      note,
      postVersion: decided.postVersion,
    });
  }
  return { post: updated, approval: decided };
}

/**
 * Publicação automática ao aprovar (APROVACAO-044 a APROVACAO-046): só com
 * `auto_publish_on_approval` ligado; sem data, a data vira agora (no minuto,
 * como toda gravação de `scheduled_at`, POSTS-339) e o post vai para
 * "Agendado" pela máquina de estados. Quem publica é o motor da Fase C
 * (contrato na ARQUITETURA, seção 21: `postScopes.due` pega "Agendado" e
 * "Aprovado" vencidos, com a versão aprovada igual à atual).
 */
export async function schedulePostAfterApproval(
  tx: Transaction,
  post: PostRow,
  now: Date,
): Promise<PostRow> {
  const settings = await settingsOfClient(post.clientId, tx);
  if (settings?.autoPublishOnApproval !== true) {
    return post;
  }
  return transitionPost(tx, post, PostStatus.Scheduled, {
    scheduledAt: post.scheduledAt ?? truncateToMinute(now),
  });
}

// ---------------------------------------------------------------------------
// Link mágico

export interface MagicLinkDecisionResult {
  message: string;
  data: MagicLinkDecisionData;
}

/** Post do formulário, só do cliente do link; de outro cliente ou inexistente → 404 (APROVACAO-098). */
async function lockPostOfClient(
  tx: Transaction,
  postUlid: string,
  clientId: number,
): Promise<PostRow> {
  if (!isUlid(postUlid)) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  const [post] = await tx
    .select()
    .from(posts)
    .where(and(eq(posts.ulid, postUlid), eq(posts.clientId, clientId), isNull(posts.deletedAt)))
    .limit(1)
    .for('update');
  if (post === undefined) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  return post;
}

/** Versão atual do post do link (para o motivo "alterado"), sem travar. */
async function currentVersionOf(postId: number | null): Promise<number | null> {
  if (postId === null) {
    return null;
  }
  const [row] = await getDb()
    .select({ version: posts.currentVersion })
    .from(posts)
    .where(and(eq(posts.id, postId), isNull(posts.deletedAt)))
    .limit(1);
  return row?.version ?? null;
}

async function awaitingCount(tx: Transaction, clientId: number): Promise<number> {
  const [row] = await tx
    .select({ total: count() })
    .from(posts)
    .where(
      and(
        eq(posts.clientId, clientId),
        eq(posts.status, PostStatus.AwaitingClient),
        isNull(posts.deletedAt),
      ),
    );
  return row?.total ?? 0;
}

/**
 * Decisão pelo link mágico (POST `/aprovar/{token}/decidir` do Laravel):
 * sem login e ignorando quem estiver logado (`decided_by` nulo, canal
 * `magic_link`, nome = "Seu nome", senão o destinatário do link, senão
 * "Cliente"; APROVACAO-100). Link indisponível → `MagicLinkUnavailableError`
 * (410) com o motivo, antes de validar o formulário (como o Laravel); link de
 * post único decidindo outro post do cliente → 403 (APROVACAO-099). A
 * decisão conta um uso do link, na mesma transação e só se ainda couber.
 */
export async function decideByMagicLink(
  token: string,
  input: unknown,
  now: Date = new Date(),
): Promise<MagicLinkDecisionResult> {
  const link = await findLinkByToken(token);
  if (link === null) {
    throw new NotFoundError('Este link de aprovação não existe.');
  }
  const reason = magicLinkUnavailableReason(link, await currentVersionOf(link.postId), now);
  if (reason !== null) {
    throw new MagicLinkUnavailableError(reason);
  }
  const data = parseInput(magicLinkDecisionSchema, input);
  const ctx = clientRestrictedContext(link.clientId);
  const outbox = new MailOutbox();

  const result = await withTransaction(async (tx) => {
    const post = await lockPostOfClient(tx, data.postUlid, link.clientId);
    if (link.postId !== null && link.postId !== post.id) {
      throw new ForbiddenError(
        'Este link decide só o post para o qual foi enviado. Abra o link que veio no e-mail daquele post.',
      );
    }
    // Revalida com o link travado: revogado, vencido ou esgotado no meio.
    const locked = await lockLinkById(link.id, tx);
    const lockedReason = magicLinkUnavailableReason(
      locked,
      link.postId === null ? null : post.currentVersion,
      now,
    );
    if (lockedReason !== null) {
      throw new MagicLinkUnavailableError(lockedReason);
    }
    const approval = await findPendingApproval(post.id, post.currentVersion, tx, {
      forUpdate: true,
    });
    if (approval === null) {
      throw fieldError('decision', APPROVAL_MESSAGES.notAwaiting);
    }
    const decided = await applyDecision(
      tx,
      ctx,
      {
        post,
        approval,
        decision: data.decision,
        note: data.note,
        via: DecisionChannel.MagicLink,
        deciderId: null,
        deciderName: data.name ?? locked.recipientName ?? 'Cliente',
        now,
      },
      outbox,
    );
    if (!(await consumeLinkUse(tx, link.id, now))) {
      throw new MagicLinkUnavailableError('exhausted');
    }
    const client = await clientBasics(post.clientId, tx);
    const commentList: MagicLinkComment[] = await visibleComments(tx, post.id, client.timezone);
    return {
      message: decisionSuccessMessage(data.decision),
      data: {
        postUlid: post.ulid,
        decision: data.decision,
        statusLabel: PostStatus.label(decided.post.status),
        comments: commentList,
        ...(link.postId === null ? { remaining: await awaitingCount(tx, post.clientId) } : {}),
      },
    };
  });
  await outbox.flush();
  return result;
}

// ---------------------------------------------------------------------------
// Portal / fila (passo D2)

/**
 * Decisão de quem está logado (portal do cliente e fila da agência, passo
 * D2): `decide` no post (owner, admin e client_admin; 403 para o resto,
 * APROVACAO-088, APROVACAO-095); canal `portal`, com o usuário e o nome dele
 * (APROVACAO-228). Sem pedido pendente da versão atual → "Este post não está
 * aguardando decisão." (APROVACAO-078).
 */
export async function decideFromPortal(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ post: PostRow; approval: ApprovalRow; message: string }> {
  const data = parseInput(portalDecisionSchema, input);
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const post = await findPostByUlid(data.postUlid, tx, { forUpdate: true });
    assertCan(ctx, postPolicy, 'decide', post);
    const approval = await findPendingApproval(post.id, post.currentVersion, tx, {
      forUpdate: true,
    });
    if (approval === null || post.status !== PostStatus.AwaitingClient) {
      throw new DomainError(APPROVAL_MESSAGES.notAwaiting, {
        code: 'approval_not_pending',
        status: 409,
      });
    }
    return applyDecision(
      tx,
      ctx,
      {
        post,
        approval,
        decision: data.decision,
        note: data.note,
        via: DecisionChannel.Portal,
        deciderId: ctx.user?.id ?? null,
        deciderName: ctx.user?.name ?? null,
        now,
      },
      outbox,
    );
  });
  await outbox.flush();
  return { ...result, message: APPROVAL_MESSAGES.decisionRecorded };
}

/**
 * "Aprovar todos" (passo D2, APROVACAO-096, APROVACAO-203): aprova, um por
 * vez (cada um na sua transação), os posts aguardando o cliente que a pessoa
 * alcança e pode decidir, com pedido pendente da versão atual; pula os
 * demais sem erro. Diferença do Laravel: um post que falha no meio (decidido
 * por outro canal no mesmo instante) é pulado, sem interromper os seguintes.
 * `clientUlid` restringe a um cliente (alheio → 403 pela policy).
 */
export async function approveAllPending(
  ctx: RequestContext,
  input: { clientUlid?: string | null } = {},
  now: Date = new Date(),
): Promise<{ approved: number; message: string }> {
  if (!allowsGlobally(ctx, Permission.ApprovalsDecide)) {
    throw new ForbiddenError();
  }
  const db = getDb();
  let clientId: number | null = null;
  if (input.clientUlid) {
    const client = await findClientByUlid(input.clientUlid, db);
    if (
      !can(ctx, postPolicy, 'decide', { clientId: client.id, status: PostStatus.AwaitingClient })
    ) {
      throw new ForbiddenError();
    }
    clientId = client.id;
  }
  const candidates = await db
    .select({ ulid: posts.ulid, clientId: posts.clientId, status: posts.status })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .where(
      and(
        tenantScope(ctx, posts.clientId),
        eq(posts.status, PostStatus.AwaitingClient),
        isNull(posts.deletedAt),
        isNull(clients.deletedAt),
        clientId === null ? undefined : eq(posts.clientId, clientId),
      ),
    )
    .orderBy(asc(posts.scheduledAt), asc(posts.id));

  let approved = 0;
  for (const candidate of candidates) {
    if (!can(ctx, postPolicy, 'decide', candidate)) {
      continue;
    }
    const outbox = new MailOutbox();
    try {
      await withTransaction(async (tx) => {
        const post = await findPostByUlid(candidate.ulid, tx, { forUpdate: true });
        const approval = await findPendingApproval(post.id, post.currentVersion, tx, {
          forUpdate: true,
        });
        if (approval === null || post.status !== PostStatus.AwaitingClient) {
          throw new SkipPost();
        }
        await applyDecision(
          tx,
          ctx,
          {
            post,
            approval,
            decision: ApprovalStatus.Approved,
            note: null,
            via: DecisionChannel.Portal,
            deciderId: ctx.user?.id ?? null,
            deciderName: ctx.user?.name ?? null,
            now,
          },
          outbox,
        );
      });
      await outbox.flush();
      approved += 1;
    } catch (error) {
      if (!(error instanceof SkipPost) && !(error instanceof DomainError)) {
        throw error;
      }
      if (error instanceof DomainError) {
        log.info({ code: error.code }, 'Aprovar todos: post pulado');
      }
    }
  }
  return {
    approved,
    message:
      approved === 0
        ? APPROVAL_MESSAGES.nothingToApprove
        : APPROVAL_MESSAGES.approvedMany(approved),
  };
}

class SkipPost extends Error {}
