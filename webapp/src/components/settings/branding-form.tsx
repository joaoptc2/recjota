'use client';

import { Fragment } from 'react';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { ColorField } from '@/components/ui/color-field';
import { Field, fieldA11y, Input } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';
import { EMAIL_MAX_LENGTH } from '@/shared/schemas/auth';
import { AGENCY_NAME_MAX } from '@/shared/schemas/settings';

type Values = { agencyName: string; supportEmail: string; primaryColor: string };
type State = ActionResult<unknown> | null;

const FIELDS = ['agencyName', 'supportEmail', 'primaryColor'] as const;

/**
 * "Dados e branding da agência" (CLIENTES-157): nome (máx. 80), e-mail de
 * suporte e cor primária (seletor + texto). Depois de salvar, os campos
 * mostram o valor gravado (e-mail em minúsculas, cor em maiúsculas). Sem
 * conexão, volta com o que estava nos campos e o aviso junto do botão
 * (ARQUITETURA §15).
 */
export const BrandingForm = withActionConnection(function BrandingForm({
  action,
  initial,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  initial: Values;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(connection, action, null);
  const { state, formAction, draft } = connected;
  const failed = state !== null && !state.ok;
  const saved = state?.ok ? (state.data as Values | undefined) : undefined;
  const pick = (name: keyof Values) =>
    fieldValue(state, name) ?? saved?.[name] ?? draft?.[name] ?? initial[name];
  const current: Values = {
    agencyName: pick('agencyName'),
    supportEmail: pick('supportEmail'),
    primaryColor: pick('primaryColor'),
  };
  const formKey = JSON.stringify({ failed, ...current });
  const sizeGuard = useFormSizeGuard(state);
  return (
    <>
      <FormAlerts state={state} fields={FIELDS} localError={sizeGuard.error} />
      <form
        action={formAction}
        onSubmit={(event) => {
          sizeGuard.onSubmit(event);
          connected.onSubmit(event);
        }}
        className="grid gap-4 sm:grid-cols-2"
        noValidate
      >
        {/* Só os campos são recriados quando o resultado muda (o `defaultValue` passa a
            ser o gravado ou o enviado): o botão de envio continua montado, e o foco de quem
            enviou fica nele em vez de cair no <body> (ARQUITETURA §15). */}
        <Fragment key={formKey}>
          <Field
            id="agencyName"
            label="Nome da agência"
            errors={fieldErrors(state, 'agencyName')}
            className="sm:col-span-2"
          >
            <Input
              {...fieldA11y('agencyName', fieldErrors(state, 'agencyName'))}
              name="agencyName"
              maxLength={AGENCY_NAME_MAX}
              required
              defaultValue={current.agencyName}
            />
          </Field>
          <Field
            id="supportEmail"
            label="E-mail de suporte"
            errors={fieldErrors(state, 'supportEmail')}
          >
            <Input
              {...fieldA11y('supportEmail', fieldErrors(state, 'supportEmail'))}
              name="supportEmail"
              type="email"
              maxLength={EMAIL_MAX_LENGTH}
              inputMode="email"
              required
              defaultValue={current.supportEmail}
            />
          </Field>
          <ColorField
            id="primaryColor"
            label="Cor primária"
            defaultValue={current.primaryColor}
            errors={fieldErrors(state, 'primaryColor')}
          />
        </Fragment>
        {connected.lostAlert !== null && <div className="sm:col-span-2">{connected.lostAlert}</div>}
        <div className="sm:col-span-2">
          <SubmitButton pendingLabel="Salvando…">Salvar dados da agência</SubmitButton>
        </div>
      </form>
    </>
  );
});
