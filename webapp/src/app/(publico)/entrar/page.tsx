import type { Metadata } from 'next';
import { entrar } from '@/app/_actions/auth';
import { LoginForm } from '@/components/auth/auth-forms';
import { GuestShell } from '@/components/layout/guest-shell';
import { Alert } from '@/components/ui/display';
import { redirectIfAuthenticated } from '@/server/auth/current-user';
import {
  LOGIN_NOTICE_PARAM,
  loginNoticeText,
  RETURN_TO_PARAM,
  STATUS_PARAM,
  safeRedirectPath,
  statusNoticeText,
} from '@/shared/routes';

export const metadata: Metadata = { title: 'Entrar' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** `/entrar` (TELAS-108, AUTH-179 a AUTH-181). */
export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  await redirectIfAuthenticated();
  const query = await searchParams;
  const status = statusNoticeText(query[STATUS_PARAM]);
  const notice = loginNoticeText(query[LOGIN_NOTICE_PARAM]);
  const returnTo = safeRedirectPath(query[RETURN_TO_PARAM]);

  return (
    <GuestShell>
      {status !== null && (
        <Alert type="success" className="mb-4">
          {status}
        </Alert>
      )}
      {notice !== null && (
        <Alert type="error" className="mb-4">
          {notice}
        </Alert>
      )}
      <LoginForm action={entrar} returnTo={returnTo} />
      <p className="mt-6 text-center text-xs text-slate-500 dark:text-slate-400">
        O acesso é somente por convite. Se você é cliente e recebeu um link de aprovação por e-mail,
        pode aprovar direto por ele, sem senha.
      </p>
    </GuestShell>
  );
}
