import 'server-only';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { auditWebappChange } from '@/server/audit/webapp';
import type { RequestContext } from '@/server/authz/context';
import { approvalGuestPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import { approvalGuests, clientUser, MorphType, users } from '@/server/db/schema';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { ApprovalRole, type RoleName, UserType } from '@/shared/enums';
import {
  APPROVAL_ROLE_MESSAGES,
  effectiveApprovalEmails,
  effectiveApprovalRole,
  roleFitsAccount,
} from '@/shared/rules/approval-roles';
import {
  approvalGuestRefSchema,
  approvalGuestSchema,
  memberApprovalRoleSchema,
} from '@/shared/schemas/approvals';
import { revokeValidLinksOfEmail } from '../links';
import { APPROVAL_ROLE_CHANGED_EVENT } from '../people';

/**
 * Casos de uso de "Pessoas da aprovação" (ESPEC-FASE-5, A-D1 a A-D10, FA.4; trilha A1). Quem
 * configura é só a agência, com `clients.manage_team` na área `clientes` no cliente
 * (`approvalGuestPolicy`): o cliente nunca muda quem decide.
 *
 * Travas (A.8): quem muda uma pessoa trava a linha dela `FOR UPDATE` (a conta: `users` `FOR SHARE`
 * e depois `client_user` `FOR UPDATE`, a ordem de `changeUserRole`) e revoga os links do e-mail na
 * mesma transação. O envio, a reemissão e a decisão pelo link leem as pessoas com `FOR SHARE`:
 * quem chega antes termina (e o link que emitiu cai junto na revogação); quem chega depois já lê o
 * papel novo.
 */

const ROLE_RANK: Readonly<Record<ApprovalRole, number>> = Object.freeze({
  follower: 0,
  reviewer: 1,
  decider: 2,
});

/** O papel caiu (Decide → Revisa/Acompanha, Revisa → Acompanha): os links da pessoa caem (A-D9). */
function narrowed(before: ApprovalRole | null, after: ApprovalRole | null): boolean {
  if (before === null) {
    return false;
  }
  return after === null || ROLE_RANK[after] < ROLE_RANK[before];
}

function roleLabel(role: ApprovalRole): string {
  return ApprovalRole.label(role);
}

export interface PeopleActionResult {
  message: string;
  /** Links que deixaram de valer nesta mudança. */
  revoked: number;
}

/**
 * Papel na aprovação e "recebe e-mail" de uma pessoa **com conta** no cliente (FA.4 "Mudar papel").
 * `default` volta ao padrão derivado da conta (a coluna fica nula). O visualizador do portal
 * (`client_viewer` no vínculo) não pode ser Decide: erro no campo, nada gravado (A-D3). Rebaixar
 * revoga os links válidos do e-mail no cliente (A-D9). Grava `approval_role_changed` no
 * `activity_log` com o papel efetivo antes e depois (a guarda de restauração da X1 lê esse evento).
 */
export async function setMemberApprovalRole(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<PeopleActionResult> {
  const data = parseInput(memberApprovalRoleSchema, input);
  return withTransaction(async (tx) => {
    const client = await findClientByUlid(data.clientUlid, tx);
    assertCan(ctx, approvalGuestPolicy, 'update', { clientId: client.id });
    if (!isUlid(data.userUlid)) {
      throw new NotFoundError(APPROVAL_ROLE_MESSAGES.personNotFound);
    }
    // users (FOR SHARE) → client_user (FOR UPDATE): a ordem de changeUserRole e da decisão.
    const [account] = await tx
      .select({
        id: users.id,
        ulid: users.ulid,
        name: users.name,
        email: users.email,
        type: users.type,
        isActive: users.isActive,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.ulid, data.userUlid))
      .limit(1)
      .for('share');
    if (
      account === undefined ||
      account.type !== UserType.Client ||
      !account.isActive ||
      account.deletedAt !== null
    ) {
      throw new NotFoundError(APPROVAL_ROLE_MESSAGES.personNotFound);
    }
    const [link] = await tx
      .select()
      .from(clientUser)
      .where(and(eq(clientUser.clientId, client.id), eq(clientUser.userId, account.id)))
      .limit(1)
      .for('update');
    if (link === undefined) {
      throw new NotFoundError(APPROVAL_ROLE_MESSAGES.personNotFound);
    }
    const linkRole = link.role as RoleName;
    const chosenRole = data.role === 'default' ? null : data.role;
    const chosenEmails = data.receivesEmail === 'default' ? null : data.receivesEmail === 'yes';
    if (chosenRole !== null && !roleFitsAccount(linkRole, chosenRole)) {
      throw new ValidationError(
        { role: [APPROVAL_ROLE_MESSAGES.viewerCannotDecide] },
        APPROVAL_ROLE_MESSAGES.viewerCannotDecide,
      );
    }
    const before = effectiveApprovalRole({
      accountRole: linkRole,
      approvalRole: link.approvalRole,
    });
    const after = effectiveApprovalRole({ accountRole: linkRole, approvalRole: chosenRole });
    const receives = effectiveApprovalEmails({
      accountRole: linkRole,
      approvalEmails: chosenEmails,
    });
    if (link.approvalRole === chosenRole && link.approvalEmails === chosenEmails) {
      return { message: APPROVAL_ROLE_MESSAGES.nothingChanged(account.name), revoked: 0 };
    }
    await tx
      .update(clientUser)
      .set({ approvalRole: chosenRole, approvalEmails: chosenEmails, updatedAt: now })
      .where(eq(clientUser.id, link.id));
    const revoked = narrowed(before, after)
      ? await revokeValidLinksOfEmail(tx, { email: account.email, clientIds: [client.id], now })
      : 0;
    await recordActivity(
      {
        logName: 'ApprovalRole',
        description: APPROVAL_ROLE_CHANGED_EVENT,
        event: APPROVAL_ROLE_CHANGED_EVENT,
        subject: { type: MorphType.User, id: account.id },
        causerId: ctx.user?.id ?? null,
        properties: {
          client_id: client.id,
          client_ulid: client.ulid,
          user_ulid: account.ulid,
          old_effective_role: before,
          effective_role: after,
          old: { approval_role: link.approvalRole, approval_emails: link.approvalEmails },
          attributes: { approval_role: chosenRole, approval_emails: chosenEmails },
          revoked_links: revoked,
        },
      },
      tx,
    );
    const saved = APPROVAL_ROLE_MESSAGES.roleSaved(
      account.name,
      after === null ? '' : roleLabel(after),
      receives,
    );
    return {
      message:
        revoked > 0 ? `${saved} ${APPROVAL_ROLE_MESSAGES.linksRevoked(account.name)}` : saved,
      revoked,
    };
  });
}

/** Trava consultiva por cliente: duas pessoas sem conta com o mesmo e-mail não entram juntas. */
async function lockGuestsOfClient(tx: Transaction, clientId: number): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`approval-guests:${clientId}`}, 0))`,
  );
}

/** O e-mail é de uma conta do cliente (usuário do cliente ativo, vinculado)? */
async function emailIsMember(tx: Transaction, clientId: number, email: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: users.id })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(
      and(
        eq(clientUser.clientId, clientId),
        eq(users.type, UserType.Client),
        isNull(users.deletedAt),
        sql`lower(${users.email}) = ${email}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Adiciona ou edita uma pessoa **sem conta** (FA.4 "Adicionar pessoa sem conta"; A-D2, A-D8). A
 * trava consultiva `approval-guests:<clientId>` serializa as gravações do cliente; e-mail de outra
 * pessoa sem conta ativa → 409; e-mail de conta vinculada ao cliente → 409 (a conta vence: muda-se
 * o papel dela na lista). Na edição, trocar o e-mail revoga os links do e-mail antigo e rebaixar
 * revoga os do e-mail (A-D9). Auditado (`ApprovalGuest`).
 */
