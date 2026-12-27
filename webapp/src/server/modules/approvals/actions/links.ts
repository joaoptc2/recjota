import 'server-only';
import { and, eq, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { approvalLinkPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, type Transaction, withTransaction } from '@/server/db/client';
import { approvalLinks } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone } from '@/server/modules/clients/queries';
import { findPostByUlid, lockPostById, type PostRow } from '@/server/modules/posts/records';
import type { IssuedLink } from '@/shared/approvals-view';
import { ApprovalLinkAccess, PostStatus } from '@/shared/enums';
import { APPROVAL_ROLE_MESSAGES, linkAccessFor } from '@/shared/rules/approval-roles';
import { APPROVAL_MESSAGES, deadlineHoursOf } from '@/shared/rules/approvals';
import { approvalLinkRefSchema, personLinkSchema } from '@/shared/schemas/approvals';
import { issueBatchLink, issuePostLink, toIssuedLink } from '../links';
import {
  MailOutbox,
  notifyApprovalRequested,
  notifyFollowUp,
  notifyReviewRequested,
} from '../notify';
import { type ApprovalPerson, approvalPeopleOf, personByEmail } from '../people';
import {
  type ApprovalLinkRow,
  clientBasics,
  findLinkByUlid,
  findPendingApproval,
  lockLinkById,
  settingsOfClient,
} from '../records';
import { assertSameAsScreen } from './submit';

/**
 * Gestão dos links emitidos (no Laravel, a policy `revoke` existia sem tela
 * nem ação, APROVACAO-034): revogar e reemitir, com `approvals.request` no
 * cliente do link (ApprovalLinkPolicy, APROVACAO-092). Link de cliente
 * alheio → 403 pela policy; inexistente ou malformado → 404.
 */

export async function revokeApprovalLink(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ revoked: boolean; message: string }> {
  const data = parseInput(approvalLinkRefSchema, input);
  return withTransaction(async (tx) => {
    const link = await findLinkByUlid(data.linkUlid, tx, { forUpdate: true });
    assertCan(ctx, approvalLinkPolicy, 'revoke', link);
    if (link.revokedAt !== null) {
      return { revoked: false, message: APPROVAL_MESSAGES.linkAlreadyRevoked };
    }
    await tx.update(approvalLinks).set({ revokedAt: now }).where(eq(approvalLinks.id, link.id));
    return { revoked: true, message: APPROVAL_MESSAGES.linkRevoked };
  });
}

/**
 * Reemite o link para o mesmo destinatário: para quem perdeu o e-mail,
 * recebeu um link vencido ou teve o link encaminhado por engano. O link
 * reemitido **e todos os outros que ainda valem para o mesmo destinatário**
 * (mesmo post e versão atual; no lote, mesmo cliente) são revogados antes de
 * o novo sair (`revokeRecipientLinks`): reemitir pela linha de um link já
 * revogado, ou duas reemissões simultâneas do mesmo link (duas abas), deixam
 * um link válido só, e o texto "os links anteriores desta pessoa deixaram de
 * valer" é verdadeiro. Link só com nome, sem e-mail (dado importado do
 * Laravel): a pessoa é o nome; o grupo é o dos links sem e-mail com o mesmo
 * nome, e o link novo leva o mesmo nome (LT-01). Sem destinatário (link
 * avulso), o grupo é o dos links avulsos do post (ou do lote no cliente), e
 * o link novo sai avulso. Trava o post e só então o link (a ordem da decisão;
 * ARQUITETURA, seção 21) e confere tudo de novo com as travas: uma decisão
 * que chegou antes já está gravada e a reemissão recebe 409, sem impasse; a
 * segunda reemissão simultânea espera a primeira no post e revoga o link que
 * ela emitiu. No lote (sem post), uma trava consultiva por cliente faz o
 * mesmo papel. Link de post exige pedido pendente da versão atual; o e-mail
 * "Aprovação pendente" sai de novo para o destinatário, aprovador ativo do
 * cliente. Link com e-mail de quem **não é mais aprovador** ("Remover acesso",
 * "Mudar papel") é recusado com 409, sem gravar nada (VS-02): quem perde o
 * acesso perde o link (B-01), e um link novo na tela, para copiar ou mandar
 * por WhatsApp, devolveria a essa pessoa o poder de decidir o post. A tela
 * nem oferece o botão nessa linha (`toLinkRows`); a recusa cobre a remoção
 * que chega entre a tela e o clique. Link sem e-mail (avulso, ou só com nome)
 * segue sem depender de aprovador.
 */
