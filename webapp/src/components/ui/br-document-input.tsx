'use client';

import { type ComponentProps, useState } from 'react';
import {
  type BrDocumentAccepts,
  brDocumentPlaceholder,
  formatBrDocumentOnBlur,
} from '@/shared/rules/br-document';
import { cn } from './cn';

/** Cabe "12.ABC.345/01DE-35" (18) colado com espaços em volta e sobra para o servidor dizer o que falta. */
export const BR_DOCUMENT_INPUT_MAX = 24;

export interface BrDocumentInputProps
  extends Omit<
    ComponentProps<'input'>,
    'type' | 'inputMode' | 'value' | 'defaultValue' | 'onChange' | 'autoCapitalize'
  > {
  /** O que o campo aceita: os dois (CNPJ primeiro), só CNPJ ou só CPF. */
  accepts?: BrDocumentAccepts;
  /** Campo controlado (editor do orçamento): o valor e quem recebe a mudança. */
  value?: string;
  onValueChange?: (value: string) => void;
  /** Campo de formulário comum (com `name`): o valor inicial. */
  defaultValue?: string;
}

/**
 * Campo de CNPJ ou CPF (ESPEC-FASE-5, D-D2; padrão adotado: máscara ao sair do campo, não durante a
 * digitação, que pula o cursor no Android). Aceita o número colado com ou sem pontuação e, ao sair
 * do campo, formata quando o documento é válido para o campo ("12.345.678/0001-95", letras do CNPJ
 * novo em maiúsculas); o resto fica como a pessoa escreveu e o servidor diz o que falta.
 *
 * Onde aceita CNPJ, o teclado é de texto (`inputMode="text"`, maiúsculas, sem corretor nem
 * preenchimento automático): o CNPJ alfanumérico (IN RFB 2.229/2024) tem letras, que o teclado
 * numérico do celular não digita. Só no campo de CPF o teclado é numérico.
 */
export function BrDocumentInput({
  accepts = 'any',
  value,
  onValueChange,
  defaultValue = '',
  onBlur,
  className,
  placeholder,
  maxLength = BR_DOCUMENT_INPUT_MAX,
  ...props
}: BrDocumentInputProps) {
  const [ownValue, setOwnValue] = useState(defaultValue);
  const controlled = value !== undefined;
  const current = controlled ? value : ownValue;
  const cpfOnly = accepts === 'cpf';

  function change(next: string) {
    if (!controlled) {
      setOwnValue(next);
    }
    onValueChange?.(next);
  }

  return (
    <input
      {...props}
      type="text"
      inputMode={cpfOnly ? 'numeric' : 'text'}
      autoCapitalize={cpfOnly ? 'off' : 'characters'}
      autoCorrect="off"
      spellCheck={false}
      autoComplete="off"
      maxLength={maxLength}
      placeholder={placeholder ?? brDocumentPlaceholder(accepts)}
      value={current}
      onChange={(event) => change(event.currentTarget.value)}
      onBlur={(event) => {
        const formatted = formatBrDocumentOnBlur(event.currentTarget.value, accepts);
        if (formatted !== event.currentTarget.value) {
          change(formatted);
        }
        onBlur?.(event);
      }}
      className={cn('input', className)}
      data-br-document-input={accepts}
    />
  );
}
