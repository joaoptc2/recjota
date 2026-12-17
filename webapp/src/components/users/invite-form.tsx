'use client';

import { Fragment } from 'react';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { Field, fieldA11y, Input, Select } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';
import { EMAIL_MAX_LENGTH, NAME_MAX_LENGTH } from '@/shared/schemas/auth';

type State = ActionResult<{ role: string }> | null;

/**
 * Formulário de convite (AUTH-187): "Nome (opcional)", "E-mail", "Papel" e
 * "Enviar convite"; erros abaixo de cada campo, inclusive o do nome
 * (AUTH-327). Depois de enviar, nome e e-mail ficam limpos e o papel
 * escolhido continua (AUTH-041). Na página do cliente, o cliente vai num
 * campo oculto. Sem conexão (ou com a resposta inesperada do servidor), o
 * formulário volta com o que estava nos campos e o aviso junto do botão
 * (ARQUITETURA §15).
 */
export const InviteForm = withActionConnection(function InviteForm({
  action,
  roles,
  defaultRole,
  clientUlid,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  roles: ReadonlyArray<{ value: string; label: string }>;
  defaultRole: string | null;
  clientUlid?: string;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(connection, action, null);
  const { state, formAction, draft } = connected;
  const failed = state !== null && !state.ok;
  const role =
    (failed ? fieldValue(state, 'role') : state?.ok ? state.data?.role : undefined) ??
    draft?.role ??
    defaultRole ??
    '';
  const name = failed ? (fieldValue(state, 'name') ?? '') : (draft?.name ?? '');
  const email = failed ? (fieldValue(state, 'email') ?? '') : (draft?.email ?? '');
  const formKey = `${state === null ? 'novo' : state.ok ? `ok-${state.message}` : 'erro'}-${role}-${name}-${email}`;
  const idPrefix = clientUlid === undefined ? 'invite' : 'client-invite';
  const sizeGuard = useFormSizeGuard(state);
  // O cliente vai num campo oculto, sem lugar para mostrar o erro dele (ex.:
  // cliente excluído com a página aberta): a mensagem sobe para o alerta.
  const clientError = fieldErrors(state, 'clientUlid')?.[0] ?? null;
  return (
    <>
      <FormAlerts
        state={state}
        fields={['name', 'email', 'role', 'clientUlid']}
        localError={sizeGuard.error ?? clientError}
      />
      <form
        action={formAction}
        onSubmit={(event) => {
          sizeGuard.onSubmit(event);
          connected.onSubmit(event);
        }}
        className="grid gap-3 sm:grid-cols-4"
        noValidate
        data-testid={`${idPrefix}-form`}
      >
        {/* Só os campos são recriados quando o resultado muda (o `defaultValue` passa a
            ser o gravado ou o enviado): o botão de envio continua montado, e o foco de quem
            enviou fica nele em vez de cair no <body> (ARQUITETURA §15). */}
        <Fragment key={formKey}>
          {clientUlid !== undefined && <input type="hidden" name="clientUlid" value={clientUlid} />}
          <Field
            id={`${idPrefix}-name`}
            label="Nome (opcional)"
            errors={fieldErrors(state, 'name')}
          >
            <Input
              {...fieldA11y(`${idPrefix}-name`, fieldErrors(state, 'name'))}
              name="name"
              maxLength={NAME_MAX_LENGTH}
              autoComplete="off"
              defaultValue={name}
            />
          </Field>
          <Field id={`${idPrefix}-email`} label="E-mail" errors={fieldErrors(state, 'email')}>
            <Input
              {...fieldA11y(`${idPrefix}-email`, fieldErrors(state, 'email'))}
              name="email"
              type="email"
              maxLength={EMAIL_MAX_LENGTH}
              inputMode="email"
              autoComplete="off"
              required
              defaultValue={email}
            />
          </Field>
          <Field id={`${idPrefix}-role`} label="Papel" errors={fieldErrors(state, 'role')}>
            <Select
              {...fieldA11y(`${idPrefix}-role`, fieldErrors(state, 'role'))}
              name="role"
              defaultValue={role}
            >
              {roles.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
        </Fragment>
        {connected.lostAlert !== null && <div className="sm:col-span-4">{connected.lostAlert}</div>}
        <div className="flex items-end">
          <SubmitButton block pendingLabel="Enviando…">
            Enviar convite
          </SubmitButton>
        </div>
      </form>
    </>
  );
});
