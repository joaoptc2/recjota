import type { Metadata } from 'next';
import { cache } from 'react';
import { aceitarConvite } from '@/app/_actions/auth';
import { InvitationForm } from '@/components/auth/auth-forms';
import { GuestShell } from '@/components/layout/guest-shell';
import { redirectIfAuthenticated } from '@/server/auth/current-user';
import { withPageErrors } from '@/server/lib/page-guards';
import { getShellBranding } from '@/server/modules/shell/queries';
import { getInvitationForAcceptance } from '@/server/modules/users/queries';

type Params = Promise<{ token: string }>;

/** Uma consulta por requisição (o metadata e a página leem o mesmo convite). */
const loadInvitation = cache((token: string) =>
  withPageErrors(() => getInvitationForAcceptance(token)),
);

/** Convite inválido → 404 também no título da aba. */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  await loadInvitation((await params).token);
  return { title: 'Aceitar convite', robots: { index: false } };
}

/**
 * `/convite/[token]` (TELAS-111, AUTH-184). Convite inexistente, aceito,
 * cancelado ou vencido → 404. Ao aceitar, já entra e vai para a sua área.
 */
export default async function InvitationPage({ params }: { params: Params }) {
  await redirectIfAuthenticated();
  const { token } = await params;
  const invitation = await loadInvitation(token);
  const branding = await getShellBranding();

  return (
    <GuestShell subtitle={invitation.clientName ?? branding.name}>
      <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
        Você foi convidado como <strong>{invitation.roleLabel}</strong>. Escolha uma senha para
        ativar seu acesso.
      </p>
      <InvitationForm
        action={aceitarConvite.bind(null, token)}
        email={invitation.email}
        name={invitation.name}
      />
    </GuestShell>
  );
}
