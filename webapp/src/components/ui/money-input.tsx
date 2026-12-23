'use client';

import { type ReactNode, useState } from 'react';
import { centsToInput, parseBrlToCents } from '@/shared/rules/money';
import { cn } from './cn';
import { FieldError, fieldA11y, Label } from './form';

/**
 * Campo de dinheiro em reais (ESPEC-FASES-2-4, A.9 e A.19): aceita "1.234,56", "1234,56",
 * "R$ 1.234,56" e "1234", com o "R$" à vista na frente. Ao sair do campo confere com
 * `parseBrlToCents` e mostra a mesma mensagem que o servidor daria ("Não entendemos o valor
 * "12.5". Use vírgula para os centavos, como em 12,50."), sem esperar o envio; valor certo fica
 * escrito como o servidor guarda ("40,00"). O servidor confere de novo (o Zod usa a mesma
 * função): o campo só adianta o aviso. Vazio vale como "sem valor" (quem exige diz no Zod).
 * `inputmode="decimal"` abre o teclado numérico com vírgula no celular.
 */
export interface MoneyInputProps {
  id: string;
  name: string;
  label: ReactNode;
  defaultValue?: string;
  /** Erros do servidor para o campo. */
  errors?: readonly string[];
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
}

export function MoneyInput({
  id,
  name,
  label,
  defaultValue = '',
  errors,
  hint,
  disabled,
  className,
  placeholder = '0,00',
}: MoneyInputProps) {
  const [value, setValue] = useState(defaultValue);
  const [localError, setLocalError] = useState<string | null>(null);
  const shown = localError !== null ? [localError] : errors;

  function check() {
    const text = value.trim();
    if (text === '') {
      setLocalError(null);
      return;
    }
    const parsed = parseBrlToCents(text);
    if (!parsed.ok) {
      setLocalError(parsed.message);
      return;
    }
    setLocalError(null);
    setValue(centsToInput(parsed.cents));
  }

  return (
    <div className={cn('min-w-0', className)}>
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-500 dark:text-slate-400"
        >
          R$
        </span>
        <input
          {...fieldA11y(id, shown)}
          name={name}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          placeholder={placeholder}
          value={value}
          onChange={(event) => {
            setValue(event.currentTarget.value);
            if (localError !== null) {
              setLocalError(null);
            }
          }}
          onBlur={check}
          className="input pl-10 tabular-nums"
          data-money-input=""
        />
      </div>
      {hint !== undefined && (
        <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">{hint}</p>
      )}
      <FieldError id={id} messages={shown} />
    </div>
  );
}
