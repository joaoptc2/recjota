import type { Metadata } from 'next';
import { redefinirSenha } from '@/app/_actions/auth';
import { ResetPasswordForm } from '@/components/auth/auth-forms';
import { GuestShell } from '@/components/layout/guest-shell';
import { redirectIfAuthenticated } from '@/server/auth/current-user';

// Sem `robots` próprio: vale o `noindex, nofollow` do layout raiz (TELAS-390).
export const metadata: Metadata = { title: 'Nova senha' };

type Params = Promise<{ token: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * `/redefinir-senha/[token]?email=` (TELAS-110, AUTH-183). O token vai em
 * campo oculto e só é conferido ao enviar, como no Laravel.
 */
export default async function ResetPasswordPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  await redirectIfAuthenticated();
  const { token } = await params;
  const { email } = await searchParams;
  return (
    <GuestShell>
      <ResetPasswordForm
        action={redefinirSenha}
        token={token}
        email={typeof email === 'string' ? email : ''}
      />
    </GuestShell>
  );
}
