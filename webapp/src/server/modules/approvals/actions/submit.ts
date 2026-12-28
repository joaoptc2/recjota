import 'server-only';
import { eq } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import { approvals, posts } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone } from '@/server/modules/clients/queries';
import { savePostDraftInTransaction } from '@/server/modules/posts/actions/save-post';
import { assertPostReadyForApproval } from '@/server/modules/posts/approval-readiness';
import { findPostByUlid, lockPostById, type PostRow } from '@/server/modules/posts/records';
import { transitionPost } from '@/server/modules/posts/transition';
import type { IssuedLink } from '@/shared/approvals-view';
import { ApprovalLinkAccess, ApprovalStatus, PostStatus } from '@/shared/enums';
import { linkAccessFor } from '@/shared/rules/approval-roles';
import {
  APPROVAL_MESSAGES,
  approvalDueAt,
  approvalRoute,
  deadlineHoursOf,
} from '@/shared/rules/approvals';
import { composerSubmitSchema, submitApprovalSchema } from '@/shared/schemas/approvals';
import { issuePostLink, toIssuedLink } from '../links';
import {
  type FlushResult,
  MailOutbox,
  notifyApprovalRequested,
  notifyFollowUp,
  notifyReviewRequested,
} from '../notify';
import { approvalPeopleOf, emailRecipients, isEffectiveDecider } from '../people';
import { type ApprovalRow, clientBasics, findPendingApproval, settingsOfClient } from '../records';

/**
 * Envio para aprovação (`PostComposer::sendForApproval`, `RequestApproval`,
 * `SendApprovalRequest`): o mesmo caminho para o composer, a página do post
 * e, no passo D2, a fila. Regras e diferenças do Laravel (ARQUITETURA,
 * seção 21):
 *
 * - quem envia precisa de `approvals.request` no cliente (o criador não
 *   envia; no Laravel o composer não conferia, POSTS-225, APROVACAO-200) e a
 *   lista "Resolva antes de enviar para aprovação" é recalculada no servidor
 *   a partir do que está gravado (a fila do Laravel não conferia,
 *   APROVACAO-338) — contrato de `approval-readiness.ts`;
 * - o destino sai de `approvalRoute` (revisão interna × cliente), igual em
 *   todos os canais; origem sem caminho é recusada com o que fazer, nunca
 *   erro 500 (APROVACAO-209, APROVACAO-323, POSTS-224);
 * - o post fica travado (`FOR UPDATE`) do começo ao fim: dois envios
 *   simultâneos não abrem dois pedidos (o índice único parcial
 *   `approvals_pending_post_version_unique` é a última barreira) e não
 *   mandam dois lotes de e-mails; a versão e a situação que estavam na tela
 *   são conferidas (clique repetido, tela antiga → 409 com explicação);
 * - pedido pendente da mesma versão é reaproveitado (APROVACAO-018) e ganha
 *   links novos (reenvio, APROVACAO-024); se o prazo dele já venceu, o prazo
 *   é renovado e o lembrete volta a valer (no Laravel o e-mail novo dizia
 *   uma data passada e o lembrete nunca saía, APROVACAO-287);
 * - os e-mails saem depois do commit; as linhas em `notifications` vão na
 *   transação.
 */

export interface SubmitResult {
  outcome: 'internal_review' | 'client';
  post: PostRow;
  approval: ApprovalRow | null;
  /** O pedido nasceu agora (senão, reenvio do pendente). */
  approvalCreated: boolean;
  /** Links emitidos agora (o token em claro só existe aqui). */
  links: IssuedLink[];
  /**
   * Quantos e-mails "Aprovação pendente" entraram na fila (contados no `flush`, depois do
   * commit; dentro da transação, quantos aprovadores receberão).
   */
  emails: number;
  /**
   * Quantos não entraram (Redis fora do ar, B-14): o pedido e os links valem, mas o
   * aprovador não recebeu o e-mail — a tela diz isso em vez de "a caminho".
   */
  emailsFailed: number;
  /**
   * Nenhum link para decidir saiu por e-mail: o cliente não tem decisor que receba e-mail (com
   * conta, também com o módulo Aprovações). Com as colunas novas nulas, é "sem `client_admin`
   * ativo do tipo cliente", como antes (ESPEC-FASE-5, A-D7).
   */
  withoutApprover: boolean;
}