export async function reissueApprovalLink(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ link: IssuedLink; emailed: boolean; emailFailed: boolean; batch: boolean }> {
  const data = parseInput(approvalLinkRefSchema, input);
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const found = await findLinkByUlid(data.linkUlid, tx);
    assertCan(ctx, approvalLinkPolicy, 'update', found);
    // Ordem das travas do módulo, a mesma da decisão: post → link → pedido.
    // Travar o link antes do post fazia impasse com a decisão pelo mesmo link.
    // A trava do post também enfileira duas reemissões do mesmo destinatário.
    // O lote não tem post: a trava consultiva por cliente vem antes do link
    // (depois dele, duas reemissões de links diferentes da mesma pessoa
    // travariam cada uma o seu link e esperariam o da outra na revogação).
    if (found.postId === null) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`approval-batch-links:${found.clientId}`}, 0))`,
      );
    }
    const lockedPost = found.postId === null ? null : await lockPostById(found.postId, tx);
    // Os aprovadores (FOR SHARE no vínculo e no usuário) antes do link: é a
    // ordem de "Remover acesso", "Mudar papel" e da desativação (vínculo ou
    // usuário → links do e-mail). Lidos depois do link, a reemissão segurava
    // o link e esperava o vínculo enquanto a remoção segurava o vínculo e
    // esperava o link (impasse, 40P01). O destinatário do link não muda, então
    // o da leitura sem trava basta para decidir se há a quem procurar.
    const { people } =
      found.recipientEmail === null
        ? { people: [] }
        : await approvalPeopleOf(found.clientId, tx, { forLinks: true });
    const old = await lockLinkById(found.id, tx);
    const client = await clientBasics(old.clientId, tx);
    if (client.deletedAt !== null) {
      throw new NotFoundError(APPROVAL_MESSAGES.linkNotFound);
    }
    const settings = await settingsOfClient(old.clientId, tx);
    const deadlineHours = deadlineHoursOf(settings);
    const timeZone = displayTimezone(client.timezone);
    // O link novo vai para o mesmo destinatário. Só com nome (sem e-mail, dado importado do
    // Laravel), o nome fica: era perdido, o link novo saía avulso e o retorno falava dos links
    // avulsos do post, que continuavam valendo (LT-01).
    const recipient =
      old.recipientEmail !== null
        ? { email: old.recipientEmail, name: old.recipientName ?? old.recipientEmail }
        : old.recipientName !== null
          ? { email: null, name: old.recipientName }
          : null;

    // As pessoas lidas com FOR SHARE: a remoção confirmada antes já não a mostra, e a que chega
    // depois espera esta transação (e revoga o link novo junto). Com e-mail, a pessoa tem de
    // continuar entre as pessoas da aprovação (VS-02) e, com conta, ter o módulo Aprovações
    // (A.6 item 5); o link novo sai com o acesso do papel **atual** (FA.4). Sem e-mail (avulso
    // ou só com nome), fica o acesso do link de antes.
    const person =
      old.recipientEmail === null ? undefined : personByEmail(people, old.recipientEmail);
    if (old.recipientEmail !== null && person !== undefined && !person.hasApprovalsModule) {
      throw new DomainError(APPROVAL_ROLE_MESSAGES.noModuleForLink(person.name), {
        code: 'recipient_without_module',
        status: 409,
      });
    }
    const stillApproves = old.recipientEmail === null || person !== undefined;
    const access = person === undefined ? old.access : linkAccessFor(person.role);

    if (old.postId === null) {
      if (!stillApproves) {
        throw new DomainError(APPROVAL_MESSAGES.linkReissueNotApproverBatch, {
          code: 'recipient_not_approver',
          status: 409,
        });
      }
      await revokeRecipientLinks(
        tx,
        old,
        and(eq(approvalLinks.clientId, old.clientId), isNull(approvalLinks.postId)),
        now,
      );
      const issued = await issueBatchLink(tx, {
        clientId: old.clientId,
        recipient,
        createdBy: ctx.user?.id ?? null,
        deadlineHours,
        now,
        access,
      });
      return {
        link: toIssuedLink(issued, { clientName: client.name, scheduledAt: null, timeZone }),
        emailed: false,
        batch: true,
      };
    }

    const post = lockedPost;
    if (post === null || post.deletedAt !== null) {
      throw new NotFoundError(APPROVAL_MESSAGES.linkNotFound);
    }
    const approval = await findPendingApproval(post.id, post.currentVersion, tx);
    if (approval === null) {
      throw new DomainError(
        `${APPROVAL_MESSAGES.notAwaiting} Envie o post para aprovação de novo para gerar links.`,
        { code: 'approval_not_pending', status: 409 },
      );
    }
    if (!stillApproves) {
      throw new DomainError(APPROVAL_MESSAGES.linkReissueNotApprover, {
        code: 'recipient_not_approver',
        status: 409,
      });
    }
    await revokeRecipientLinks(
      tx,
      old,
      and(eq(approvalLinks.postId, post.id), eq(approvalLinks.boundVersion, post.currentVersion)),
      now,
    );
    const issued = await issuePostLink(tx, {
      post,
      recipient,
      createdBy: ctx.user?.id ?? null,
      deadlineHours,
      now,
      access,
    });
    // O e-mail sai de novo só para quem recebe e-mail (A-D10); para o resto, o link fica na tela.
    const emailed = person?.receivesEmail
      ? await notifyPersonLink(tx, outbox, person, {
          post,
          client: { ulid: client.ulid, name: client.name, timezone: timeZone },
          dueAt: approval.dueAt,
          url: issued.url,
          linkExpiresAt: issued.link.expiresAt,
        })
      : false;
    return {
      link: toIssuedLink(issued, {
        clientName: client.name,
        scheduledAt: post.scheduledAt,
        timeZone,
      }),
      emailed,
      batch: false,
    };
  });
  // O e-mail que não entrou na fila (Redis fora do ar, B-14) não conta como enviado.
  const flushed = await outbox.flush();
  const emailFailed = flushed.mails.failed > 0;
  return { ...result, emailed: result.emailed && !emailFailed, emailFailed };
}

/**
 * O e-mail do link de uma pessoa, pelo papel (A-D4): "Aprovação pendente" para quem decide,
 * "revise" para quem revisa, "acompanhe" para quem acompanha. Devolve `true` (houve e-mail).
 */
async function notifyPersonLink(
  tx: Transaction,
  outbox: MailOutbox,
  person: ApprovalPerson,
  input: {
    post: PostRow;
    client: { ulid: string; name: string; timezone: string };
    dueAt: Date | null;
    url: string;
    linkExpiresAt: Date;
  },
): Promise<boolean> {
  const recipient = { id: person.userId, name: person.name, email: person.email };
  const access = linkAccessFor(person.role);
  if (access === ApprovalLinkAccess.Decide) {
    await notifyApprovalRequested(tx, outbox, { approver: recipient, ...input });
  } else if (access === ApprovalLinkAccess.Comment) {
    notifyReviewRequested(outbox, { recipient, ...input });
  } else {
    notifyFollowUp(outbox, {
      recipient,
      post: input.post,
      client: input.client,
      url: input.url,
      linkExpiresAt: input.linkExpiresAt,
    });
  }
  return true;
}

/**
 * "Gerar link para {pessoa}" na página do post (ESPEC-FASE-5, A-D10): o link pessoal de uma
 * pessoa da aprovação (com ou sem conta), com o acesso do papel atual dela, para a agência copiar
 * ou mandar por WhatsApp — o caminho do decisor que não recebe e-mail. Usa as regras da
 * reemissão: `approvals.request` no cliente (ApprovalLinkPolicy), post travado (`FOR UPDATE`)
 * antes das pessoas (`FOR SHARE`, users → client_user → approval_guests) e dos links (A.8),
 * pedido pendente da versão atual (senão 409), a versão da tela conferida (409), os links
 * anteriores da pessoa para esta versão revogados. Pessoa que saiu → 409; com conta e sem o
 * módulo Aprovações → 409 "… não tem o módulo Aprovações …" (A.6 item 5). Recebe e-mail → o e-mail
 * do papel sai de novo.
 */
export async function issuePersonApprovalLink(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ link: IssuedLink; emailed: boolean; emailFailed: boolean; personName: string }> {
  const data = parseInput(personLinkSchema, input);
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const post = await findPostByUlid(data.postUlid, tx, { forUpdate: true });
    assertCan(ctx, approvalLinkPolicy, 'update', post);
    const client = await clientBasics(post.clientId, tx);
    if (client.deletedAt !== null || post.deletedAt !== null) {
      throw new NotFoundError(APPROVAL_MESSAGES.linkNotFound);
    }
    assertSameAsScreen(post, { version: data.expectedVersion });
    const { people } = await approvalPeopleOf(post.clientId, tx, { forLinks: true });
    const person = people.find((candidate) => candidate.ulid === data.personUlid);
    if (person === undefined) {
      throw new DomainError(APPROVAL_ROLE_MESSAGES.personNotFound, {
        code: 'person_not_found',
        status: 409,
      });
    }
    if (!person.hasApprovalsModule) {
      throw new DomainError(APPROVAL_ROLE_MESSAGES.noModuleForLink(person.name), {
        code: 'recipient_without_module',
        status: 409,
      });
    }
    const approval = await findPendingApproval(post.id, post.currentVersion, tx);
    if (approval === null || post.status !== PostStatus.AwaitingClient) {
      throw new DomainError(APPROVAL_ROLE_MESSAGES.personLinkNeedsPending, {
        code: 'approval_not_pending',
        status: 409,
      });
    }
    await tx
      .update(approvalLinks)
      .set({ revokedAt: now })
      .where(
        and(
          eq(approvalLinks.postId, post.id),
          eq(approvalLinks.boundVersion, post.currentVersion),
          isNull(approvalLinks.revokedAt),
          sql`lower(${approvalLinks.recipientEmail}) = lower(${person.email})`,
        ),
      );
    const settings = await settingsOfClient(post.clientId, tx);
    const timeZone = displayTimezone(client.timezone);
    const issued = await issuePostLink(tx, {
      post,
      recipient: { email: person.email, name: person.name },
      createdBy: ctx.user?.id ?? null,
      deadlineHours: deadlineHoursOf(settings),
      now,
      access: linkAccessFor(person.role),
    });
    const emailed = person.receivesEmail
      ? await notifyPersonLink(tx, outbox, person, {
          post,
          client: { ulid: client.ulid, name: client.name, timezone: timeZone },
          dueAt: approval.dueAt,
          url: issued.url,
          linkExpiresAt: issued.link.expiresAt,
        })
      : false;
    return {
      link: toIssuedLink(issued, {
        clientName: client.name,
        scheduledAt: post.scheduledAt,
        timeZone,
      }),
      emailed,
      personName: person.name,
    };
  });
  const flushed = await outbox.flush();
  const emailFailed = flushed.mails.failed > 0;
  return { ...result, emailed: result.emailed && !emailFailed, emailFailed };
}

/**
 * Revoga o link reemitido e os outros que ainda valem para o mesmo
 * destinatário dentro de `scope` (post + versão atual, ou o lote do
 * cliente): e-mail igual sem diferenciar maiúsculas; sem e-mail, o mesmo
 * nome, exato, entre os links sem e-mail (a reemissão copia o nome tal como
 * está, então o link de uma reemissão anterior cai junto; nome não identifica
 * ninguém com certeza, então nada além do texto igual: nem o link com e-mail
 * de quem tem o mesmo nome, nem "ana" por "Ana"); sem nome nem e-mail, os
 * links avulsos. Roda com o post (ou a trava do lote)
 * já travado; o `UPDATE` relê as linhas confirmadas, então a reemissão que
 * esperou outra na trava revoga o link que a primeira acabou de emitir.
 */
async function revokeRecipientLinks(
  tx: DbOrTx,
  old: ApprovalLinkRow,
  scope: SQL | undefined,
  now: Date,
): Promise<void> {
  const sameRecipient =
    old.recipientEmail !== null
      ? sql`lower(${approvalLinks.recipientEmail}) = lower(${old.recipientEmail})`
      : and(
          isNull(approvalLinks.recipientEmail),
          old.recipientName === null
            ? isNull(approvalLinks.recipientName)
            : eq(approvalLinks.recipientName, old.recipientName),
        );
  await tx
    .update(approvalLinks)
    .set({ revokedAt: now })
    .where(
      and(
        isNull(approvalLinks.revokedAt),
        or(eq(approvalLinks.id, old.id), and(scope, sameRecipient)),
      ),
    );
}
