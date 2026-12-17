import type { Metadata } from 'next';
import { pedirRedefinicao } from '@/app/_actions/auth';
import { ForgotPasswordForm } from '@/components/auth/auth-forms';
import { GuestShell } from '@/components/layout/guest-shell';
import { redirectIfAuthenticated } from '@/server/auth/current-user';

export const metadata: Metadata = { title: 'Recuperar senha' };

/** `/esqueci-a-senha` (TELAS-109, AUTH-182). A resposta é sempre a mesma. */
export default async function ForgotPasswordPage() {
  await redirectIfAuthenticated();
  return (
    <GuestShell subtitle="Enviaremos um link para você criar uma nova senha">
      <ForgotPasswordForm action={pedirRedefinicao} />
    </GuestShell>
  );
}
