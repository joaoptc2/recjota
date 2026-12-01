import { LogOut } from 'lucide-react';
import { sair } from '@/app/_actions/auth';
import { cn } from '@/components/ui/cn';

/**
 * Botão "Sair" (TELAS-004, AUTH-192): formulário com a Server Action que
 * apaga a sessão e volta para /entrar. `icon` = só o ícone com
 * `aria-label="Sair"` (cabeçalho do celular e do portal).
 */
export function LogoutButton({
  variant = 'full',
  className,
}: {
  variant?: 'full' | 'icon';
  className?: string;
}) {
  return (
    <form action={sair}>
      <button
        type="submit"
        aria-label={variant === 'icon' ? 'Sair' : undefined}
        title={variant === 'icon' ? 'Sair' : undefined}
        className={cn(
          'flex items-center gap-2 rounded-lg text-sm text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800',
          variant === 'icon' ? 'p-2' : 'px-3 py-2',
          className,
        )}
      >
        <LogOut aria-hidden="true" size={20} strokeWidth={1.7} />
        {variant === 'full' && 'Sair'}
      </button>
    </form>
  );
}
