'use client';

import { FormAlerts, fieldErrors } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { Field, fieldA11y, Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';

type State = ActionResult | null;

/**
 * "Dar acesso a alguém da equipe": escolhe um gestor/criador ainda sem
 * vínculo. Sem conexão, volta com a pessoa escolhida e o aviso junto do botão
 * (ARQUITETURA §15).
 */
export const LinkMemberForm = withActionConnection(function LinkMemberForm({
  action,
  candidates,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  candidates: ReadonlyArray<{ ulid: string; label: string }>;
} & ConnectionProp) {
  const { state, formAction, onSubmit, draft, lostAlert } = useConnectedActionState<State>(
    connection,
    action,
    null,
  );
  const errors = fieldErrors(state, 'userUlid');
  return (
    <>
      <FormAlerts state={state} fields={['userUlid']} />
      <form
        action={formAction}
        onSubmit={onSubmit}
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
      >
        <Field id="userUlid" label="Pessoa da equipe" errors={errors} className="flex-1">
          <Select
            {...fieldA11y('userUlid', errors)}
            name="userUlid"
            defaultValue={draft?.userUlid ?? ''}
          >
            <option value="" disabled>
              Escolha um gestor ou criador
            </option>
            {candidates.map((candidate) => (
              <option key={candidate.ulid} value={candidate.ulid}>
                {candidate.label}
              </option>
            ))}
          </Select>
        </Field>
        {lostAlert !== null && <div className="sm:basis-full">{lostAlert}</div>}
        <SubmitButton pendingLabel="Salvando…">Dar acesso</SubmitButton>
      </form>
    </>
  );
});
