'use client';

import { type ComponentProps, type ReactNode, useState } from 'react';
import { Button, type ButtonVariant } from '@/components/ui/button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { ActionForm } from './action-form';

/**
 * Botão que abre um diálogo com um formulário curto ("Reabrir seleção", "Registrar escolha pela
 * agência", "Excluir galeria"…). O diálogo fecha no sucesso (o aviso vai para o topo da página) e
 * fica aberto na recusa, com o erro junto do campo. O foco volta ao botão que abriu.
 */
export function ActionFormDialog({
  triggerLabel,
  triggerVariant = 'secondary',
  triggerClassName = 'px-3 py-1.5 text-xs',
  title,
  description,
  disabled = false,
  ...form
}: Omit<ComponentProps<typeof ActionForm>, 'onSuccess'> & {
  triggerLabel: ReactNode;
  triggerVariant?: ButtonVariant;
  triggerClassName?: string;
  title: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DialogRoot open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={triggerVariant} className={triggerClassName} disabled={disabled}>
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent title={title} description={description}>
        <div className="mt-4">
          <ActionForm {...form} onSuccess={() => setOpen(false)} />
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
