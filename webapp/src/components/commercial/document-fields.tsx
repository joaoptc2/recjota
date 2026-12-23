'use client';

import type { ReactNode } from 'react';
import { Checkbox, Field, fieldA11y, Input, Select, Textarea } from '@/components/ui/form';

/** Erros por id do campo da tela (os caminhos do Zod já convertidos). */
export type Errors = Record<string, readonly string[]>;

/**
 * Campos controlados dos editores do orçamento e do contrato (passo C10b): rótulo, dica e erro
 * ligados ao campo (`aria-invalid`, `aria-describedby`), 16 px no celular (o tema do `.input`).
 */

export function TextField({
  id,
  label,
  value,
  onChange,
  errors,
  hint,
  multiline = false,
  inputMode,
  type = 'text',
  maxLength,
  autoComplete,
  className,
}: {
  id: string;
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  errors: Errors;
  hint?: ReactNode;
  multiline?: boolean;
  inputMode?: 'decimal' | 'numeric' | 'email' | 'tel' | 'text';
  type?: 'text' | 'email' | 'tel' | 'date';
  maxLength?: number;
  autoComplete?: string;
  className?: string;
}) {
  const messages = errors[id];
  return (
    <Field id={id} label={label} errors={messages} hint={hint} className={className}>
      {multiline ? (
        <Textarea
          {...fieldA11y(id, messages)}
          value={value}
          maxLength={maxLength}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          {...fieldA11y(id, messages)}
          type={type}
          value={value}
          inputMode={inputMode}
          maxLength={maxLength}
          autoComplete={autoComplete ?? 'off'}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

export function SelectField<V extends string>({
  id,
  label,
  value,
  options,
  onChange,
  errors,
  className,
}: {
  id: string;
  label: ReactNode;
  value: V;
  options: ReadonlyArray<{ value: V; label: string }>;
  onChange: (value: V) => void;
  errors: Errors;
  className?: string;
}) {
  return (
    <Field id={id} label={label} errors={errors[id]} className={className}>
      <Select
        {...fieldA11y(id, errors[id])}
        value={value}
        onChange={(event) => onChange(event.target.value as V)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function CheckField({
  id,
  label,
  checked,
  onChange,
  errors,
  hint,
}: {
  id: string;
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  errors: Errors;
  hint?: ReactNode;
}) {
  const messages = errors[id];
  return (
    <div>
      <Checkbox
        id={id}
        label={label}
        checked={checked}
        aria-invalid={messages !== undefined || undefined}
        aria-describedby={messages !== undefined ? `${id}-erro` : undefined}
        onChange={(event) => onChange(event.target.checked)}
        className="min-h-11"
      />
      {hint !== undefined && <p className="text-xs text-slate-600 dark:text-slate-400">{hint}</p>}
      {messages?.[0] !== undefined && (
        <p id={`${id}-erro`} className="mt-1 text-sm text-rose-700 dark:text-rose-400">
          {messages[0]}
        </p>
      )}
    </div>
  );
}
