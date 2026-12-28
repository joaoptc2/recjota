'use client';

import { type ReactNode, useRef, useState, useTransition } from 'react';
import {
  ConnectionLostAlert,
  connectionFailureKind,
  connectionLostText,
} from '@/components/feedback/action-connection';
import { ACTION_CONNECTION_MESSAGES, type ConnectionMessages } from '@/shared/rules/connection';
import { Button, type ButtonVariant } from './button';
import { DialogClose, DialogContent, DialogRoot, DialogTrigger } from './dialog';

/**
 * Botão de ação destrutiva que pede confirmação antes de agir (substitui o
 * `wire:confirm`/`confirm()` do Laravel, TELAS-091, sem handler inline — o
 * CSP com nonce não permite). `onConfirm` costuma chamar uma Server Action;
 * enquanto ela roda, o botão mostra o texto de espera.
 *
 * Se `onConfirm` lançar uma falha de comunicação (sem conexão, ou a resposta
 * que não é da Server Action, como o 502 do proxy no deploy), o diálogo
 * continua aberto com o aviso junto dos botões, que recebe o foco, em vez de
 * a tela inteira virar o "Erro 500" (ARQUITETURA, seção 15). O ideal é o
 * chamador tratar com `callActionSafely` e mostrar a recusa onde fizer
 * sentido; esta é a rede de segurança. Outro erro segue para a borda de cima.
 *
 * Ao fechar, o foco volta ao botão que abriu **sem rolar a página** (revisão E5,
 * CONFIG-AVISO-FORA-DA-TELA-390; ARQUITETURA §15): o Radix devolve o foco com um `focus()`
 * simples, que rolava a página de volta até o botão — no celular, com a linha no fim da lista,
 * o aviso do topo que o `PageFeedbackProvider` acabara de trazer para a tela voltava a ficar
 * acima da área visível (e, quando a ação tirava o botão da tela, o foco ia para o aviso sem
 * que ninguém o visse). O aviso fica onde a pessoa o vê; o foco, no controle que ela escolheu
 * (ou no aviso, se o botão saiu da tela).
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
  /** O aviso quando `onConfirm` não chega ao servidor (padrão: o dos botões de lista). */
  connectionLostMessage?: string | ConnectionMessages;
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
  connectionLostMessage = ACTION_CONNECTION_MESSAGES,
}: ConfirmButtonProps) {
  const [open, setOpen] = useState(false);
  const [lost, setLost] = useState<{ message: string; key: number } | null>(null);
  const [pending, startTransition] = useTransition();
  const triggerRef = useRef<HTMLButtonElement>(null);

  function confirm() {
    setLost(null);
    startTransition(async () => {
      try {
        await onConfirm();
      } catch (error) {
        const kind = connectionFailureKind(error);
        if (kind === null) {
          throw error;
        }
        setLost({ message: connectionLostText(kind, connectionLostMessage), key: Date.now() });
        return;
      }
      setOpen(false);
    });
  }

  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (!pending) {
          setOpen(next);
          setLost(null);
        }
      }}
    >
      <DialogTrigger asChild>
        {/* Focável mesmo indisponível: o diálogo devolve o foco a ele ao fechar, e a ação
            pode tê-lo deixado indisponível (a seleção esvaziou depois de excluir). */}
        <Button
          ref={triggerRef}
          variant={variant}
          className={className}
          disabled={disabled}
          focusableWhenDisabled
        >
          {children}
        </Button>
      </DialogTrigger>
      <DialogContent
        title={title}
        description={description}
        onCloseAutoFocus={(event) => {
          // No lugar do `focus()` do Radix, que rola até o botão e tira da tela o aviso do topo.
          // O botão que saiu da tela (a linha relida) não recebe nada: o resgate do
          // `PageFeedbackProvider` leva o foco ao aviso.
          event.preventDefault();
          const trigger = triggerRef.current;
          if (trigger?.isConnected) {
            trigger.focus({ preventScroll: true });
          }
        }}
      >
        {lost !== null && (
          <div className="mt-4">
            <ConnectionLostAlert key={lost.key}>{lost.message}</ConnectionLostAlert>
          </div>
        )}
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