export async function saveApprovalGuest(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<PeopleActionResult & { guestUlid: string }> {
  const data = parseInput(approvalGuestSchema, input);
  return withTransaction(async (tx) => {
    const client = await findClientByUlid(data.clientUlid, tx);
    assertCan(ctx, approvalGuestPolicy, 'update', { clientId: client.id });
    await lockGuestsOfClient(tx, client.id);

    let current: typeof approvalGuests.$inferSelect | null = null;
    if (data.guestUlid !== null) {
      current = await lockGuestByUlid(tx, data.guestUlid);
      assertCan(ctx, approvalGuestPolicy, 'update', current);
      if (current.clientId !== client.id || current.removedAt !== null) {
        throw new NotFoundError(APPROVAL_ROLE_MESSAGES.personNotFound);
      }
    }
    const [taken] = await tx
      .select({ id: approvalGuests.id })
      .from(approvalGuests)
      .where(
        and(
          eq(approvalGuests.clientId, client.id),
          isNull(approvalGuests.removedAt),
          sql`lower(${approvalGuests.email}) = ${data.email}`,
          current === null ? undefined : ne(approvalGuests.id, current.id),
        ),
      )
      .limit(1);
    if (taken !== undefined) {
      throw new ConflictError(APPROVAL_ROLE_MESSAGES.guestEmailTaken, {
        code: 'approval_guest_email_taken',
      });
    }
    if (await emailIsMember(tx, client.id, data.email)) {
      throw new ConflictError(APPROVAL_ROLE_MESSAGES.guestEmailIsMember, {
        code: 'approval_guest_email_is_member',
      });
    }

    if (current === null) {
      const [created] = await tx
        .insert(approvalGuests)
        .values({
          clientId: client.id,
          name: data.name,
          email: data.email,
          phone: data.phone,
          role: data.role,
          receivesEmail: data.receivesEmail,
          createdBy: ctx.user?.id ?? null,
        })
        .returning();
      if (created === undefined) {
        throw new Error('Não foi possível gravar a pessoa da aprovação.');
      }
      await auditWebappChange(tx, {
        model: 'ApprovalGuest',
        event: 'created',
        subjectId: created.id,
        clientId: client.id,
        after: created,
        causer: ctx,
      });
      return {
        message: APPROVAL_ROLE_MESSAGES.guestAdded(created.name),
        revoked: 0,
        guestUlid: created.ulid,
      };
    }

    const [updated] = await tx
      .update(approvalGuests)
      .set({
        name: data.name,
        email: data.email,
        phone: data.phone,
        role: data.role,
        receivesEmail: data.receivesEmail,
        updatedAt: now,
      })
      .where(eq(approvalGuests.id, current.id))
      .returning();
    if (updated === undefined) {
      throw new NotFoundError(APPROVAL_ROLE_MESSAGES.personNotFound);
    }
    let revoked = 0;
    const emailChanged = current.email.toLowerCase() !== updated.email.toLowerCase();
    if (emailChanged || narrowed(current.role, updated.role)) {
      revoked = await revokeValidLinksOfEmail(tx, {
        email: current.email,
        clientIds: [client.id],
        now,
      });
    }
    await auditWebappChange(tx, {
      model: 'ApprovalGuest',
      event: 'updated',
      subjectId: updated.id,
      clientId: client.id,
      before: current,
      after: updated,
      causer: ctx,
    });
    const saved = APPROVAL_ROLE_MESSAGES.guestSaved(updated.name);
    return {
      message:
        revoked > 0 ? `${saved} ${APPROVAL_ROLE_MESSAGES.linksRevoked(updated.name)}` : saved,
      revoked,
      guestUlid: updated.ulid,
    };
  });
}

async function lockGuestByUlid(
  tx: Transaction,
  ulid: string,
): Promise<typeof approvalGuests.$inferSelect> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(APPROVAL_ROLE_MESSAGES.personNotFound);
  }
  const [guest] = await tx
    .select()
    .from(approvalGuests)
    .where(eq(approvalGuests.ulid, ulid))
    .orderBy(asc(approvalGuests.id))
    .limit(1)
    .for('update');
  if (guest === undefined) {
    throw new NotFoundError(APPROVAL_ROLE_MESSAGES.personNotFound);
  }
  return guest;
}

