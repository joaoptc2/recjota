'use client';

import { useActionState } from 'react';
import { FormAlerts, fieldErrors } from '@/components/auth/form-state';
import { Field, fieldA11y, Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';

type State = ActionResult | null;

/** "Dar acesso a alguém da equipe": escolhe um gestor/criador ainda sem vínculo. */
export function LinkMemberForm({
  action,
  candidates,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  candidates: ReadonlyArray<{ ulid: string; label: string }>;
}) {
  const [state, formAction] = useActionState(action, null);
  const errors = fieldErrors(state, 'userUlid');
  return (
    <>
      <FormAlerts state={state} fields={['userUlid']} />
      <form action={formAction} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Field id="userUlid" label="Pessoa da equipe" errors={errors} className="flex-1">
          <Select {...fieldA11y('userUlid', errors)} name="userUlid" defaultValue="">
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
        <SubmitButton pendingLabel="Salvando…">Dar acesso</SubmitButton>
      </form>
    </>
  );
}
