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

/**
 * Convite inválido → 404 também no título da aba. Quem está logado vai à sua área antes de
 * olhar o convite, como o `guest` do Laravel (TELAS-002). Reforço: a página já redireciona (e o
 * redirecionamento dela vence o 404 do metadata, no navegador e no caminho dos robôs que só leem
 * HTML); aqui o metadata também nem lê o convite de quem está logado (ARQUITETURA §15).
 */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  await redirectIfAuthenticated();
  await loadInvitation((await params).token);
  // Sem `robots` próprio: vale o `noindex, nofollow` do layout raiz (TELAS-390).
  return { title: 'Aceitar convite' };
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
