'use client';

import { type EventFormState, excluirEvento } from '@/app/_actions/calendar-events';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { DialogClose, DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import { SubmitButton } from '@/components/ui/submit-button';
import { EVENT_MESSAGES } from '@/shared/rules/calendar-events';

/**
 * "Excluir evento" com confirmação num diálogo. A confirmação é um formulário
 * com a Server Action (que volta ao calendário com o aviso, como envio de
 * formulário); a recusa aparece no diálogo. Sem conexão (ou com a resposta
 * inesperada do servidor), o diálogo continua aberto com o aviso junto do
 * botão, que recebe o foco (ARQUITETURA §15; antes a página inteira virava o
 * "Erro 500").
 */
export function DeleteEventButton({ eventUlid, title }: { eventUlid: string; title: string }) {
  return (
    <DialogRoot>
      <DialogTrigger asChild>
        <Button variant="danger">Excluir evento</Button>
      </DialogTrigger>
      <DialogContent
        title={`Excluir o evento “${title}”?`}
        description="Ele sai do calendário. Isto não pode ser desfeito."
      >
        <DeleteEventForm eventUlid={eventUlid} />
      </DialogContent>
    </DialogRoot>
  );
}

/** O formulário do diálogo: só ele é montado de novo na falha de comunicação. */
const DeleteEventForm = withActionConnection(function DeleteEventForm({
  eventUlid,
  connection,
}: { eventUlid: string } & ConnectionProp) {
  const { state, formAction, onSubmit, lostAlert } = useConnectedActionState<EventFormState>(
    connection,
    excluirEvento.bind(null, eventUlid),
    null,
    { messages: EVENT_MESSAGES.deleteConnectionLost },
  );
  return (
    <form action={formAction} onSubmit={onSubmit} className="mt-5 space-y-3">
      {state !== null && !state.ok && (
        <Alert type="error" data-testid="delete-event-error">
          {state.message}
        </Alert>
      )}
      {lostAlert}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <DialogClose asChild>
          <Button variant="secondary">Voltar</Button>
        </DialogClose>
        <SubmitButton variant="danger" pendingLabel="Excluindo…">
          Excluir evento
        </SubmitButton>
      </div>
    </form>
  );
});
