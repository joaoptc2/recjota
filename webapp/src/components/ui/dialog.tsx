'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * Diálogo acessível (Radix): foco preso, Esc fecha, título e descrição
 * ligados por ARIA. No celular abre como folha a partir de baixo; no
 * desktop, centralizado. `side="left"` vira gaveta (menu do painel).
 * Título e descrição costumam levar dado do usuário (nome de arquivo, de
 * pasta): palavra longa sem espaço quebra em qualquer ponto, em vez de
 * empurrar o botão de fechar para fora da tela no celular.
 */

export const DialogRoot = RadixDialog.Root;
export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;

export interface DialogContentProps {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  side?: 'center' | 'left';
  className?: string;
  /** Esconde o título visualmente (continua para o leitor de tela). */
  hideTitle?: boolean;
  /**
   * Para onde vai o foco ao fechar (o Radix devolve ao botão que abriu): quem
   * sabe que esse botão saiu da tela chama `event.preventDefault()` e foca
   * outro elemento.
   */
  onCloseAutoFocus?: (event: Event) => void;
}

export function DialogContent({
  title,
  description,
  children,
  side = 'center',
  className,
  hideTitle = false,
  onCloseAutoFocus,
}: DialogContentProps) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px]" />
      <RadixDialog.Content
        onCloseAutoFocus={onCloseAutoFocus}
        className={cn(
          'fixed z-50 bg-white shadow-xl focus:outline-none dark:bg-slate-900',
          side === 'left'
            ? 'inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col p-4'
            : 'inset-x-0 bottom-0 max-h-[90dvh] overflow-y-auto rounded-t-2xl p-5 sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl',
          className,
        )}
      >
        <div className="flex items-start justify-between gap-4">
          <RadixDialog.Title
            className={cn(
              'min-w-0 flex-1 text-base font-semibold tracking-tight [overflow-wrap:anywhere]',
              hideTitle && 'sr-only',
            )}
          >
            {title}
          </RadixDialog.Title>
          <RadixDialog.Close
            className="-m-1 shrink-0 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
            aria-label="Fechar"
          >
            <X aria-hidden="true" size={18} strokeWidth={1.7} />
          </RadixDialog.Close>
        </div>
        {description === undefined ? (
          <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
        ) : (
          <RadixDialog.Description className="mt-2 text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
            {description}
          </RadixDialog.Description>
        )}
        {children}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}
