import { toAuthUser } from '@/server/auth/auth-user';
import { buildRequestContext, type RequestContext } from '@/server/authz/context';
import type { UserRow } from './factories';

/** Contexto de requisição do usuário (como `getRequestContext()` montaria). */
export function contextFor(user: UserRow): Promise<RequestContext> {
  return buildRequestContext(toAuthUser(user));
}

/** IP e navegador fixos para os casos de uso que registram a sessão. */
export const TEST_META = Object.freeze({ ip: '203.0.113.10', userAgent: 'vitest' });
