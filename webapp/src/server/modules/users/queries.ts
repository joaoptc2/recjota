import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { findUsableInvitation } from '@/server/auth/tokens';
import { RoleName } from '@/server/authz/roles';
import { getDb } from '@/server/db/client';
import { clients, users } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { MESSAGES } from './rules';

/**
 * Leituras do módulo de usuários para as telas públicas (convite, primeiro
 * acesso). As listas de Configurações chegam com a tela.
 */

export interface InvitationForAcceptance {
  ulid: string;
  email: string;
  /** Nome sugerido no convite (pré-preenche "Seu nome"). */
  name: string | null;
  role: RoleName;
  roleLabel: string;
  /** Nome do cliente do convite (não arquivado), para o subtítulo da tela. */
  clientName: string | null;
  expiresAt: Date;
}

/**
 * Dados da tela `/convite/[token]` (AUTH-184). Convite inexistente, aceito,
 * revogado ou vencido → `NotFoundError` (a página responde 404, AUTH-030).
 */
export async function getInvitationForAcceptance(
  plainToken: string,
): Promise<InvitationForAcceptance> {
  const invitation = await findUsableInvitation(plainToken);
  if (invitation === null) {
    throw new NotFoundError(MESSAGES.invitationNotFound);
  }
  let clientName: string | null = null;
  if (invitation.clientId !== null) {
    const [client] = await getDb()
      .select({ name: clients.name })
      .from(clients)
      .where(and(eq(clients.id, invitation.clientId), isNull(clients.deletedAt)))
      .limit(1);
    clientName = client?.name ?? null;
  }
  return {
    ulid: invitation.ulid,
    email: invitation.email,
    name: invitation.name,
    role: invitation.role,
    roleLabel: RoleName.label(invitation.role),
    clientName,
    expiresAt: invitation.expiresAt,
  };
}

/**
 * `/primeiro-acesso` está disponível? Só com a tabela `users` vazia
 * (contando excluídos, AUTH-319). Banco inacessível → `false`: o fluxo fica
 * trancado durante uma queda (falha fechada, AUTH-104).
 */
export async function isFirstAccessAvailable(): Promise<boolean> {
  return (await usersTableState()) === 'empty';
}

/**
 * Estado da tabela `users` (contando excluídos): `empty`, `populated` ou
 * `unavailable` quando o banco não responde (registrado no log).
 */
export async function usersTableState(): Promise<'empty' | 'populated' | 'unavailable'> {
  try {
    const result = await getDb().execute<{ exists: boolean }>(
      sql`select exists(select 1 from ${users}) as "exists"`,
    );
    return result.rows[0]?.exists === false ? 'empty' : 'populated';
  } catch (error) {
    logger.error(
      { err: error },
      'Não foi possível consultar o banco para liberar o primeiro acesso; o fluxo fica fechado.',
    );
    return 'unavailable';
  }
}
