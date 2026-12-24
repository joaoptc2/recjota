'use client';

import { useFormStatus } from 'react-dom';
import { Button, type ButtonProps } from './button';

/**
 * Botão de envio que fica desabilitado e mostra "Enviando…" enquanto a
 * Server Action do formulário roda (substitui o `wire:loading` do Livewire).
 */
export function SubmitButton({ pending, ...props }: Omit<ButtonProps, 'type'>) {
  const status = useFormStatus();
  return <Button type="submit" pending={pending || status.pending} {...props} />;
}
