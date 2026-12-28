'use client';

import { Fragment, useState } from 'react';
import type { CommercialFormState } from '@/app/_actions/commercial';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { BrDocumentInput } from '@/components/ui/br-document-input';
import { Field, fieldA11y, Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import { CONVERT_LEAD_FIELDS } from '@/shared/rules/commercial/form-fields';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { TextField } from './fields';

type State = CommercialFormState<{ clientUlid: string; clientName: string }>;
type Mode = 'create' | 'link';

const M = COMMERCIAL_SCREEN_MESSAGES.leads;

/**
 * Conversão do contato em cliente (ESPEC-FASES-2-4, G.2.3; owner e admin): **Criar cliente**
 * com os dados do aceite (ou do contato), pré-preenchidos (nome, razão social, CNPJ ou CPF, fuso), ou
 * **Vincular** a um cliente que já existe (documento já cadastrado: "Já existe o cliente … com
 * este CNPJ. Vincule o orçamento a ele ou crie um cliente novo."). A caixa "Dar acesso ao cliente
 * para {responsável}" aparece quando o responsável ainda não alcança o cliente. Os orçamentos do
 * contato passam para o cliente; o sucesso relê a página, que passa a mostrar o cliente.
 */
export const LeadConvertForm = withActionConnection(function LeadConvertForm({
  action,
  defaults,
  lockVersion,
  linkableClients,
  ownerName,
  showGrantAccess,
  brazilTimezones,
  otherTimezones,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  defaults: { name: string; legalName: string; document: string; timezone: string };
  lockVersion: number;
  linkableClients: ReadonlyArray<{ ulid: string; name: string }>;
  ownerName: string | null;
  showGrantAccess: boolean;
  brazilTimezones: readonly string[];
  otherTimezones: readonly string[];
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(connection, action, null, {
    messages: FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const errors = (name: string) => fieldErrors(state, name);
  const raw = (name: string): string | undefined => fieldValue(state, name) ?? draft?.[name];
  const [mode, setMode] = useState<Mode>(raw('mode') === 'link' ? 'link' : 'create');
  const formKey = JSON.stringify(
    state !== null && !state.ok ? state.values : [defaults, lockVersion],
  );
  const timezone = raw('timezone') ?? defaults.timezone;

  return (
    <>
      <FormAlerts state={state} fields={CONVERT_LEAD_FIELDS} />
      <form
        action={formAction}
        onSubmit={connected.onSubmit}
        noValidate
        className="grid min-w-0 grid-cols-1 gap-4"
        data-testid="lead-convert-form"
      >
        <Fragment key={formKey}>
          <input type="hidden" name="lockVersion" value={lockVersion} />
          <fieldset className="min-w-0">
            <legend className="label">O que fazer</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(
                [
                  ['create', 'Criar cliente com estes dados', M.convertIntro],
                  ['link', 'Vincular a um cliente que já existe', M.linkIntro],
                ] as const
              ).map(([value, label, help]) => (
                <label
                  key={value}
                  className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm has-[:checked]:border-slate-950 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand-600 dark:border-slate-700 dark:has-[:checked]:border-slate-50"
                >
                  <input
                    type="radio"
                    name="mode"
                    value={value}
                    defaultChecked={mode === value}
                    disabled={value === 'link' && linkableClients.length === 0}
                    onChange={() => setMode(value)}
                    className="mt-0.5 size-4 accent-slate-950"
                  />
                  <span className="min-w-0">
                    <span className="block font-medium">{label}</span>
                    <span className="block text-xs text-slate-600 dark:text-slate-400">
                      {value === 'link' && linkableClients.length === 0
                        ? 'Nenhum cliente ativo para vincular.'
                        : help}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {/* Em "Vincular" os campos do cliente novo ficam desabilitados (não vão no envio). */}
          <fieldset
            disabled={mode !== 'create'}
            className={
              mode === 'create' ? 'grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2' : 'hidden'
            }
          >
            <legend className="sr-only">Dados do cliente novo</legend>
            <TextField
              id="converter-nome"
              name="name"
              label="Nome do cliente"
              defaultValue={raw('name') ?? defaults.name}
              errors={errors('name')}
              required
              maxLength={120}
              hint="Como aparece nas listas, como a clínica ou o nome profissional."
            />
            <TextField
              id="converter-razao"
              name="legalName"
              label="Razão social ou nome completo (opcional)"
              defaultValue={raw('legalName') ?? defaults.legalName}
              errors={errors('legalName')}
              maxLength={160}
            />
            {/* CNPJ primeiro, teclado de texto e máscara ao sair do campo (ESPEC-FASE-5, D-D1 e D-D2). */}
            <Field id="converter-documento" label="CNPJ ou CPF" errors={errors('document')}>
              <BrDocumentInput
                {...fieldA11y('converter-documento', errors('document'))}
                name="document"
                accepts="any"
                aria-required="true"
                defaultValue={raw('document') ?? defaults.document}
              />
            </Field>
          </fieldset>
          <div className={mode === 'create' ? 'min-w-0' : 'hidden'}>
            <Field
              id="converter-fuso"
              label="Fuso horário"
              errors={errors('timezone')}
              hint="As datas deste cliente aparecem neste fuso."
            >
              <Select
                {...fieldA11y('converter-fuso', errors('timezone'))}
                name="timezone"
                defaultValue={timezone}
                className="w-full"
              >
                <optgroup label="Brasil">
                  {brazilTimezones.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Outros fusos">
                  {otherTimezones.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </optgroup>
              </Select>
            </Field>
          </div>

          <div className={mode === 'link' ? 'min-w-0' : 'hidden'}>
            <Field id="converter-cliente" label="Cliente" errors={errors('clientUlid')}>
              <Select
                {...fieldA11y('converter-cliente', errors('clientUlid'))}
                name="clientUlid"
                defaultValue={raw('clientUlid') ?? ''}
                className="w-full"
              >
                <option value="">Escolha o cliente</option>
                {linkableClients.map((client) => (
                  <option key={client.ulid} value={client.ulid}>
                    {client.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {showGrantAccess && ownerName !== null && (
            <label className="flex min-h-11 items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                name="grantAccessToOwner"
                defaultChecked={
                  raw('grantAccessToOwner') === undefined
                    ? true
                    : raw('grantAccessToOwner') === 'on'
                }
                className="size-4 rounded border-slate-300 accent-slate-950"
              />
              {M.grantAccess(ownerName)}
            </label>
          )}
        </Fragment>
        {connected.lostAlert}
        <div className="flex justify-end">
          <SubmitButton pendingLabel="Salvando…">
            {mode === 'link' ? 'Vincular ao cliente' : 'Criar cliente'}
          </SubmitButton>
        </div>
      </form>
    </>
  );
});
