import NextLink from 'next/link';
import type { CSSProperties, ReactNode } from 'react';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import type { PortalNavKey } from '@/shared/navigation';
import { ROUTES } from '@/shared/routes';
import { readableTextColor } from '@/shared/rules/color';
import { LogoutButton } from './logout-button';
import { PortalBottomNav, PortalMenuDrawer, PortalTopNav } from './portal-nav';
import { RevealFocusedField } from './reveal-focused-field';
import { SkipLink } from './skip-link';

/**
 * Casca do portal do cliente (layout `portal` do Laravel, TELAS-024 a
 * TELAS-028; logo do cliente quando houver, TELAS-217/CLIENTES-211):
 * arejada, white-label pela variável CSS `--portal-primary` (cor do cliente
 * ou da agência), menu horizontal a partir de 640 px e barra inferior
 * abaixo. Nada técnico aparece aqui. A cor do cliente pinta só o quadrado da
 * inicial (decisão de APROVACAO-069: os botões ficam na paleta do sistema,
 * que tem contraste garantido), e a letra da inicial é branca ou preta, o que
 * der mais contraste com a cor escolhida (`readableTextColor`, pelo menos
 * 4,5:1 com qualquer cor: no Laravel era sempre branca, ilegível sobre uma
 * cor clara). O menu mostra só o que o usuário pode abrir (`navKeys`).
 */
export interface PortalShellProps {
  clientName: string | null;
  clientInitial: string;
  /** Logo do cliente (rota autenticada com a policy); sem ela, a inicial na cor do cliente. */
  clientLogoUrl?: string | null;
  primaryColor: string;
  userName: string;
  /** Itens do menu que o usuário pode abrir (`portalNavigationFor`). */
  navKeys: readonly PortalNavKey[];
  children: ReactNode;
}

export function PortalShell({
  clientName,
  clientInitial,
  clientLogoUrl = null,
  primaryColor,
  userName,
  navKeys,
  children,
}: PortalShellProps) {
  const style = {
    '--portal-primary': primaryColor,
    '--portal-on-primary': readableTextColor(primaryColor),
  } as CSSProperties;
  return (
    // `data-shell`: o `scroll-padding` do globals.css (foco acima da barra inferior, B-25).
    <div
      data-shell="portal"
      className="min-h-dvh bg-white pb-bottomnav sm:pb-0 dark:bg-slate-950"
      style={style}
    >
      <SkipLink />
      {/* Campo de várias linhas focado inteiro acima da barra inferior no celular (T-02). */}
      <RevealFocusedField />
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
                className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-(--portal-primary) text-sm font-semibold text-(--portal-on-primary) dark:ring-1 dark:ring-white/20"
              >
                {clientInitial}
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold" data-testid="portal-client">
                {clientName ?? 'Seu perfil'}
              </span>
              <span className="block truncate text-xs text-slate-500 dark:text-slate-400">
                {userName}
              </span>
            </span>
          </NextLink>

          <div className="flex items-center gap-1">
            <PortalMenuDrawer keys={navKeys} title={clientName ?? 'Seu perfil'} />
            {/* As classes padrão (slate-500 no claro): o text-slate-400 do Laravel dá 2,56:1
                sobre branco, abaixo dos 3:1 de componente (WCAG 1.4.11; ARQUITETURA §15). */}
            <ThemeToggle />
            <LogoutButton variant="icon" />
          </div>
        </div>
        <PortalTopNav keys={navKeys} />
      </header>

      {/* Alvo do "Pular para o conteúdo", que lhe dá o foco só na hora do salto (TELAS-018, TELAS-380). */}
      <main id="conteudo" className="mx-auto max-w-3xl px-4 py-6 focus:outline-none">
        {children}
      </main>

      <PortalBottomNav keys={navKeys} />
    </div>
  );
}
