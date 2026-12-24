'use client';

import { useState } from 'react';
import { DEFAULT_PRIMARY_COLOR } from '@/shared/rules/color';
import { cn } from './cn';
import { FieldError, fieldA11y, Label } from './form';

const HEX6 = /^#[0-9a-fA-F]{6}$/;

/**
 * Cor em `#RRGGBB`: seletor de cor (`aria-label="Escolher cor"`) ligado a um
 * campo de texto monoespaçado (placeholder e máx. 7), como em Configurações
 * do Laravel (CLIENTES-157). O texto é o que vai no formulário; o seletor só
 * o preenche (e mostra o placeholder enquanto o texto não é uma cor).
 */
export function ColorField({
  id,
  label,
  name = id,
  defaultValue,
  placeholder = DEFAULT_PRIMARY_COLOR,
  errors,
  hint,
  optional = false,
  className,
}: {
  id: string;
  label: string;
  name?: string;
  defaultValue: string;
  placeholder?: string;
  errors?: readonly string[];
  hint?: string;
  optional?: boolean;
  className?: string;
}) {
  const [value, setValue] = useState(defaultValue);
  const swatch = HEX6.test(value)
    ? value
    : HEX6.test(placeholder)
      ? placeholder
      : DEFAULT_PRIMARY_COLOR;
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={swatch.toLowerCase()}
          onChange={(event) => setValue(event.target.value.toUpperCase())}
          className="size-10 shrink-0 cursor-pointer rounded border border-slate-300 bg-transparent p-0.5 dark:border-slate-700"
          aria-label="Escolher cor"
        />
        <input
          {...fieldA11y(id, errors)}
          name={name}
          type="text"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className={cn('input font-mono')}
          placeholder={placeholder}
          maxLength={7}
          required={!optional}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {hint !== undefined && (
        <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">{hint}</p>
      )}
      <FieldError id={id} messages={errors} />
    </div>
  );
}
