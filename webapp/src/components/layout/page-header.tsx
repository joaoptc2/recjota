import type { ReactNode } from 'react';
import { cn } from '@/components/ui/cn';

/**
 * Título e subtítulo da tela. No painel o título fica no cabeçalho do
 * celular e o `h1` só aparece a partir de 1024 px (TELAS-021) — continua no
 * HTML para o leitor de tela; o subtítulo aparece sempre (no Laravel sumia no
 * celular, TELAS-208). No portal o título aparece sempre (TELAS-028).
 */
export function PageHeader({
  title,
  subtitle,
  variant = 'agency',
  actions,
  className,
  titleOnMobile = false,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  variant?: 'agency' | 'portal';
  actions?: ReactNode;
  className?: string;
  /**
   * Telas de um registro (cliente, post): o cabeçalho do celular mostra a
   * área ("Clientes"), então o título (o nome do registro) aparece também
   * abaixo de 1024 px.
   */
  titleOnMobile?: boolean;
}) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-3', className)}>
      {/* Título e subtítulo levam dado do usuário (o nome do cliente, até 255 caracteres
          sem espaço): quebram em qualquer ponto em vez de alargar a página. */}
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <h1
          className={cn(
            'font-semibold tracking-tight',
            variant === 'portal'
              ? 'text-xl'
              : titleOnMobile
                ? 'text-xl lg:text-2xl'
                : 'sr-only text-2xl lg:not-sr-only',
          )}
        >
          {title}
        </h1>
        {subtitle !== undefined && (
          <p
            className={cn(
              'text-sm text-slate-500 dark:text-slate-400',
              variant === 'agency' && !titleOnMobile ? 'lg:mt-1' : 'mt-1',
            )}
          >
            {subtitle}
          </p>
        )}
      </div>
      {actions !== undefined && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}