export interface SubmitOptions {
  now: Date;
  outbox: MailOutbox;
  /**
   * Sem aprovador, emite um link sem destinatário para a agência mandar à
   * mão (APROVACAO-023). O composer passa `false`: ele leva à página do post,
   * onde "Gerar link" emite e mostra o link (no Laravel o link do composer se
   * perdia, APROVACAO-198).
   */
  issueAnonymousLink: boolean;
  /** O acesso do link avulso ("Gerar link" pergunta, A-D6); sem ele, para decidir. */
  anonymousAccess?: ApprovalLinkAccess;
}

/**
 * Confere a versão e a situação que estavam na tela (clique repetido, outra aba, outra pessoa,
 * ou esta mesma aba que editou o post e voltou pelo histórico). A frase não culpa ninguém
 * (`APPROVAL_MESSAGES.screenVersionChanged`, como a do composer, VS-03).
 */
export function assertSameAsScreen(
  post: PostRow,
  expected: { version?: number | null; status?: string | null },
): void {
  if (expected.version !== null && expected.version !== undefined) {
    if (post.currentVersion !== expected.version) {
      throw new DomainError(APPROVAL_MESSAGES.screenVersionChanged(post.currentVersion), {
        code: 'post_version_conflict',
        status: 409,
      });
    }
  }
  if (expected.status !== null && expected.status !== undefined && expected.status !== '') {
    if (post.status !== expected.status) {
      throw new DomainError(APPROVAL_MESSAGES.statusChanged(PostStatus.label(post.status)), {
        code: 'post_status_conflict',
        status: 409,
      });
    }
  }
}

/** Post de cliente arquivado não vai para aprovação (as telas não o mostram). */
async function activeClientOf(tx: Transaction, post: PostRow) {
  const client = await clientBasics(post.clientId, tx);
  if (client.deletedAt !== null) {
    throw new NotFoundError(
      'O cliente deste post foi arquivado, e os posts dele não vão mais para aprovação.',
    );
  }
  return client;
}

/**
 * O envio com o post já travado por quem chama (dentro da transação).
 * Devolve o resultado; os e-mails ficam na `outbox` para depois do commit.
 */
