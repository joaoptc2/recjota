import type { ReactNode } from 'react';
import { BrandMark } from '@/components/brand/brand-mark';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { FocusAfterNavigation } from '@/components/ui/focus-after-navigation';
import type { AgencyNavKey } from '@/shared/navigation';
import {
  AgencyBottomNav,
  AgencyMenuDrawer,
  AgencyMobileTitle,
  AgencySidebarNav,
} from './agency-nav';
import { LogoutButton } from './logout-button';
import { RevealFocusedField } from './reveal-focused-field';
import { SkipLink } from './skip-link';

/**
 * Casca do painel da agência (layout `app` do Laravel, TELAS-017 a TELAS-023):
 * barra lateral fixa a partir de 1024 px; abaixo, cabeçalho fixo com menu,
 * tema e sair, e barra inferior de 4 ícones.
 */
export interface AgencyShellProps {
  agencyName: string;
  userName: string;
  roleLabel: string;
  navKeys: readonly AgencyNavKey[];
  children: ReactNode;
}

export function AgencyShell({
  agencyName,
  userName,
  roleLabel,
  navKeys,
  children,
}: AgencyShellProps) {
  return (
    // `data-shell`: o `scroll-padding` do globals.css (foco acima das barras fixas, B-25).
    <div data-shell="agency" className="min-h-dvh pb-bottomnav lg:pb-0 print:pb-0">
      <SkipLink />
      {/* Foco dos links que somem com a navegação ("Limpar filtros", "Próxima" na última página). */}
      <FocusAfterNavigation />
      {/* Campo de várias linhas focado inteiro acima da barra inferior no celular (T-02). */}
      <RevealFocusedField />
      <div className="lg:flex">
        <aside className="hidden w-64 shrink-0 print:hidden! border-r border-slate-200 bg-white lg:sticky lg:top-0 lg:block lg:h-dvh dark:border-slate-800 dark:bg-slate-900">
          <div className="flex h-full flex-col p-4">
            {/* Nome da agência e do usuário (até 255 caracteres sem espaço) quebram em
                qualquer ponto em vez de passar da barra de 256 px e alargar a página. */}
            <div className="flex items-start gap-3 px-2 py-3 [overflow-wrap:anywhere]">
              <BrandMark className="mt-0.5 size-7 text-slate-950 dark:text-slate-50" />
              <div className="min-w-0">
                <p className="font-display text-lg leading-tight font-semibold tracking-tight">
                  {agencyName}
                </p>
                <p className="eyebrow mt-1">Painel da agência</p>
              </div>
            </div>

            <AgencySidebarNav keys={navKeys} />

            <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
              <p
                className="px-3 text-sm font-medium [overflow-wrap:anywhere]"
                data-testid="user-name"
              >
                {userName}
              </p>
              <p className="px-3 text-xs text-slate-500 dark:text-slate-400">{roleLabel}</p>
              <div className="mt-2 flex items-center gap-1">
                <ThemeToggle />
                <LogoutButton />
              </div>
            </div>
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          {/* Altura dada pela mesma variável do `scroll-padding-top` (`--spacing-topbar`, globals.css):
              uma fonte só, e o foco nunca para atrás do cabeçalho (B-25). */}
          <header className="sticky top-0 z-20 flex h-topbar print:hidden items-center justify-between gap-2 border-b border-slate-200 bg-white/90 px-2 backdrop-blur lg:hidden dark:border-slate-800 dark:bg-slate-900/90">
            <div className="flex min-w-0 items-center gap-1">
              <AgencyMenuDrawer
                keys={navKeys}
                agencyName={agencyName}
                userName={userName}
                roleLabel={roleLabel}
              />
              <BrandMark className="size-5 text-slate-950 dark:text-slate-50" />
              <div className="min-w-0">
                <p className="truncate font-display text-sm font-semibold">{agencyName}</p>
                <AgencyMobileTitle keys={navKeys} />
              </div>
            </div>
            <div className="flex items-center gap-1">
              <ThemeToggle />
              <LogoutButton variant="icon" />
            </div>
          </header>

          {/* Alvo do "Pular para o conteúdo", que lhe dá o foco só na hora do salto (TELAS-018). */}
          <main
            id="conteudo"
            className="mx-auto max-w-7xl px-4 py-6 focus:outline-none sm:px-6 lg:px-8 print:max-w-none print:p-0"
          >
            {children}
          </main>
        </div>
      </div>

      {/* Fora da impressão (o comprovante da galeria imprime só o conteúdo). */}
      <div className="print:hidden">
        <AgencyBottomNav keys={navKeys} />
      </div>
    </div>
  );
}
