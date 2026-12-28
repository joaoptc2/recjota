'use client';

import { Fragment } from 'react';
import type { CommercialFormState } from '@/app/_actions/commercial';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { BrDocumentInput } from '@/components/ui/br-document-input';
import { LinkButton } from '@/components/ui/button';
import { Field, fieldA11y, Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import { LEAD_FORM_FIELDS } from '@/shared/rules/commercial/form-fields';
import { CREATE_CONNECTION_MESSAGES, FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { TextField } from './fields';

type LeadField = Exclude<(typeof LEAD_FORM_FIELDS)[number], 'lockVersion'>;

export type LeadFormInitial = Record<LeadField, string>;

/**
 * "Novo contato" e a edição do contato (ESPEC-FASES-2-4, G.2.2, item 1): Nome, Clínica ou nome
 * profissional, CNPJ ou CPF (opcional; CNPJ primeiro e máscara ao sair do campo, ESPEC-FASE-5,
 * D-D1 e D-D2), E-mail, WhatsApp, Cidade, Origem, Observações e o
 * responsável (quem faz orçamentos). E-mail repetido volta embaixo do campo com o contato que já
 * existe. Funciona sem JavaScript; no erro, os campos voltam com o que foi digitado.
 */
export const LeadForm = withActionConnection(function LeadForm({
  action,
  initial,
  ownerCandidates,
  lockVersion,
  submitLabel,
  cancelHref,
  disabled = false,
  connection,
}: {
  action: (state: CommercialFormState, formData: FormData) => Promise<CommercialFormState>;
  initial: LeadFormInitial;
  ownerCandidates: ReadonlyArray<{ ulid: string; name: string }>;
  lockVersion?: number;
  submitLabel: string;
  cancelHref?: string;
  /** Contato convertido: só leitura. */
  disabled?: boolean;
} & ConnectionProp) {
  const creating = lockVersion === undefined;
  const connected = useConnectedActionState<CommercialFormState>(connection, action, null, {
    messages: creating ? CREATE_CONNECTION_MESSAGES : FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const errors = (name: LeadField) => fieldErrors(state, name);
  const text = (name: LeadField): string =>
    fieldValue(state, name) ?? draft?.[name] ?? initial[name];
  const formKey = JSON.stringify(
    state !== null && !state.ok ? state.values : [initial, lockVersion],
  );
  const field = (
    name: LeadField,
    label: string,
    extra: Partial<Parameters<typeof TextField>[0]> = {},
  ) => (
    <TextField
      id={`contato-${name}`}
      name={name}
      label={label}
      defaultValue={text(name)}
      errors={errors(name)}
      {...extra}
    />
  );

  return (
    <>
      <FormAlerts state={state} fields={LEAD_FORM_FIELDS} />
      <form action={formAction} onSubmit={connected.onSubmit} noValidate data-testid="lead-form">
        <fieldset disabled={disabled} className="min-w-0">
          <legend className="sr-only">Dados do contato</legend>
          <Fragment key={formKey}>
            {lockVersion !== undefined && (
              <input type="hidden" name="lockVersion" value={lockVersion} />
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {field('contactName', 'Nome', {
                required: true,
                maxLength: 120,
                autoComplete: 'name',
                placeholder: 'Dra. Ana Souza',
              })}
              {field('organizationName', 'Clínica ou nome profissional (opcional)', {
                maxLength: 160,
                autoComplete: 'organization',
              })}
              {field('email', 'E-mail', { kind: 'email', maxLength: 160, autoComplete: 'email' })}
              {field('phone', 'WhatsApp', {
                kind: 'tel',
                maxLength: 40,
                autoComplete: 'tel',
                placeholder: '(81) 99999-0000',
              })}
              <Field
                id="contato-document"
                label="CNPJ ou CPF (opcional)"
                errors={errors('document')}
              >
                <BrDocumentInput
                  {...fieldA11y('contato-document', errors('document'))}
                  name="document"
                  accepts="any"
                  defaultValue={text('document')}
                />
              </Field>
              {field('city', 'Cidade (opcional)', { maxLength: 80 })}
              {field('source', 'Origem (opcional)', {
                maxLength: 80,
                placeholder: 'Instagram, indicação, site',
              })}
              <Field
                id="contato-ownerUserUlid"
                label="Responsável"
                errors={errors('ownerUserUlid')}
                hint="Quem faz os orçamentos deste contato."
              >
                <Select
                  {...fieldA11y('contato-ownerUserUlid', errors('ownerUserUlid'))}
                  name="ownerUserUlid"
                  defaultValue={text('ownerUserUlid')}
                  className="w-full"
                >
                  <option value="">Sem responsável</option>
                  {ownerCandidates.map((person) => (
                    <option key={person.ulid} value={person.ulid}>
                      {person.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {field('notes', 'Observações (opcional)', {
                kind: 'textarea',
                maxLength: 2000,
                rows: 3,
                className: 'sm:col-span-2',
              })}
            </div>
          </Fragment>
        </fieldset>
        {connected.lostAlert !== null && <div className="mt-4">{connected.lostAlert}</div>}
        {!disabled && (
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {cancelHref !== undefined && (
              <LinkButton href={cancelHref} variant="secondary">
                Cancelar
              </LinkButton>
            )}
            <SubmitButton pendingLabel="Salvando…">{submitLabel}</SubmitButton>
          </div>
        )}
      </form>
    </>
  );
});
