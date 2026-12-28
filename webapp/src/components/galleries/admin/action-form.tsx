'use client';

import { Fragment, type ReactNode, useEffect, useRef } from 'react';
import type { GalleryFormState } from '@/app/_actions/galleries';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import type { ButtonVariant } from '@/components/ui/button';
import { Field, fieldA11y, Input, Textarea } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';

/** Um campo de texto de um formulário curto da galeria. */
export interface ActionFormField {
  name: string;
  label: string;
  kind?: 'text' | 'textarea' | 'url' | 'date' | 'datetime-local' | 'number';
  hint?: ReactNode;
  required?: boolean;
  maxLength?: number;
  defaultValue?: string;
  placeholder?: string;
  autoComplete?: string;
}

type State = GalleryFormState;

/**
 * Formulário curto das telas da galeria (reabrir, registrar, responder, link final, reativar,
 * excluir): os campos de texto descritos em `fields`, campos ocultos e um botão. Funciona sem
 * JavaScript (a Server Action é o `action`). Na recusa, os campos voltam com o que foi digitado,
 * o erro aparece embaixo do campo e o foco vai a ele; o erro geral (409, 403) aparece em cima.
 * No sucesso, a mensagem vai para o alerta do topo (`PageFeedbackProvider`), o formulário se
 * limpa e `onSuccess` (fechar o diálogo) roda; a página é relida pela própria Server Action.
 */
export const ActionForm = withActionConnection(function ActionForm({
  action,
  fields,
  hidden = {},
  submitLabel,
  pendingLabel = 'Enviando…',
  submitVariant = 'primary',
  intro,
  onSuccess,
  idPrefix,
  testId,
  children,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  fields: readonly ActionFormField[];
  hidden?: Readonly<Record<string, string>>;
  submitLabel: string;
  pendingLabel?: string;
  submitVariant?: ButtonVariant;
  intro?: ReactNode;
  onSuccess?: () => void;
  /** Prefixo dos ids (vários formulários iguais na mesma tela). */
  idPrefix: string;
  testId?: string;
  /** Controles extras dentro do formulário (antes do botão). */
  children?: ReactNode;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(connection, action, null, {
    messages: FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const show = usePageFeedback();
  const handled = useRef<State>(null);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  useEffect(() => {
    if (state === null || state === handled.current) {
      return;
    }
    handled.current = state;
    if (state.ok) {
      if (state.message) {
        show({ ok: true, message: state.message });
      }
      onSuccessRef.current?.();
    }
  }, [state, show]);

  const names = fields.map((field) => field.name);
  const formKey = JSON.stringify(state !== null && !state.ok ? state.values : (state?.ok ?? 0));

  return (
    <form
      action={formAction}
      onSubmit={connected.onSubmit}
      className="grid min-w-0 grid-cols-1 gap-3"
      noValidate
      data-testid={testId}
    >
      {intro}
      <FormAlerts state={state !== null && !state.ok ? state : null} fields={names} className="" />
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Fragment key={formKey}>
        {fields.map((field) => {
          const id = `${idPrefix}-${field.name}`;
          const errors = fieldErrors(state, field.name);
          const value =
            fieldValue(state, field.name) ?? draft?.[field.name] ?? field.defaultValue ?? '';
          const common = {
            ...fieldA11y(id, errors),
            name: field.name,
            maxLength: field.maxLength,
            placeholder: field.placeholder,
            defaultValue: value,
            'aria-required': field.required ? ('true' as const) : undefined,
          };
          return (
            <Field key={field.name} id={id} label={field.label} errors={errors} hint={field.hint}>
              {field.kind === 'textarea' ? (
                <Textarea {...common} />
              ) : (
                <Input
                  {...common}
                  type={field.kind ?? 'text'}
                  inputMode={field.kind === 'number' ? 'numeric' : undefined}
                  autoComplete={field.autoComplete ?? 'off'}
                />
              )}
            </Field>
          );
        })}
      </Fragment>
      {children}
      {connected.lostAlert}
      <div className="flex flex-wrap gap-2">
        <SubmitButton variant={submitVariant} pendingLabel={pendingLabel}>
          {submitLabel}
        </SubmitButton>
      </div>
    </form>
  );
});
