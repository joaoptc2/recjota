'use client';

import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { Field, fieldA11y, Input, Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';
import { QUOTE_EDITOR_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';

type State = ActionResult | null;

/**
 * "Novo orçamento" (ESPEC-FASES-2-4, G.2.2 item 3; passo C10b): para quem é (cliente ativo ou
 * contato em negociação) e o título. Criar não tem efeito ao abrir a página: o rascunho só nasce
 * no envio deste formulário, e o servidor leva ao editor. Funciona sem JavaScript.
 */
export const NewQuoteForm = withActionConnection(function NewQuoteForm({
  action,
  clients,
  leads,
  selected,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  clients: ReadonlyArray<{ ulid: string; name: string }>;
  leads: ReadonlyArray<{ ulid: string; name: string }>;
  selected: { kind: 'client' | 'lead'; ulid: string } | null;
} & ConnectionProp) {
  const { state, formAction, onSubmit, draft, lostAlert } = useConnectedActionState<State>(
    connection,
    action,
    null,
    { messages: FORM_CONNECTION_MESSAGES },
  );
  const partyErrors = fieldErrors(state, 'party');
  const titleErrors = fieldErrors(state, 'title');
  const initialParty =
    draft?.party ??
    fieldValue(state, 'party') ??
    (selected === null ? '' : `${selected.kind}:${selected.ulid}`);

  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      noValidate
      className="space-y-5"
      data-testid="new-quote-form"
    >
      <FormAlerts state={state} fields={['party', 'title']} />
      <Field id="nq-party" label={M.newPartyLabel} errors={partyErrors}>
        <Select
          {...fieldA11y('nq-party', partyErrors)}
          name="party"
          defaultValue={initialParty}
          required
        >
          <option value="">{M.newChoose}</option>
          {clients.length > 0 && (
            <optgroup label={M.newPartyClient}>
              {clients.map((client) => (
                <option key={client.ulid} value={`client:${client.ulid}`}>
                  {client.name}
                </option>
              ))}
            </optgroup>
          )}
          {leads.length > 0 && (
            <optgroup label={M.newPartyLead}>
              {leads.map((lead) => (
                <option key={lead.ulid} value={`lead:${lead.ulid}`}>
                  {lead.name}
                </option>
              ))}
            </optgroup>
          )}
        </Select>
      </Field>
      <Field id="nq-title" label={M.newTitleLabel} errors={titleErrors} hint={M.newTitleHint}>
        <Input
          {...fieldA11y('nq-title', titleErrors)}
          name="title"
          defaultValue={draft?.title ?? fieldValue(state, 'title') ?? ''}
          maxLength={160}
          autoComplete="off"
          required
        />
      </Field>
      {lostAlert}
      <SubmitButton pendingLabel={M.newCreating} className="min-h-11">
        {M.newSubmit}
      </SubmitButton>
    </form>
  );
});
