'use client';

import { type ChangeEvent, type Ref, useId, useRef, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { OTP_LENGTH, sanitizeOtp } from '@/shared/rules/otp';

export interface OtpInputProps {
  id?: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  /** Rótulo visível (o `<label>` do campo). */
  label: string;
  invalid?: boolean;
  /** Ids do texto de ajuda e do erro (`aria-describedby`). */
  describedBy?: string;
  autoFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

/**
 * Campo do código por e-mail (ESPEC-FASES-2-4, A.5 e A.19; passo C11a): um único `<input>` de
 * verdade — `inputmode="numeric"`, `autocomplete="one-time-code"` (o teclado numérico e a sugestão
 * do código no celular), texto de 16 px (o iOS não amplia a tela) — por cima de seis caixas que só
 * desenham os números. Assim o leitor de tela lê um campo só, com o rótulo e o valor ("Código de 6
 * números, 4 8 2"), colar funciona em qualquer caixa (o código inteiro, com espaço ou traço, entra
 * de uma vez) e a caixa da vez anda sozinha a cada número (o "auto-avançar"), sem mover o foco
 * entre seis campos. Apagar volta uma caixa. A caixa da vez ganha o anel de foco quando o campo
 * está focado; caixas com borda de 3:1 sobre o fundo, 48 px de altura.
 */
export function OtpInput({
  id,
  name,
  value,
  onChange,
  label,
  invalid = false,
  describedBy,
  autoFocus = false,
  inputRef,
}: OtpInputProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const localRef = useRef<HTMLInputElement | null>(null);
  const [focused, setFocused] = useState(false);
  const digits = sanitizeOtp(value);
  const active = Math.min(digits.length, OTP_LENGTH - 1);

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    onChange(sanitizeOtp(event.target.value));
  }

  function setRefs(element: HTMLInputElement | null) {
    localRef.current = element;
    if (typeof inputRef === 'function') {
      inputRef(element);
    } else if (inputRef !== null && inputRef !== undefined) {
      (inputRef as { current: HTMLInputElement | null }).current = element;
    }
  }

  return (
    <div className="w-full max-w-[22rem]">
      <label htmlFor={fieldId} className="label">
        {label}
      </label>
      <div className="relative" data-testid="otp-input">
        <div aria-hidden="true" className="grid grid-cols-6 gap-1.5 sm:gap-2">
          {Array.from({ length: OTP_LENGTH }, (_, index) => {
            const digit = digits[index] ?? '';
            const isActive = focused && index === active && digits.length < OTP_LENGTH;
            return (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: as seis caixas são fixas, na ordem
                key={index}
                className={cn(
                  'flex h-12 min-w-0 items-center justify-center rounded-md border bg-white font-mono text-xl font-semibold text-slate-950 dark:bg-slate-900 dark:text-slate-50',
                  invalid
                    ? 'border-rose-700 dark:border-rose-400'
                    : 'border-slate-500 dark:border-slate-400',
                  isActive && 'ring-2 ring-brand-600 ring-offset-1 dark:ring-brand-400',
                  focused &&
                    digits.length === OTP_LENGTH &&
                    index === OTP_LENGTH - 1 &&
                    'ring-2 ring-brand-600 ring-offset-1 dark:ring-brand-400',
                )}
                data-testid="otp-box"
              >
                {digit}
                {isActive && digit === '' && (
                  <span className="h-6 w-px animate-pulse bg-slate-950 motion-reduce:animate-none dark:bg-slate-50" />
                )}
              </div>
            );
          })}
        </div>
        <input
          ref={setRefs}
          id={fieldId}
          name={name}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          spellCheck={false}
          value={digits}
          onChange={handleChange}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          // biome-ignore lint/a11y/noAutofocus: o passo 2 abre para digitar o código (o foco vai ao campo)
          autoFocus={autoFocus}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className="absolute inset-0 h-full w-full cursor-text appearance-none border-0 bg-transparent text-base text-transparent caret-transparent outline-none selection:bg-transparent focus:outline-none"
          data-testid="otp-field"
        />
      </div>
    </div>
  );
}
