import type { Metadata } from 'next';
import { ERROR_CONTENT, PORTAL_FORBIDDEN_CONTENT } from '@/components/errors/error-content';
import { ErrorPanel } from '@/components/errors/error-panel';
import { getCurrentUser } from '@/server/auth/current-user';

export const metadata: Metadata = {
  title: ERROR_CONTENT[403].title,
  robots: { index: false, follow: false },
};

/** O usuário da requisição é do cliente? Sem sessão (ou fora de requisição), a página da equipe. */
async function isPortalUser(): Promise<boolean> {
  try {
    return (await getCurrentUser())?.type === 'client';
  } catch {
    return false;
  }
}

/**
 * 403 (TELAS-189): `forbidden()` do Next — chamado direto na página ou por
 * `withPageErrors()` quando a policy lança `ForbiddenError`. O texto é escolhido pelo tipo do
 * usuário (ESPEC-FASE-5, P-D19): a equipe lê que o papel, o módulo ou o cliente barrou; o usuário
 * do cliente lê só que não tem acesso à área e que deve falar com a agência.
 */
export default async function Forbidden() {
  const content = (await isPortalUser()) ? PORTAL_FORBIDDEN_CONTENT : ERROR_CONTENT[403];
  return <ErrorPanel content={content} />;
}
