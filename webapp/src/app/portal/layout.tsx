import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { PortalShell } from '@/components/layout/portal-shell';
import { requireClientContext } from '@/server/modules/shell/guards';
import { portalNavigationFor } from '@/server/modules/shell/navigation';
import { getPortalClient, getShellBranding } from '@/server/modules/shell/queries';

/** Aba do portal: "{tela} — {cliente ou agência}" (TELAS-024). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireClientContext();
  const client = ctx.user === null ? null : await getPortalClient(ctx.user.id);
  const name = client?.name ?? (await getShellBranding()).name;
  return { title: { default: `Portal — ${name}`, template: `%s — ${name}` } };
}

/**
 * `/portal/*`: só usuário do cliente (`requireClientUser`; agência vai para
 * /painel). Cabeçalho com a logo, ou a inicial na cor do cliente
 * (white-label), do primeiro cliente vinculado (APROVACAO-068); o menu só
 * com o que o usuário pode abrir.
 */
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const ctx = await requireClientContext();
  const user = ctx.user;
  const client = user === null ? null : await getPortalClient(user.id);
  const branding = await getShellBranding();
  return (
    <PortalShell
      clientName={client?.name ?? null}
      clientInitial={client?.initial ?? '?'}
      clientLogoUrl={client?.logoUrl ?? null}
      primaryColor={client?.primaryColor ?? branding.primaryColor}
      userName={user?.name ?? ''}
      navKeys={portalNavigationFor(ctx)}
    >
      {children}
    </PortalShell>
  );
}
