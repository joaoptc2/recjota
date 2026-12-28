'use client';

import { Menu } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Icon } from '@/components/ui/icons';
import {
  isNavItemActive,
  PORTAL_NAV,
  type PortalNavKey,
  portalBottomNav,
  portalItemsOutsideBottomNav,
} from '@/shared/navigation';
import { NavLink } from './nav-link';

/**
 * Navegação do portal (TELAS-027, TELAS-035 a TELAS-037): "Seu painel",
 * Calendário (Fase 1, ARQUITETURA §34), Aprovações, Fotos (Fase 2, as
 * galerias), Relatórios e Pedidos (Fase 5, A2); no celular, o que não cabe na barra inferior fica no
 * menu do cabeçalho (`PortalMenuDrawer`). O item ativo é marcado (no Laravel nunca era,
 * TELAS-210). O servidor passa as chaves que o usuário pode abrir. O item
 * tocado mostra a espera até a tela nova chegar (`NavLink`, ARQUITETURA §15).
 */

const SOON_HINT = 'Disponível em uma fase seguinte';

function itemsFor(keys: readonly PortalNavKey[]) {
  const allowed = new Set(keys);
  return PORTAL_NAV.filter((item) => allowed.has(item.key));
}

export function PortalTopNav({ keys }: { keys: readonly PortalNavKey[] }) {
  const pathname = usePathname();
  return (
    <nav
      className="mx-auto hidden max-w-3xl gap-1 px-4 pb-2 sm:flex"
      aria-label="Navegação do portal"
    >
      {itemsFor(keys).map((item) => {
        const base = 'flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition';
        if (item.href === null) {
          return (
            <span
              key={item.key}
              aria-disabled="true"
              title={SOON_HINT}
              className={cn(base, 'cursor-not-allowed text-slate-400 dark:text-slate-600')}
            >
              <Icon name={item.icon} className="shrink-0" />
              <span className="truncate">{item.label}</span>
              <span className="ml-1 text-[10px] uppercase tracking-wide">em breve</span>
            </span>
          );
        }
        const active = isNavItemActive(item, pathname);
        return (
          <NavLink
            key={item.key}
            href={item.href}
            icon={item.icon}
            iconClassName="shrink-0"
            aria-current={active ? 'page' : undefined}
            className={cn(
              base,
              active
                ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
            )}
          >
            <span className="truncate">{item.label}</span>
          </NavLink>
        );
      })}
    </nav>
  );
}

export function PortalBottomNav({ keys }: { keys: readonly PortalNavKey[] }) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Navegação inferior"
      data-testid="bottom-nav"
      className="pb-safe fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-slate-200 bg-white sm:hidden dark:border-slate-800 dark:bg-slate-900"
    >
      {portalBottomNav(itemsFor(keys)).map((item) => {
        const itemClass = 'flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium';
        if (item.href === null) {
          return (
            <span
              key={item.key}
              aria-disabled="true"
              title={SOON_HINT}
              className={cn(itemClass, 'text-slate-300 dark:text-slate-700')}
            >
              <Icon name={item.icon} />
              {item.label}
            </span>
          );
        }
        const active = isNavItemActive(item, pathname);
        return (
          <NavLink
            key={item.key}
            href={item.href}
            icon={item.icon}
            aria-current={active ? 'page' : undefined}
            className={cn(
              itemClass,
              active ? 'text-brand-600 dark:text-brand-400' : 'text-slate-500 dark:text-slate-400',
            )}
          >
            {item.label}
          </NavLink>
        );
      })}
    </nav>
  );
}

/**
 * Menu completo do portal no celular (ícone `menu` do cabeçalho, só abaixo de 640 px, onde o
 * menu do topo some): leva a todas as áreas liberadas, inclusive as que a barra inferior não
 * mostra — Relatórios, **Pedidos** (FA.5, A2), Contratos e Pagamentos. Mesmo molde do menu do
 * painel (`AgencyMenuDrawer`): fecha quando a tela nova chega; o item tocado mostra a espera.
 * Sem item escondido, o botão nem aparece.
 */
export function PortalMenuDrawer({
  keys,
  title,
}: {
  keys: readonly PortalNavKey[];
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const waited = useRef(false);

  useEffect(() => {
    if (pathname) {
      setOpen(false);
    }
  }, [pathname]);

  const onPendingChange = useCallback((pending: boolean) => {
    if (pending) {
      waited.current = true;
    } else if (waited.current) {
      waited.current = false;
      setOpen(false);
    }
  }, []);

  const items = itemsFor(keys);
  if (portalItemsOutsideBottomNav(items).length === 0) {
    return null;
  }
  return (
    <DialogRoot open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className="flex size-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 sm:hidden dark:text-slate-400 dark:hover:bg-slate-800"
        aria-label="Abrir menu"
        title="Menu"
        data-testid="portal-menu-button"
      >
        <Menu aria-hidden="true" size={20} strokeWidth={1.7} />
      </DialogTrigger>
      <DialogContent title={title} side="left">
        <nav className="mt-4 flex-1 overflow-y-auto" aria-label="Menu do portal">
          <ul className="space-y-1">
            {items
              .filter((item) => item.href !== null)
              .map((item) => {
                const active = isNavItemActive(item, pathname);
                return (
                  <li key={item.key}>
                    <NavLink
                      href={item.href as string}
                      icon={item.icon}
                      iconClassName="shrink-0"
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition',
                        active
                          ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300'
                          : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800',
                      )}
                      onClick={() => {
                        if (item.href === window.location.pathname) {
                          setOpen(false);
                        }
                      }}
                      onPendingChange={onPendingChange}
                    >
                      <span className="truncate">{item.label}</span>
                    </NavLink>
                  </li>
                );
              })}
          </ul>
        </nav>
      </DialogContent>
    </DialogRoot>
  );
}
