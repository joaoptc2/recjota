'use client';

import { useActionState } from 'react';
import { type EventFormState, excluirEvento } from '@/app/_actions/calendar-events';
import { Button } from '@/components/ui/button';
import { DialogClose, DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import { SubmitButton } from '@/components/ui/submit-button';

/**
 * "Excluir evento" com confirmação num diálogo. A confirmação é um formulário
 * com a Server Action (que volta ao calendário com o aviso, como envio de
 * formulário); a recusa aparece no diálogo.
 */
export function DeleteEventButton({ eventUlid, title }: { eventUlid: string; title: string }) {
  const [state, formAction] = useActionState<EventFormState, FormData>(
    excluirEvento.bind(null, eventUlid),
    null,
  );
  return (
    <DialogRoot>
      <DialogTrigger asChild>
        <Button variant="danger">Excluir evento</Button>
      </DialogTrigger>
      <DialogContent
        title={`Excluir o evento “${title}”?`}
        description="Ele sai do calendário. Isto não pode ser desfeito."
      >
        <form action={formAction} className="mt-5 space-y-3">
          {state !== null && !state.ok && (
            <Alert type="error" data-testid="delete-event-error">
              {state.message}
            </Alert>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button variant="secondary">Voltar</Button>
            </DialogClose>
            <SubmitButton variant="danger" pendingLabel="Excluindo…">
              Excluir evento
            </SubmitButton>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
