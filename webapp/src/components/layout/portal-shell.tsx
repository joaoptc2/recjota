import NextLink from 'next/link';
import type { CSSProperties, ReactNode } from 'react';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { ROUTES } from '@/shared/routes';
import { LogoutButton } from './logout-button';
import { PortalBottomNav, PortalTopNav } from './portal-nav';
import { SkipLink } from './skip-link';

/**
 * Casca do portal do cliente (layout `portal` do Laravel, TELAS-024 a
 * TELAS-028; logo do cliente quando houver, TELAS-217/CLIENTES-211): arejada, white-label pela variável CSS `--portal-primary` (cor
 * do cliente ou da agência), menu horizontal a partir de 640 px e barra
 * inferior abaixo. Nada técnico aparece aqui.
 */
export interface PortalShellProps {
  clientName: string | null;
  clientInitial: string;
  /** Logo do cliente (rota autenticada com a policy); sem ela, a inicial na cor do cliente. */
  clientLogoUrl?: string | null;
  primaryColor: string;
  userName: string;
  children: ReactNode;
}

export function PortalShell({
  clientName,
  clientInitial,
  clientLogoUrl = null,
  primaryColor,
  userName,
  children,
}: PortalShellProps) {
  const style = { '--portal-primary': primaryColor } as CSSProperties;
  return (
    <div className="min-h-dvh bg-white pb-bottomnav sm:pb-0 dark:bg-slate-950" style={style}>
      <SkipLink />
      <header className="border-b border-slate-200 dark:border-slate-800">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <NextLink href={ROUTES.clientHome} className="flex min-w-0 items-center gap-3">
            {clientLogoUrl ? (
              // biome-ignore lint/performance/noImgElement: imagem privada servida pela rota com a policy
              <img
                src={clientLogoUrl}
                alt=""
                data-testid="portal-logo"
                className="size-9 shrink-0 rounded-lg bg-white object-contain"
              />
            ) : (
              <span
                aria-hidden="true"
                data-testid="portal-initial"
                className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-(--portal-primary) text-sm font-semibold text-white"
              >
                {clientInitial}
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">
                {clientName ?? 'Seu perfil'}
              </span>
              <span className="block truncate text-xs text-slate-500 dark:text-slate-400">
                {userName}
              </span>
            </span>
          </NextLink>

          <div className="flex items-center gap-1">
            <ThemeToggle className="text-slate-400" />
            <LogoutButton variant="icon" className="text-slate-400" />
          </div>
        </div>
        <PortalTopNav />
      </header>

      <main id="conteudo" className="mx-auto max-w-3xl px-4 py-6">
        {children}
      </main>

      <PortalBottomNav />
    </div>
  );
}
