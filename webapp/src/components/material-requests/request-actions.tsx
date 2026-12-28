'use client';

import { useTransition } from 'react';
import {
  cancelarPedidoMaterial,
  concluirPedidoMaterial,
  enviarPedidoMaterial,
} from '@/app/_actions/material-requests';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { UNEXPECTED_CONNECTION_MESSAGE } from '@/components/planning/messages';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';

/**
 * Botões do pedido de material na agência (ESPEC-FASE-5, FA.5; trilha A2): "Enviar ao cliente"
 * (rascunho), "Concluir pedido" (aberto, com confirmação) e "Cancelar pedido" (rascunho ou aberto,
 * com confirmação). O retorno vai para o aviso do topo; a tela é relida pela Server Action.
 */
export function MaterialRequestActions({
  requestUlid,
  title,
  can,
  recipients,
}: {
  requestUlid: string;
  title: string;
  can: { send: boolean; cancel: boolean; complete: boolean };
  recipients: readonly string[];
}) {
  const show = usePageFeedback();
  const [sending, startSending] = useTransition();

  if (!can.send && !can.cancel && !can.complete) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      {can.send && (
        <Button
          type="button"
          className="min-h-11 w-full sm:w-auto"
          pending={sending}
          pendingLabel="Enviando…"
          onClick={() =>
            startSending(async () => {
              show(
                await callActionSafely(
                  () => enviarPedidoMaterial(requestUlid),
                  UNEXPECTED_CONNECTION_MESSAGE,
                ),
              );
            })
          }
        >
          Enviar ao cliente
        </Button>
      )}
      {can.complete && (
        <ConfirmButton
          title={`Concluir "${title}"?`}
          description="O cliente não envia mais nada neste pedido. Os itens que faltam ficam como estão."
          confirmLabel="Concluir pedido"
          confirmVariant="primary"
          pendingLabel="Concluindo…"
          className="min-h-11 w-full sm:w-auto"
          onConfirm={async () => {
            show(
              await callActionSafely(
                () => concluirPedidoMaterial(requestUlid),
                UNEXPECTED_CONNECTION_MESSAGE,
              ),
            );
          }}
        >
          Concluir pedido
        </ConfirmButton>
      )}
      {can.cancel && (
        <ConfirmButton
          title={`Cancelar "${title}"?`}
          description={
            recipients.length > 0
              ? 'O cliente deixa de ver os itens pendentes deste pedido. Os arquivos que já chegaram continuam na biblioteca.'
              : 'O pedido é cancelado. Os arquivos que já chegaram continuam na biblioteca.'
          }
          confirmLabel="Cancelar pedido"
          cancelLabel="Voltar"
          pendingLabel="Cancelando…"
          variant="ghost"
          className="min-h-11 w-full sm:w-auto"
          onConfirm={async () => {
            show(
              await callActionSafely(
                () => cancelarPedidoMaterial(requestUlid),
                UNEXPECTED_CONNECTION_MESSAGE,
              ),
            );
          }}
        >
          Cancelar pedido
        </ConfirmButton>
      )}
    </div>
  );
}