export async function submitLockedPost(
  tx: Transaction,
  ctx: RequestContext,
  locked: PostRow,
  options: SubmitOptions,
): Promise<SubmitResult> {
  const { now, outbox } = options;
  await assertPostReadyForApproval(ctx, locked, tx, now);
  const client = await activeClientOf(tx, locked);
  const settings = await settingsOfClient(locked.clientId, tx);
  const route = approvalRoute(locked.status, settings?.internalReviewRequired === true);
  if (route.kind === 'refused') {
    throw new DomainError(route.message, { code: 'approval_not_sendable', status: 409 });
  }

  const before = locked;
  let post = locked;
  const result: SubmitResult = {
    outcome: route.kind,
    post,
    approval: null,
    approvalCreated: false,
    links: [],
    emails: 0,
    emailsFailed: 0,
    withoutApprover: false,
  };

  if (route.kind === 'internal_review') {
    // Revisão interna: nenhum pedido, nenhum e-mail; `approval_status` fica
    // como estava (APROVACAO-049, APROVACAO-337, POSTS-206).
    for (const status of route.via) {
      post = await transitionPost(tx, post, status);
    }
    await auditModelChange(
      { model: 'Post', event: 'updated', subjectId: post.id, before, after: post, causer: ctx },
      tx,
    );
    return { ...result, post };
  }

  const deadlineHours = deadlineHoursOf(settings);
  let approval = await findPendingApproval(post.id, post.currentVersion, tx, { forUpdate: true });
  if (approval !== null) {
    // Reenvio da mesma versão: nada muda no post (APROVACAO-018, APROVACAO-024).
    if (approval.dueAt !== null && approval.dueAt.getTime() < now.getTime()) {
      const [renewed] = await tx
        .update(approvals)
        .set({ dueAt: approvalDueAt(now, deadlineHours), remindedAt: null })
        .where(eq(approvals.id, approval.id))
        .returning();
      approval = renewed ?? approval;
    }
  } else {
    // Abre o pedido da versão atual (APROVACAO-019, APROVACAO-020).
    const steps = route.via;
    for (const [index, status] of steps.entries()) {
      post = await transitionPost(
        tx,
        post,
        status,
        index === steps.length - 1 ? { approvalStatus: ApprovalStatus.Pending } : {},
      );
    }
    if (steps.length === 0 && post.approvalStatus !== ApprovalStatus.Pending) {
      const [updated] = await tx
        .update(posts)
        .set({ approvalStatus: ApprovalStatus.Pending })
        .where(eq(posts.id, post.id))
        .returning();
      post = updated ?? post;
    }
    const [created] = await tx
      .insert(approvals)
      .values({
        clientId: post.clientId,
        postId: post.id,
        postVersion: post.currentVersion,
        requestedBy: ctx.user?.id ?? null,
        requestedAt: now,
        dueAt: approvalDueAt(now, deadlineHours),
        status: ApprovalStatus.Pending,
      })
      .returning();
    if (created === undefined) {
      throw new DomainError('Não foi possível abrir o pedido de aprovação agora. Tente de novo.');
    }
    approval = created;
    result.approvalCreated = true;
    await auditModelChange(
      { model: 'Post', event: 'updated', subjectId: post.id, before, after: post, causer: ctx },
      tx,
    );
  }

  if (post === locked) {
    // Reenvio da mesma versão (ou pedido aberto para um post que já aguardava o cliente):
    // nenhuma coluna do post muda, mas a linha é gravada para o `lock_version` subir. Um
    // composer aberto antes do envio recebe 409 em vez de criar a versão seguinte e tornar
    // obsoletos os links que saem agora (B-08; ARQUITETURA §18).
    const [touched] = await tx
      .update(posts)
      .set({ updatedAt: now })
      .where(eq(posts.id, post.id))
      .returning();
    post = touched ?? post;
  }

  // Um link por pessoa da aprovação que recebe e-mail, com o e-mail dela e o acesso do papel
  // (APROVACAO-021, APROVACAO-022; ESPEC-FASE-5, A-D4 e A-D6): Decide recebe "Aprovação
  // pendente" com o link para decidir (e o push, se tem conta), Revisa o e-mail "revise" com o
  // link para comentar e Acompanha o "acompanhe" com o link só para ver. Com conta, só com o
  // módulo Aprovações (A.6). Travadas FOR SHARE na ordem global (users → client_user →
  // approval_guests, A.8).
  const timeZone = displayTimezone(client.timezone);
  const linkContext = { clientName: client.name, scheduledAt: post.scheduledAt, timeZone };
  const mailClient = { ulid: client.ulid, name: client.name, timezone: timeZone };
  const { people } = await approvalPeopleOf(post.clientId, tx, { forLinks: true });
  const recipients = emailRecipients(people);
  for (const person of recipients) {
    const access = linkAccessFor(person.role);
    const issued = await issuePostLink(tx, {
      post,
      recipient: { email: person.email, name: person.name },
      createdBy: ctx.user?.id ?? null,
      deadlineHours,
      now,
      access,
    });
    const recipient = { id: person.userId, name: person.name, email: person.email };
    if (access === ApprovalLinkAccess.Decide) {
      await notifyApprovalRequested(tx, outbox, {
        approver: recipient,
        post,
        client: mailClient,
        dueAt: approval.dueAt,
        url: issued.url,
        linkExpiresAt: issued.link.expiresAt,
      });
    } else if (access === ApprovalLinkAccess.Comment) {
      notifyReviewRequested(outbox, {
        recipient,
        post,
        client: mailClient,
        dueAt: approval.dueAt,
        url: issued.url,
        linkExpiresAt: issued.link.expiresAt,
      });
    } else {
      notifyFollowUp(outbox, {
        recipient,
        post,
        client: mailClient,
        url: issued.url,
        linkExpiresAt: issued.link.expiresAt,
      });
    }
    result.links.push(toIssuedLink(issued, linkContext));
  }
  result.emails = recipients.length;
  // "Sem decisor" (A-D7): nenhum link para decidir saiu por e-mail.
  result.withoutApprover = !recipients.some(isEffectiveDecider);
  if (result.withoutApprover && options.issueAnonymousLink) {
    // "Ficar em silêncio seria o pior desfecho" (APROVACAO-023): o link avulso, com o acesso
    // escolhido em "Gerar link" (A-D6; padrão: para decidir).
    const issued = await issuePostLink(tx, {
      post,
      recipient: null,
      createdBy: ctx.user?.id ?? null,
      deadlineHours,
      now,
      access: options.anonymousAccess ?? ApprovalLinkAccess.Decide,
    });
    result.links.push(toIssuedLink(issued, linkContext));
  }
  return { ...result, post, approval };
}

