import 'server-only';
import { deleteSessionByToken } from '@/server/auth/session';
import { ROUTES } from '@/shared/routes';

/**
 * Sair (AUTH-008): apaga a sessão do cookie no banco. Só a sessão atual —
 * as de outros dispositivos continuam (decisão em docs/ARQUITETURA.md, 4.1).
 */
export async function logout(token: string | null | undefined): Promise<{ redirectTo: string }> {
  if (token) {
    await deleteSessionByToken(token);
  }
  return { redirectTo: ROUTES.login };
}
