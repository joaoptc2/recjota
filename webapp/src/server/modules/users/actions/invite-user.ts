import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import {
  generateToken,
  hashToken,
  invitationExpiry,
  revokeInvitationsById,
} from '@/server/auth/tokens';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { invitationPolicy } from '@/server/authz/policies';
import { assertCan, can, seesEveryClient } from '@/server/authz/policy';
import { invitableRoles, RoleName, UserType } from '@/server/authz/roles';
import { getDb, withTransaction } from '@/server/db/client';
import { clients, invitations, users } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { DomainError, describeWait, RateLimitedError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { sendMail } from '@/server/mail/send';
import type { AppModule } from '@/shared/enums';
import { ROUTES } from '@/shared/routes';
import { inviteUserSchema } from '@/shared/schemas/auth';
import { invitationModules } from '../module-edit';
import { MESSAGES } from '../rules';

/**
 * Convida alguém por e-mail (InviteUser do Laravel, AUTH-020 a AUTH-028):
 * - e-mail normalizado (trim + minúsculas);
 * - recusa se já existe usuário com o e-mail, inclusive excluído;
 * - papel de cliente exige cliente; o tipo segue o papel;
 * - InvitationPolicy sobre o convite que vai nascer (403): **papel de agência
 *   só por owner/admin**, haja ou não cliente no pedido (no Laravel só
 *   owner/admin chegavam à tela de convite, AUTH-038, AUTH-147; aqui gestor e
 *   client_admin também convidam, e sem esta regra um gestor criaria um admin
 *   passando o próprio cliente); papel de cliente, por quem alcança o cliente;
 * - só owner convida owner; usuário do cliente só convida papéis de cliente
 *   (`invitableRoles`);
 * - numa transação travada pelo e-mail, revoga só os convites pendentes do
 *   mesmo e-mail que o autor poderia cancelar (`revoke` da policy, que olha o
 *   cliente **e o papel** do convite) e cria o novo (7 dias). Se houver
 *   convite ainda utilizável que o autor não pode cancelar (da agência, de
 *   papel de agência com cliente ou de outro cliente), recusa sem criar nada:
 *   um client_admin não derruba nem sequestra o convite de outro escopo
 *   (divergência de AUTH-025, docs/ARQUITETURA.md seção 5.1). Para owner/admin,
 *   que cancelam qualquer convite, o resultado é o do Laravel;
 * - só a equipe da agência convida (InvitationPolicy `create`; o portal não
 *   tem tela de convite: client_admin → 403, B-02);
 * - quem não enxerga todos os clientes (gestor) não descobre se o e-mail tem
 *   conta nem se há convite pendente de outro escopo: os dois casos recebem a
 *   mesma mensagem neutra, com o próximo passo (`inviteNotPossible`), e nada
 *   que cite a lista de usuários; owner/admin, que já veem todos os
 *   usuários, continuam com as mensagens do Laravel (AUTH-118);
 * - no máximo 30 convites por hora por usuário (`RATE_LIMITS.invite`, conta
 *   todo pedido autorizado e válido, inclusive o recusado): no Laravel não
 *   havia limite (AUTH-328);
 * - o token em claro só vai no e-mail (fila `mail`);
 * - módulos (ESPEC-FASE-5, P-D10; trilha P2): quem pode escolher módulos
 *   (owner/admin com Configurações) escolhe no convite; para os outros, o
 *   convite nasce com o padrão (autor sem restrição ⇒ nulo; autor restrito ⇒
 *   teto do papel ∩ módulos do autor; vazio ⇒ 422). Convite de proprietário
 *   é sempre nulo. O aceite copia a lista; o reenvio a mantém (`keepModules`).
 */

export type InvitationSummary = Omit<typeof invitations.$inferSelect, 'token'>;

export interface InviteUserOptions {
  /**
   * `agency`: convite da tela de Configurações, só da equipe (como o `in:`
   * com os papéis de agência do AgencySettings, AUTH-117, AUTH-038): papel de
   * cliente recebe "Escolha um papel válido." no campo do papel e um
   * `clientUlid` montado à mão é ignorado (o convite nasce sem cliente).
   * `any` (padrão): página do cliente, que manda o cliente no formulário.
   */
  scope?: 'agency' | 'any';
  /**
   * Reenvio (`resendInvitation`): o convite novo nasce com a mesma lista do anterior (P-D10,
   * "Reenviar mantém a lista"), sem passar pela escolha. `undefined` = escolher como num convite
   * novo.
   */
  keepModules?: readonly AppModule[] | null;
}

export async function inviteUser(
  ctx: RequestContext,
  input: unknown,
  options: InviteUserOptions = {},
): Promise<{ invitation: InvitationSummary; message: string }> {
  assertCan(ctx, invitationPolicy, 'create');
  const actor = requireContextUser(ctx);
  const parsed = parseInput(inviteUserSchema, input);
  const agencyScope = options.scope === 'agency';
  if (agencyScope && RoleName.userType(parsed.role) !== UserType.Agency) {
    throw ValidationError.field('role', MESSAGES.invalidRole);
  }
  const data = agencyScope ? { ...parsed, clientUlid: null } : parsed;

  const db = getDb();
  let client: { id: number; ulid: string; name: string; timezone: string } | null = null;
  if (data.clientUlid !== null) {
    // ULID malformado (até com NUL, que o Postgres recusaria com erro 500) = cliente não achado.
    const [found] = isUlid(data.clientUlid)
      ? await db
          .select({
            id: clients.id,
            ulid: clients.ulid,
            name: clients.name,
            timezone: clients.timezone,
          })
          .from(clients)
          .where(and(eq(clients.ulid, data.clientUlid), isNull(clients.deletedAt)))
          .limit(1)
      : [];
    if (found === undefined) {
      throw ValidationError.field('clientUlid', MESSAGES.inviteClientNotFound);
    }
    client = found;
  }

  if (RoleName.userType(data.role) === UserType.Client && client === null) {
    throw ValidationError.field('email', MESSAGES.inviteClientRequired);
  }

  // A policy do convite que vai nascer: papel de agência (haja ou não cliente)
  // só owner/admin, senão um gestor convidaria um admin passando o próprio
  // cliente (AUTH-038, AUTH-147); papel de cliente, quem alcança o cliente.
  assertCan(ctx, invitationPolicy, 'view', { clientId: client?.id ?? null, role: data.role });

  // Depois das checagens de permissão (403): owner só por owner (erro no campo).
  if (!invitableRoles(actor).includes(data.role)) {
    throw ValidationError.field('role', MESSAGES.invalidRole);
  }

  // Módulos do convite (P-D10): erro de campo antes do limite (é validação da entrada).
  const modules =
    options.keepModules !== undefined && data.role !== RoleName.Owner
      ? options.keepModules === null
        ? null
        : [...options.keepModules]
      : invitationModules(ctx, data.role, { mode: data.modulesMode, modules: data.modules });

  // Limite por usuário antes de responder qualquer coisa sobre o e-mail: cada
  // pedido autorizado conta, aceito ou recusado.
  const limit = await consumeRateLimit(RATE_LIMITS.invite, `user:${actor.id}`);
  if (limit.limited) {
    throw new RateLimitedError(
      limit.retryAfterSeconds,
      MESSAGES.inviteRateLimited(describeWait(Math.max(1, Math.ceil(limit.retryAfterSeconds)))),
    );
  }
  // Quem não vê todos os clientes recebe a mesma resposta para "já tem conta"
  // e "convite pendente de outro escopo": nada revela quem tem conta.
  const neutral = !seesEveryClient(ctx);

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${data.email}`)
    .limit(1);
  if (existing !== undefined) {
    throw ValidationError.field(
      'email',
      neutral ? MESSAGES.inviteNotPossible : MESSAGES.inviteUserExists,
    );
  }

  const plainToken = generateToken();
  const invitation = await withTransaction(async (tx) => {
    // Dois convites simultâneos para o mesmo e-mail não deixam dois pendentes.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`invitation:${data.email}`}, 0))`,
    );
    const now = new Date();
    const pending = await tx
      .select({
        id: invitations.id,
        clientId: invitations.clientId,
        role: invitations.role,
        expiresAt: invitations.expiresAt,
      })
      .from(invitations)
      .where(
        and(
          eq(invitations.email, data.email),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );
    const revocable = pending.filter((row) => can(ctx, invitationPolicy, 'revoke', row));
    const blocking = pending.filter(
      (row) => !revocable.includes(row) && row.expiresAt.getTime() > now.getTime(),
    );
    if (blocking.length > 0) {
      throw ValidationError.field(
        'email',
        neutral ? MESSAGES.inviteNotPossible : MESSAGES.invitePendingByOther,
      );
    }
    // Vencidos que o autor não pode cancelar ficam como estão: não bloqueiam e
    // não se grava em linha de outro escopo.
    await revokeInvitationsById(
      revocable.map((row) => row.id),
      { db: tx, now },
    );
    const [created] = await tx
      .insert(invitations)
      .values({
        token: hashToken(plainToken),
        email: data.email,
        name: data.name,
        type: RoleName.userType(data.role),
        role: data.role,
        modules,
        clientId: client?.id ?? null,
        invitedBy: actor.id,
        expiresAt: invitationExpiry(),
      })
      .returning();
    if (created === undefined) {
      throw new Error('Não foi possível gravar o convite.');
    }
    return created;
  });

  try {
    const env = getEnv();
    await sendMail(
      'user-invited',
      data.email,
      {
        acceptUrl: `${env.APP_URL}${ROUTES.invitation(plainToken)}`,
        inviterName: actor.name,
        roleLabel: RoleName.label(data.role),
        clientName: client?.name ?? null,
        expiresAt: invitation.expiresAt.toISOString(),
        // Vencimento no fuso do cliente do convite; sem cliente, no da agência (AUTH-198).
        timezone: client?.timezone || env.AGENCY_DEFAULT_TIMEZONE,
      },
      { clientUlid: client?.ulid ?? null },
    );
  } catch (error) {
    logger.error(
      { err: error, invitation: invitation.ulid },
      'Falha ao enfileirar o e-mail do convite',
    );
    throw new DomainError(MESSAGES.inviteMailFailed, {
      code: 'invitation_mail_failed',
      status: 503,
      cause: error,
    });
  }

  const { token: _token, ...summary } = invitation;
  return { invitation: summary, message: MESSAGES.inviteSent(data.email) };
}