/**
 * "Enviar para aprovação" pela página do post (e pela fila no passo D2):
 * `postUlid`, mais a versão e a situação que estavam na tela.
 */
export async function submitPostForApproval(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<SubmitResult> {
  const data = parseInput(submitApprovalSchema, input);
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const post = await findPostByUlid(data.postUlid, tx, { forUpdate: true });
    assertCan(ctx, postPolicy, 'view', post);
    assertSameAsScreen(post, { version: data.expectedVersion, status: data.expectedStatus });
    return submitLockedPost(tx, ctx, post, {
      now,
      outbox,
      issueAnonymousLink: true,
      anonymousAccess: data.anonymousAccess,
    });
  });
  return withMailResult(result, await outbox.flush());
}

/** O resultado com a contagem real dos e-mails que entraram na fila (B-14). */
function withMailResult<T extends SubmitResult>(result: T, flushed: FlushResult): T {
  return { ...result, emails: flushed.mails.queued, emailsFailed: flushed.mails.failed };
}

export interface ComposerSubmitResult extends SubmitResult {
  /** O post nasceu neste envio (composer novo). */
  created: boolean;
}

/**
 * "Enviar para aprovação" no composer: salva o que está no formulário e
 * envia **na mesma transação** (contrato de `approval-readiness.ts`: salvar,
 * travar, conferir bloqueios no servidor, abrir o pedido). Recusado o envio
 * (bloqueios, papel, situação), nada é gravado — como no Laravel, que
 * conferia os bloqueios antes de salvar (APROVACAO-048). `expectedStatus` é
 * a situação que o composer mostrava: um segundo clique (ou o envio de uma
 * aba antiga) depois que o post já foi enviado recebe 409, sem reenviar.
 */
export async function saveAndSubmitForApproval(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<ComposerSubmitResult> {
  const { expectedStatus, ...data } = parseInput(composerSubmitSchema, input);
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    if (data.postUlid !== null) {
      const current = await findPostByUlid(data.postUlid, tx, { forUpdate: true });
      assertCan(ctx, postPolicy, 'requestApproval', current);
      assertSameAsScreen(current, { status: expectedStatus });
      // As pessoas da aprovação (FOR SHARE, users → client_user → approval_guests) antes do
      // salvamento, que revoga os links da versão anterior: a ordem de "Remover acesso" e da
      // troca de papel (pessoa → links). Lidas só no envio, o composer segurava esses links e
      // esperava o vínculo enquanto a remoção segurava o vínculo e esperava os links (40P01).
      await approvalPeopleOf(current.clientId, tx, { forLinks: true });
    }
    const saved = await savePostDraftInTransaction(tx, ctx, data, { mode: 'save' });
    const locked = await lockPostById(saved.post.id, tx);
    const submitted = await submitLockedPost(tx, ctx, locked, {
      now,
      outbox,
      issueAnonymousLink: false,
    });
    return { ...submitted, created: saved.created };
  });
  return withMailResult(result, await outbox.flush());
}
