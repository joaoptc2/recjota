import 'server-only';
import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import { clientRestrictedContext, type RequestContext } from '@/server/authz/context';
import { Permission } from '@/server/authz/permissions';
import { postPolicy } from '@/server/authz/policies';
import { allowsGlobally, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  approvals,
  clients,
  clientUser,
  comments,
  MorphType,
  posts,
  users,
} from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { createLogger } from '@/server/lib/logger';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { findPostByUlid, type PostRow } from '@/server/modules/posts/records';
import { POST_MESSAGES } from '@/server/modules/posts/rules';
import { transitionPost } from '@/server/modules/posts/transition';
import type { MagicLinkComment, MagicLinkDecisionData } from '@/shared/approvals-view';
import {
  AppModule,
  ApprovalLinkAccess,
  ApprovalRole,
  ApprovalStatus,
  DecisionChannel,
  PostStatus,
  UserType,
} from '@/shared/enums';
import { QUEUE_MESSAGES } from '@/shared/rules/approval-queue';
import { APPROVAL_ROLE_MESSAGES, effectiveApprovalRole } from '@/shared/rules/approval-roles';
import {
  APPROVAL_MESSAGES,
  decisionSuccessMessage,
  magicLinkUnavailableReason,
  postStatusAfterDecision,
} from '@/shared/rules/approvals';
import { truncateToMinute } from '@/shared/rules/datetime';
import { effectiveModules } from '@/shared/rules/modules';
import { teamRoundNote } from '@/shared/rules/video-review';
import {
  approveAllSchema,
  magicLinkDecisionSchema,
  portalDecisionSchema,
} from '@/shared/schemas/approvals';
import { clientConversation } from '../comments-view';
import { consumeLinkUse } from '../links';
import { MagicLinkUnavailableError } from '../magic-link-errors';
import { MailOutbox, notifyDecision } from '../notify';
import { approvalPeopleOf, isEffectiveDecider, personByEmail } from '../people';
import { assertPortalCan } from '../portal-access';
import {
  type ApprovalRow,
  clientBasics,
  decisionTeamOf,
  findLinkByToken,
  findPendingApproval,
  lockLinkById,
  settingsOfClient,
} from '../records';
import { revisionStateOfPost } from '../rounds';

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

  // Avisa a equipe (gestores e criadores vinculados; APROVACAO-042). Revisão de vídeo (trilha V,
  // V-D7): a decisão que devolve a peça além do combinado leva "3ª rodada; o combinado é 2."; a
  // conta é lida aqui, na transação, já com esta decisão gravada. Nunca bloqueia.
  const client = await clientBasics(post.clientId, tx);
  const team = await decisionTeamOf(post.clientId, tx);
  const roundNote =
    decision === ApprovalStatus.Approved
      ? null
      : teamRoundNote((await revisionStateOfPost(tx, updated)).rounds);
  for (const member of team) {
    await notifyDecision(tx, outbox, {
      member,
      post: updated,
      client: { ulid: client.ulid, name: client.name, timezone: client.timezone },
      decision,
      decidedByName: input.deciderName,
      note,
      postVersion: decided.postVersion,
      roundNote,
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

/** Cliente do link arquivado → 404 com o texto da página do link (`/aprovar/not-found.tsx`). */
async function assertClientActive(clientId: number, db: DbOrTx): Promise<void> {
  const client = await clientBasics(clientId, db);
  if (client.deletedAt !== null) {
    throw new NotFoundError(APPROVAL_MESSAGES.magicLinkGone);
  }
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
 * (410) com o motivo, antes de validar o formulário (como o Laravel); cliente
 * arquivado → 404 com o texto da página do link (a tela já respondia 404, e o
 * envio, o lembrete e a reemissão recusam esse cliente); link de
 * post único decidindo outro post do cliente → 403 (APROVACAO-099); link de
 * lote com a versão do cartão diferente da atual (ou sem ela) → 409, nada
 * gravado (o link de post é preso à versão pelo `bound_version`). A
 * decisão conta um uso do link, na mesma transação e só se ainda couber.
 */
export async function decideByMagicLink(
  token: string,
  input: unknown,
  now: Date = new Date(),
): Promise<MagicLinkDecisionResult> {
  const link = await findLinkByToken(token);
  if (link === null) {
    throw new NotFoundError(APPROVAL_MESSAGES.magicLinkGone);
  }
  // Cliente arquivado: a tela do link responde 404 (`brandOf`), e a decisão também.
  await assertClientActive(link.clientId, getDb());
  const reason = magicLinkUnavailableReason(link, await currentVersionOf(link.postId), now);
  if (reason !== null) {
    throw new MagicLinkUnavailableError(reason);
  }
  // Link de revisão ou de acompanhamento não decide (A-D6): 403, nada gravado, nenhum uso gasto.
  if (link.access !== ApprovalLinkAccess.Decide) {
    throw new ForbiddenError(
      link.access === ApprovalLinkAccess.Comment
        ? APPROVAL_ROLE_MESSAGES.linkCommentCannotDecide
        : APPROVAL_ROLE_MESSAGES.linkViewCannotDecide,
    );
  }
  const data = parseInput(magicLinkDecisionSchema, input);
  const ctx = clientRestrictedContext(link.clientId);
  const outbox = new MailOutbox();

  const result = await withTransaction(async (tx) => {
    const post = await lockPostOfClient(tx, data.postUlid, link.clientId);
    // De novo com o post travado: arquivado entre a leitura e a decisão.
    await assertClientActive(link.clientId, tx);
    if (link.postId !== null && link.postId !== post.id) {
      throw new ForbiddenError(
        'Este link decide só o post para o qual foi enviado. Abra o link que veio no e-mail daquele post.',
      );
    }
    // Lote: o link não é preso à versão; a do cartão vem no formulário (que sempre a
    // manda) e tem de ser a atual — a equipe pode ter editado e reenviado o post com a
    // tela do lote aberta (como `decideFromPortal`, B-10). Sem ela, também recusa.
    if (link.postId === null && data.expectedVersion !== post.currentVersion) {
      throw new DomainError(APPROVAL_MESSAGES.batchVersionChanged(post.currentVersion), {
        code: 'approval_version_changed',
        status: 409,
      });
    }
    // O destinatário ainda decide (A.6): papel Decide e, com conta, o módulo Aprovações. As
    // pessoas são lidas com `FOR SHARE` entre o post e o link (A.8: users → client_user →
    // approval_guests): a troca de papel ou de módulos confirmada antes já vale, e a que chega
    // depois espera esta decisão. Quem saiu ou foi rebaixado teve o link revogado (410); o 403
    // cobre a pessoa que perdeu o módulo (o link fica, mas não decide) e os dados importados.
    if (link.recipientEmail !== null) {
      const { people } = await approvalPeopleOf(link.clientId, tx, { forLinks: true });
      const person = personByEmail(people, link.recipientEmail);
      if (person === undefined || !isEffectiveDecider(person)) {
        throw new ForbiddenError(APPROVAL_ROLE_MESSAGES.linkRecipientNoLongerDecides);
      }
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
    const commentList: MagicLinkComment[] = await clientConversation(
      tx,
      decided.post,
      client.timezone,
    );
    return {
      decision: data.decision,
      data: {
        postUlid: post.ulid,
        decision: data.decision,
        statusLabel: PostStatus.label(decided.post.status),
        comments: commentList,
        ...(link.postId === null ? { remaining: await awaitingCount(tx, post.clientId) } : {}),
      },
    };
  });
  // "A equipe já foi avisada" só quando o e-mail entrou na fila (B-14).
  const flushed = await outbox.flush();
  const { decision, ...rest } = result;
  return { ...rest, message: decisionSuccessMessage(decision, flushed.mails.failed === 0) };
}

// ---------------------------------------------------------------------------
// Portal / fila (passo D2)

/** Post de cliente arquivado não é decidido pelas telas (a fila e o portal não o mostram). */
async function assertClientNotArchived(clientId: number, db: DbOrTx): Promise<void> {
  const client = await clientBasics(clientId, db);
  if (client.deletedAt !== null) {
    throw new NotFoundError(
      'O cliente deste post foi arquivado, e os posts dele não recebem mais decisão.',
    );
  }
}

/** A versão que a tela mostrava não é mais a atual (a equipe editou o post depois). */
function assertScreenVersion(post: PostRow, expectedVersion: number | null | undefined): void {
  if (
    expectedVersion !== null &&
    expectedVersion !== undefined &&
    expectedVersion !== post.currentVersion
  ) {
    throw new DomainError(QUEUE_MESSAGES.versionChangedOnScreen(post.currentVersion), {
      code: 'approval_version_changed',
      status: 409,
    });
  }
}

/**
 * Confere de novo, com as travas, que quem está logado ainda decide pelos posts do cliente
 * (ESPEC-FASE-5, A.6 e A.8): o contexto da requisição foi montado antes, e a troca de papel, de
 * módulos ou do papel na aprovação pode ter sido confirmada no meio. Trava `users` (`FOR SHARE`) e,
 * para o usuário do cliente, a linha de `client_user` (`FOR SHARE`), nesta ordem, depois do post:
 * a mesma de `changeUserRole` e de `setUserModules`, sem impasse (40P01). A conta precisa do
 * módulo Aprovações; o usuário do cliente, do papel Decide (`effectiveApprovalRole` com o papel
 * global como teto, o mesmo do contexto). Senão 403 com o que fazer; nada é gravado.
 */
async function assertStillDecides(
  tx: Transaction,
  ctx: RequestContext,
  clientId: number,
): Promise<void> {
  const user = ctx.user;
  if (ctx.system || user === null) {
    return;
  }
  const [account] = await tx
    .select({
      type: users.type,
      role: users.role,
      modules: users.modules,
      isActive: users.isActive,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1)
    .for('share');
  const noLonger = new ForbiddenError(APPROVAL_ROLE_MESSAGES.portalNoLongerDecides);
  if (
    account === undefined ||
    account.role === null ||
    !account.isActive ||
    account.deletedAt !== null ||
    !effectiveModules({
      type: account.type,
      role: account.role,
      modules: account.modules,
    }).includes(AppModule.Aprovacoes)
  ) {
    throw noLonger;
  }
  if (account.type !== UserType.Client) {
    return;
  }
  const [link] = await tx
    .select({ approvalRole: clientUser.approvalRole })
    .from(clientUser)
    .where(and(eq(clientUser.clientId, clientId), eq(clientUser.userId, user.id)))
    .limit(1)
    .for('share');
  const role =
    link === undefined
      ? null
      : effectiveApprovalRole({ accountRole: account.role, approvalRole: link.approvalRole });
  if (role !== ApprovalRole.Decider) {
    throw noLonger;
  }
}

/**
 * Decisão de quem está logado (portal do cliente e fila da agência, passo
 * D2): `decide` no post (owner, admin e client_admin; 403 para o resto,
 * APROVACAO-088, APROVACAO-095); canal `portal`, com o usuário e o nome dele
 * (APROVACAO-228). Sem pedido pendente da versão atual → "Este post não está
 * aguardando decisão." (APROVACAO-078). A versão que a tela mostrava
 * (`expectedVersion`) é conferida com o post travado: no portal não há link
 * preso à versão, e quem abriu a fila antes de a equipe editar e reenviar o
 * post aprovaria a versão nova sem tê-la visto (409, nada gravado). Post de
 * cliente arquivado → 404 (as telas não o mostram; como o reagendar,
 * ARQUITETURA seção 19): para owner e admin, que alcançam todo cliente, pelo
 * `assertClientNotArchived`; para o usuário do cliente, que já não alcança o
 * arquivado, a policy nega e `assertPortalCan` troca o 403 genérico por
 * "Este perfil não está mais ativo…" quando ele tinha vínculo com o cliente.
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
    await assertPortalCan(ctx, 'decide', post, tx);
    await assertClientNotArchived(post.clientId, tx);
    await assertStillDecides(tx, ctx, post.clientId);
    assertScreenVersion(post, data.expectedVersion);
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
  const flushed = await outbox.flush();
  return {
    ...result,
    message:
      flushed.mails.failed === 0
        ? APPROVAL_MESSAGES.decisionRecorded
        : APPROVAL_MESSAGES.decisionRecordedTeamNotNotified,
  };
}

/**
 * "Aprovar todos" (passo D2, APROVACAO-096, APROVACAO-203): aprova, um por
 * vez (cada um na sua transação), os posts aguardando o cliente que a pessoa
 * alcança e pode decidir, com pedido pendente da versão atual; pula os
 * demais sem erro. Diferença do Laravel: um post que falha no meio (decidido
 * por outro canal no mesmo instante) é pulado, sem interromper os seguintes.
 * `clientUlid` restringe a um cliente (alheio → 403 pela policy).
 *
 * `items` (a tela do portal manda): os posts **e as versões** que a lista
 * mostrava. Só esses entram, e cada um só se ainda estiver na mesma versão
 * (conferido com o post travado): um post que a equipe editou e reenviou
 * depois de a lista abrir não é aprovado sem ser visto. Todo post da tela
 * que não foi aprovado entra em `skipped`, e a mensagem diz quantos e por
 * quê: os que mudaram de versão (decidir um por um, vendo a versão nova) e
 * os que já não aguardavam decisão (decididos pelo link no meio, retirados
 * pela equipe, excluídos). Sem `items`, todos os pendentes da versão atual
 * (o contrato do passo D1), e `skipped` conta só quem mudou no meio.
 */
export async function approveAllPending(
  ctx: RequestContext,
  input: { clientUlid?: string | null; items?: unknown } = {},
  now: Date = new Date(),
): Promise<{ approved: number; skipped: number; message: string }> {
  // Área `aprovacoes` (ESPEC-FASE-5, P-D5): quem só tem Fotos não aprova post nenhum por aqui; cada
  // post ainda passa por `postPolicy.decide` (papel "Decide" no cliente, A.6).
  if (!allowsGlobally(ctx, Permission.ApprovalsDecide, AppModule.Aprovacoes)) {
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
  const expected =
    input.items === undefined ? null : parseInput(approveAllSchema, { items: input.items }).items;
  const versions = new Map(expected?.map((item) => [item.postUlid, item.version]));
  if (expected !== null && expected.length === 0) {
    return { approved: 0, skipped: 0, message: APPROVAL_MESSAGES.nothingToApprove };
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
        expected === null ? undefined : inArray(posts.ulid, [...versions.keys()]),
      ),
    )
    .orderBy(sql`${posts.scheduledAt} asc nulls last`, asc(posts.id));

  let approved = 0;
  let skipped = 0;
  // Os avisos de todos os posts saem juntos, no fim (B-14): com o Redis fora do ar, a
  // espera é uma só (~2 s), não uma por post e por pessoa da equipe.
  const outbox = new MailOutbox();
  for (const candidate of candidates) {
    if (!can(ctx, postPolicy, 'decide', candidate)) {
      continue;
    }
    const postOutbox = new MailOutbox();
    try {
      await withTransaction(async (tx) => {
        const post = await findPostByUlid(candidate.ulid, tx, { forUpdate: true });
        // O papel e os módulos de novo, com as travas (A.6): rebaixado no meio, o post é pulado.
        await assertStillDecides(tx, ctx, post.clientId);
        const shown = versions.get(post.ulid);
        if (shown !== undefined && shown !== post.currentVersion) {
          throw new ChangedPost();
        }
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
          postOutbox,
        );
      });
      // Só o que veio de uma transação confirmada entra na caixa do envio final.
      outbox.absorb(postOutbox);
      approved += 1;
    } catch (error) {
      if (error instanceof ChangedPost) {
        skipped += 1;
        continue;
      }
      if (!(error instanceof SkipPost) && !(error instanceof DomainError)) {
        // Erro inesperado: os posts já aprovados (transações confirmadas) avisam a equipe
        // mesmo assim, antes de o erro seguir.
        await outbox.flush();
        throw error;
      }
      if (error instanceof DomainError) {
        log.info({ code: error.code }, 'Aprovar todos: post pulado');
      }
    }
  }
  const flushed = await outbox.flush();
  // Da tela, o que não foi aprovado nem mudou de versão já não aguardava a decisão: saiu da
  // consulta (decidido pelo link antes dela, excluído) ou foi pulado com o post travado.
  const leftOut = expected === null ? 0 : Math.max(0, versions.size - approved - skipped);
  const base =
    approved === 0 ? APPROVAL_MESSAGES.nothingToApprove : APPROVAL_MESSAGES.approvedMany(approved);
  const notes = [
    skipped === 0 ? null : QUEUE_MESSAGES.approveAllSkipped(skipped),
    leftOut === 0 ? null : QUEUE_MESSAGES.approveAllLeftOut(leftOut),
    flushed.mails.failed === 0 ? null : APPROVAL_MESSAGES.approvedManyTeamNotNotified,
  ].filter((note): note is string => note !== null);
  return {
    approved,
    skipped: skipped + leftOut,
    message: [base, ...notes].join(' '),
  };
}

class SkipPost extends Error {}
/** Post da lista mudou de versão desde que a tela abriu (não é aprovado sem ser visto). */
class ChangedPost extends Error {}
