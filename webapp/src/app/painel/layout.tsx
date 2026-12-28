import type { ReactNode } from 'react';
import { AgencyShell } from '@/components/layout/agency-shell';
import { primaryRoleLabel } from '@/server/authz/roles';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { agencyNavigationFor } from '@/server/modules/shell/navigation';
import { getShellBranding } from '@/server/modules/shell/queries';

/**
 * `/painel/*`: só usuário da agência (`requireAgency`; cliente vai para
 * /portal, visitante para /entrar). O menu mostra só o que o papel abre.
 */
export default async function PainelLayout({ children }: { children: ReactNode }) {
  const ctx = await requireAgencyContext();
  const branding = await getShellBranding();
  const user = ctx.user;
  return (
    <AgencyShell
      agencyName={branding.name}
      userName={user?.name ?? ''}
      roleLabel={primaryRoleLabel({ role: user?.role ?? null }, 'Equipe')}
      navKeys={agencyNavigationFor(ctx)}
    >
      {children}
    </AgencyShell>
  );
}
