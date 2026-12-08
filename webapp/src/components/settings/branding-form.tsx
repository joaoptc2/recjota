'use client';

import { Fragment, useActionState } from 'react';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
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
 * mostram o valor gravado (e-mail em minúsculas, cor em maiúsculas).
 */
export function BrandingForm({
  action,
  initial,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  initial: Values;
}) {
  const [state, formAction] = useActionState(action, null);
  const failed = state !== null && !state.ok;
  const saved = state?.ok ? (state.data as Values | undefined) : undefined;
  const current: Values = {
    agencyName: fieldValue(state, 'agencyName') ?? saved?.agencyName ?? initial.agencyName,
    supportEmail: fieldValue(state, 'supportEmail') ?? saved?.supportEmail ?? initial.supportEmail,
    primaryColor: fieldValue(state, 'primaryColor') ?? saved?.primaryColor ?? initial.primaryColor,
  };
  const formKey = JSON.stringify({ failed, ...current });
  const sizeGuard = useFormSizeGuard(state);
  return (
    <>
      <FormAlerts state={state} fields={FIELDS} localError={sizeGuard.error} />
      <form
        action={formAction}
        onSubmit={sizeGuard.onSubmit}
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
        <div className="sm:col-span-2">
          <SubmitButton pendingLabel="Salvando…">Salvar dados da agência</SubmitButton>
        </div>
      </form>
    </>
  );
}
