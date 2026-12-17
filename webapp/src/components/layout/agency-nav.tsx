'use client';

import { Menu } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import {
  AGENCY_NAV,
  type AgencyNavKey,
  activeNavLabel,
  agencyBottomNav,
  isNavItemActive,
} from '@/shared/navigation';
import { NavLink } from './nav-link';

/**
 * Navegação do painel (TELAS-019 a TELAS-023, TELAS-032/034). O servidor
 * passa só as chaves que o usuário pode abrir; aqui se marca o item ativo
 * pelo caminho atual. O item tocado mostra a espera até a tela nova chegar
 * (`NavLink`, ARQUITETURA §15).
 */

function itemsFor(keys: readonly AgencyNavKey[]) {
  const allowed = new Set(keys);
  return AGENCY_NAV.filter((item) => allowed.has(item.key));
}

const ITEM_BASE = 'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition';
const ITEM_ACTIVE = 'bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300';
const ITEM_IDLE = 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800';

function NavList({
  keys,
  onNavigate,
  onPendingChange,
}: {
  keys: readonly AgencyNavKey[];
  /** Clique num item (`sameUrl`: o item leva à tela que já está aberta, sem nada a esperar). */
  onNavigate?: (sameUrl: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const pathname = usePathname();
  return (
    <ul className="space-y-1">
      {itemsFor(keys).map((item) => {
        const active = isNavItemActive(item, pathname);
        return (
          <li key={item.key}>
            <NavLink
              href={item.href}
              icon={item.icon}
              iconClassName="shrink-0"
              aria-current={active ? 'page' : undefined}
              className={cn(ITEM_BASE, active ? ITEM_ACTIVE : ITEM_IDLE)}
              onClick={() =>
                onNavigate?.(item.href === `${window.location.pathname}${window.location.search}`)
              }
              onPendingChange={onPendingChange}
            >
              <span className="truncate">{item.label}</span>
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}

/** Menu da barra lateral (≥ 1024 px). */
export function AgencySidebarNav({ keys }: { keys: readonly AgencyNavKey[] }) {
  return (
    <nav className="mt-4 flex-1 overflow-y-auto" aria-label="Navegação principal">
      <NavList keys={keys} />
    </nav>
  );
}

/** Título da tela no cabeçalho do celular: o item ativo do menu. */
export function AgencyMobileTitle({
  keys,
  fallback = 'Painel da agência',
}: {
  keys: readonly AgencyNavKey[];
  fallback?: string;
}) {
  const pathname = usePathname();
  return (
    <p className="truncate text-xs text-slate-500 dark:text-slate-400">
      {activeNavLabel(itemsFor(keys), pathname, fallback)}
    </p>
  );
}

/**
 * Barra inferior (< 1024 px): os 4 primeiros itens que o usuário pode abrir
 * (Painel, Clientes, Calendário, Aprovações para quem pode tudo).
 */
export function AgencyBottomNav({ keys }: { keys: readonly AgencyNavKey[] }) {
  const pathname = usePathname();
  const items = agencyBottomNav(itemsFor(keys));
  return (
    <nav
      aria-label="Navegação inferior"
      data-testid="bottom-nav"
      className="pb-safe fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-slate-200 bg-white lg:hidden dark:border-slate-800 dark:bg-slate-900"
    >
      {items.map((item) => {
        const active = isNavItemActive(item, pathname);
        return (
          <NavLink
            key={item.key}
            href={item.href}
            icon={item.icon}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium',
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
 * Menu completo no celular (ícone `menu` do cabeçalho): leva a todas as
 * áreas que a barra inferior não mostra. No Laravel, abaixo de 1024 px não
 * havia como chegar a Biblioteca, Tarefas, Relatórios, Integrações e
 * Configurações (TELAS-207).
 */
export function AgencyMenuDrawer({
  keys,
  agencyName,
  userName,
  roleLabel,
}: {
  keys: readonly AgencyNavKey[];
  agencyName: string;
  userName: string;
  roleLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  /** Houve espera desde o toque (a gaveta fecha quando ela termina: a tela nova chegou). */
  const waited = useRef(false);

  // Fecha ao trocar de página (inclusive pelo botão voltar).
  useEffect(() => {
    if (pathname) {
      setOpen(false);
    }
  }, [pathname]);

  // A gaveta continua aberta enquanto a tela tocada não chega, com o item indicando a espera e o
  // foco nele (ARQUITETURA §15, "Espera na navegação"); fechava no toque e a tela antiga ficava,
  // sem sinal nenhum. Fecha quando a espera termina, mesmo sem trocar de caminho.
  const onPendingChange = useCallback((pending: boolean) => {
    if (pending) {
      waited.current = true;
    } else if (waited.current) {
      waited.current = false;
      setOpen(false);
    }
  }, []);

  return (
    <DialogRoot open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
        aria-label="Abrir menu"
        title="Menu"
      >
        <Menu aria-hidden="true" size={20} strokeWidth={1.7} />
      </DialogTrigger>
      <DialogContent title={agencyName} side="left">
        <p className="text-xs text-slate-500 dark:text-slate-400">Painel da agência</p>
        <nav className="mt-4 flex-1 overflow-y-auto" aria-label="Menu">
          <NavList
            keys={keys}
            onNavigate={(sameUrl) => {
              // A tela que já está aberta: nada a esperar.
              if (sameUrl) {
                setOpen(false);
              }
            }}
            onPendingChange={onPendingChange}
          />
        </nav>
        <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
          <p className="px-3 text-sm font-medium [overflow-wrap:anywhere]">{userName}</p>
          <p className="px-3 text-xs text-slate-500 dark:text-slate-400">{roleLabel}</p>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
