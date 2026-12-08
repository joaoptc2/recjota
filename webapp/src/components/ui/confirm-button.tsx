'use client';

import { type ReactNode, useState, useTransition } from 'react';
import { Button, type ButtonVariant } from './button';
import { DialogClose, DialogContent, DialogRoot, DialogTrigger } from './dialog';

/**
 * Botão de ação destrutiva que pede confirmação antes de agir (substitui o
 * `wire:confirm`/`confirm()` do Laravel, TELAS-091, sem handler inline — o
 * CSP com nonce não permite). `onConfirm` costuma chamar uma Server Action;
 * enquanto ela roda, o botão mostra o texto de espera.
 */
export interface ConfirmButtonProps {
  /** Texto do botão que abre a confirmação. */
  children: ReactNode;
  /** Pergunta: "Desativar Gabriel? A pessoa perde o acesso imediatamente." */
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: ReactNode;
  cancelLabel?: ReactNode;
  pendingLabel?: ReactNode;
  variant?: ButtonVariant;
  /** Variante do botão de confirmar (padrão: perigo). */
  confirmVariant?: ButtonVariant;
  className?: string;
  disabled?: boolean;
  onConfirm: () => unknown | Promise<unknown>;
}

export function ConfirmButton({
  children,
  title,
  description,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  pendingLabel = 'Aguarde…',
  variant = 'secondary',
  confirmVariant = 'danger',
  className,
  disabled,
  onConfirm,
}: ConfirmButtonProps) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      await onConfirm();
      setOpen(false);
    });
  }

  return (
    <DialogRoot open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <DialogTrigger asChild>
        {/* Focável mesmo indisponível: o diálogo devolve o foco a ele ao fechar, e a ação
            pode tê-lo deixado indisponível (a seleção esvaziou depois de excluir). */}
        <Button variant={variant} className={className} disabled={disabled} focusableWhenDisabled>
          {children}
        </Button>
      </DialogTrigger>
      <DialogContent title={title} description={description}>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              {cancelLabel}
            </Button>
          </DialogClose>
          <Button
            variant={confirmVariant}
            pending={pending}
            pendingLabel={pendingLabel}
            onClick={confirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
