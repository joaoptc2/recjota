'use client';

import { type ComponentProps, type ReactNode, useState } from 'react';
import { Button, type ButtonVariant } from '@/components/ui/button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { ActionForm } from './action-form';

/**
 * Botão que abre um diálogo com um formulário curto ("Reabrir seleção", "Registrar escolha pela
 * agência", "Excluir galeria"…). O diálogo fecha no sucesso (o aviso vai para o topo da página) e
 * fica aberto na recusa, com o erro junto do campo. O foco volta ao botão que abriu.
 *
 * `hideTrigger` tira só o botão e mantém o diálogo montado: quando o sucesso da própria ação faz o
 * botão sumir ("Apagar fotos agora" depois de apagar tudo), a página relida chega junto com o
 * retorno, e desmontar o formulário ali perderia o aviso do topo ("42 fotos apagadas do servidor.").
 */
export function ActionFormDialog({
  triggerLabel,
  triggerVariant = 'secondary',
  triggerClassName = 'px-3 py-1.5 text-xs',
  title,
  description,
  disabled = false,
  hideTrigger = false,
  ...form
}: Omit<ComponentProps<typeof ActionForm>, 'onSuccess'> & {
  triggerLabel: ReactNode;
  triggerVariant?: ButtonVariant;
  triggerClassName?: string;
  title: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  hideTrigger?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DialogRoot open={open} onOpenChange={setOpen}>
      {hideTrigger ? null : (
        <DialogTrigger asChild>
          <Button variant={triggerVariant} className={triggerClassName} disabled={disabled}>
            {triggerLabel}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent title={title} description={description}>
        <div className="mt-4">
          <ActionForm {...form} onSuccess={() => setOpen(false)} />
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