/**
 * Remove uma pessoa sem conta (FA.4 "Remover"): `removed_at`/`removed_by` (a linha fica: prova
 * quem decidiu), revoga os links do e-mail no cliente e audita. Pessoa de outro cliente → 403
 * pela policy; já removida → 404 com o que fazer.
 */
export async function removeApprovalGuest(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<PeopleActionResult> {
  const data = parseInput(approvalGuestRefSchema, input);
  return withTransaction(async (tx) => {
    const guest = await lockGuestByUlid(tx, data.guestUlid);
    assertCan(ctx, approvalGuestPolicy, 'delete', guest);
    if (guest.removedAt !== null) {
      throw new NotFoundError(APPROVAL_ROLE_MESSAGES.personNotFound);
    }
    const [removed] = await tx
      .update(approvalGuests)
      .set({ removedAt: now, removedBy: ctx.user?.id ?? null, updatedAt: now })
      .where(eq(approvalGuests.id, guest.id))
      .returning();
    const revoked = await revokeValidLinksOfEmail(tx, {
      email: guest.email,
      clientIds: [guest.clientId],
      now,
    });
    await auditWebappChange(tx, {
      model: 'ApprovalGuest',
      event: 'updated',
      subjectId: guest.id,
      clientId: guest.clientId,
      before: guest,
      after: removed ?? null,
      causer: ctx,
    });
    return { message: APPROVAL_ROLE_MESSAGES.guestRemoved(guest.name), revoked };
  });
}
