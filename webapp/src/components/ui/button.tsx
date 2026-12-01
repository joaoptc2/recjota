import NextLink from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';

/**
 * Botões com as classes do Laravel (`.btn-primary`, `.btn-secondary`,
 * TELAS-046) e duas variantes novas (perigo para ação destrutiva, discreto
 * para ícone). Servem em Server e Client Components.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  danger: 'btn-danger',
  ghost: 'btn-ghost',
};

export function buttonClasses(
  variant: ButtonVariant = 'primary',
  options: { block?: boolean; className?: string } = {},
): string {
  return cn(VARIANT_CLASS[variant], options.block && 'w-full', options.className);
}

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant;
  /** Largura total (formulários das telas públicas). */
  block?: boolean;
  /** Mostra o texto de espera e desabilita o botão. */
  pending?: boolean;
  pendingLabel?: ReactNode;
}

export function Button({
  variant = 'primary',
  block,
  pending = false,
  pendingLabel = 'Enviando…',
  className,
  children,
  disabled,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClasses(variant, { block, className })}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      {...props}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}

export interface LinkButtonProps extends ComponentProps<typeof NextLink> {
  variant?: ButtonVariant;
  block?: boolean;
}

/** Link com cara de botão ("Voltar ao login", ação do estado vazio). */
export function LinkButton({ variant = 'primary', block, className, ...props }: LinkButtonProps) {
  return <NextLink className={buttonClasses(variant, { block, className })} {...props} />;
}
