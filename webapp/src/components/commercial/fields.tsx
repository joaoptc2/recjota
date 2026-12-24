import type { ReactNode } from 'react';
import { Field, fieldA11y, Input, Textarea } from '@/components/ui/form';

/**
 * Campo de texto dos formulários do Comercial (Configurações › Comercial, catálogo, contatos):
 * rótulo, controle, dica e erro com `aria-describedby`/`aria-invalid` (`fieldA11y`). Sem
 * `required` nativo (os formulários têm `noValidate`; quem exige é o Zod no servidor e o erro
 * volta embaixo do campo).
 */
export function TextField({
  id,
  name,
  label,
  defaultValue,
  errors,
  hint,
  kind = 'text',
  maxLength,
  required = false,
  autoComplete = 'off',
  inputMode,
  placeholder,
  className,
  rows,
}: {
  id: string;
  name: string;
  label: ReactNode;
  defaultValue: string;
  errors?: readonly string[];
  hint?: ReactNode;
  kind?: 'text' | 'email' | 'tel' | 'url' | 'textarea';
  maxLength?: number;
  required?: boolean;
  autoComplete?: string;
  inputMode?: 'text' | 'numeric' | 'decimal' | 'email' | 'tel' | 'url';
  placeholder?: string;
  className?: string;
  rows?: number;
}) {
  const common = {
    ...fieldA11y(id, errors),
    name,
    maxLength,
    placeholder,
    defaultValue,
    'aria-required': required ? ('true' as const) : undefined,
  };
  return (
    <Field id={id} label={label} errors={errors} hint={hint} className={className}>
      {kind === 'textarea' ? (
        <Textarea {...common} rows={rows ?? 4} />
      ) : (
        <Input {...common} type={kind} autoComplete={autoComplete} inputMode={inputMode} />
      )}
    </Field>
  );
}
