import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';

/**
 * Campos de formulário com as classes do Laravel (`.input`, `.label`) e o
 * erro abaixo do campo (`@error` → `<p class="text-rose-600">`). O id do erro
 * vai em `aria-describedby` e o campo ganha `aria-invalid`: na recusa com erro
 * de campo, o foco vai ao primeiro campo inválido e o leitor de tela lê o erro
 * junto (`field-error-focus.ts`, ARQUITETURA §15). O erro usa `text-rose-700`
 * no claro (o `rose-600` do Laravel dá 4,33:1 sobre o `slate-50` do painel da
 * fila do portal; o `rose-700` passa de 4,5:1 sobre branco e cinza-claro).
 */

export function Label({ className, ...props }: ComponentProps<'label'>) {
  // biome-ignore lint/a11y/noLabelWithoutControl: o controle é ligado por htmlFor em quem usa
  return <label className={cn('label', className)} {...props} />;
}

export function errorId(fieldId: string): string {
  return `${fieldId}-erro`;
}

export function FieldError({ id, messages }: { id: string; messages?: readonly string[] }) {
  const first = messages?.[0];
  if (first === undefined) {
    return null;
  }
  return (
    // A mensagem pode trazer dado do usuário sem espaço (nome de arquivo): quebra em vez de alargar a tela.
    <p
      id={errorId(id)}
      className="mt-1.5 min-w-0 text-sm text-rose-700 [overflow-wrap:anywhere] dark:text-rose-400"
    >
      {first}
    </p>
  );
}

/** Atributos de acessibilidade para um campo com (ou sem) erro. */
export function fieldA11y(id: string, messages?: readonly string[]) {
  const invalid = messages !== undefined && messages.length > 0;
  return {
    id,
    'aria-invalid': invalid || undefined,
    'aria-describedby': invalid ? errorId(id) : undefined,
  } as const;
}

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn('input', className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea className={cn('input min-h-24', className)} {...props} />;
}

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cn('input pr-8', className)} {...props} />;
}

export interface CheckboxProps extends Omit<ComponentProps<'input'>, 'type'> {
  label: ReactNode;
}

export function Checkbox({ label, className, id, ...props }: CheckboxProps) {
  return (
    <label
      htmlFor={id}
      className={cn(
        'flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300',
        className,
      )}
    >
      <input
        id={id}
        type="checkbox"
        className="size-4 rounded border-slate-300 accent-brand-600 focus-visible:outline-brand-600"
        {...props}
      />
      {label}
    </label>
  );
}

export interface FieldProps {
  id: string;
  label: ReactNode;
  errors?: readonly string[];
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** Rótulo + controle + dica + erro, no espaçamento das telas do Laravel. */
export function Field({ id, label, errors, hint, className, children }: FieldProps) {
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint !== undefined && (
        <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">{hint}</p>
      )}
      <FieldError id={id} messages={errors} />
    </div>
  );
}
