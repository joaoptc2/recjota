import 'server-only';
import { users } from '../db/schema';

/**
 * Colunas do usuário que a sessão carrega a cada requisição. Nunca inclui
 * senha, `remember_token` nem `two_factor_*` (o `$hidden` do Laravel,
 * AUTH-019): o que sai daqui pode chegar a um componente.
 */
export const authUserColumns = {
  id: users.id,
  ulid: users.ulid,
  name: users.name,
  email: users.email,
  type: users.type,
  role: users.role,
  isActive: users.isActive,
  timezone: users.timezone,
  locale: users.locale,
  avatarPath: users.avatarPath,
  lastLoginAt: users.lastLoginAt,
} as const;

export interface AuthUser {
  id: number;
  ulid: string;
  name: string;
  email: string;
  type: (typeof users.$inferSelect)['type'];
  role: (typeof users.$inferSelect)['role'];
  isActive: boolean;
  timezone: string;
  locale: string;
  avatarPath: string | null;
  lastLoginAt: Date | null;
}

/** Recorta um registro completo de `users` para `AuthUser` (descarta senha e tokens). */
export function toAuthUser(row: typeof users.$inferSelect): AuthUser {
  return {
    id: row.id,
    ulid: row.ulid,
    name: row.name,
    email: row.email,
    type: row.type,
    role: row.role,
    isActive: row.isActive,
    timezone: row.timezone,
    locale: row.locale,
    avatarPath: row.avatarPath,
    lastLoginAt: row.lastLoginAt,
  };
}
