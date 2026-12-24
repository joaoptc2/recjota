'use client';

import { Moon, Sun } from 'lucide-react';
import { cn } from '@/components/ui/cn';
import { nextThemePreference, THEME_STORAGE_KEY } from '@/shared/theme';

/**
 * Botão "Alternar tema claro e escuro" (TELAS-042): grava a preferência e
 * aplica na hora. O ícone segue o tema pela classe `dark` (CSS), então não
 * há diferença entre o HTML do servidor e o do navegador.
 */
export function ThemeToggle({ className }: { className?: string }) {
  function toggle() {
    const root = document.documentElement;
    const next = nextThemePreference(root.classList.contains('dark'));
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Sem localStorage (modo privado restrito): vale só até recarregar.
    }
    root.classList.toggle('dark', next === 'dark');
    root.style.colorScheme = next;
  }

  return (
    <button
      type="button"
      onClick={toggle}
      className={cn(
        'rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800',
        className,
      )}
      aria-label="Alternar tema claro e escuro"
      title="Alternar tema claro e escuro"
      data-testid="theme-toggle"
    >
      <Sun aria-hidden="true" size={20} strokeWidth={1.7} className="dark:hidden" />
      <Moon aria-hidden="true" size={20} strokeWidth={1.7} className="hidden dark:block" />
    </button>
  );
}
