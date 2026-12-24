'use client';

import { Fragment, type ReactNode, useMemo, useRef, useState, useTransition } from 'react';
import type { FinanceFormState } from '@/app/_actions/finance';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  callActionSafely,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import { Field, fieldA11y, Input, Textarea } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';
import { FINANCE_PAYMENT_CONNECTION_MESSAGES } from '@/shared/finance-view';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';

/**
 * Formulários do Financeiro (ESPEC-FASES-2-4, H.7): o envoltório comum dos formulários de página
 * (`FinanceForm`, Server Action no `action`, funciona sem JavaScript, campos voltam com o que foi
 * digitado, foco no primeiro campo com erro, aviso de sucesso perto do botão) e o diálogo com
 * motivo (`ReasonDialog`: cancelar, reabrir, estornar, "Nota não exigida"), que fecha e mostra o
 * retorno no topo da página. Toda chamada passa pela borda de conexão (seção 15).
 */

export interface FinanceFormFields {
  errors: (name: string) => readonly string[] | undefined;
  /** O valor a mostrar: o digitado no erro, o rascunho da queda, ou o inicial. */
  value: (name: string, fallback?: string) => string;
}

export const FinanceForm = withActionConnection(function FinanceForm({
  action,
  fields,
  submitLabel,
  pendingLabel = 'Salvando…',
  children,
  testId,
  resetOnSuccess = false,
  successOnPage = false,
  className,
  connection,
}: {
  action: (state: FinanceFormState, formData: FormData) => Promise<FinanceFormState>;
  /** Os nomes dos campos (o erro geral só aparece quando nenhum campo o explica). */
  fields: readonly string[];
  submitLabel: ReactNode;
  pendingLabel?: ReactNode;
  children: (form: FinanceFormFields) => ReactNode;
  testId?: string;
  /** Limpa os campos depois do sucesso (cadastros que continuam na tela). */
  resetOnSuccess?: boolean;
  /**
   * O aviso de sucesso vai para o topo da página (com o foco), não para perto do botão: para o
   * formulário que pode sumir depois do sucesso (o "Registrar nota emitida" do último título pago
   * dá lugar ao estado vazio, e o aviso ia junto — achado do e2e do passo F4-13).
   */
  successOnPage?: boolean;
  className?: string;
} & ConnectionProp) {
  const show = usePageFeedback();
  const connected = useConnectedActionState<FinanceFormState>(connection, action, null, {
    messages: FORM_CONNECTION_MESSAGES,
    onResult: successOnPage
      ? (result) => {
          if (result?.ok) show({ ok: true, message: result.message });
        }
      : undefined,
  });
  const { state, formAction, draft, pending } = connected;
  const successKey = useMemo(
    () => (state?.ok && resetOnSuccess ? `ok-${Math.random().toString(36).slice(2)}` : 'base'),
    [state, resetOnSuccess],
  );
  const formKey = state !== null && !state.ok ? JSON.stringify(state.values ?? {}) : successKey;
  const form: FinanceFormFields = {
    errors: (name) => fieldErrors(state, name),
    value: (name, fallback = '') => fieldValue(state, name) ?? draft?.[name] ?? fallback,
  };
  return (
    <form
      action={formAction}
      onSubmit={connected.onSubmit}
      noValidate
      className={className}
      data-testid={testId}
    >
      <Fragment key={formKey}>{children(form)}</Fragment>
      <div className="mt-4 space-y-3">
        <FormAlerts
          state={successOnPage && state?.ok ? null : state}
          fields={fields}
          className=""
        />
        {connected.lostAlert}
        <SubmitButton pending={pending} pendingLabel={pendingLabel} className="min-h-11">
          {submitLabel}
        </SubmitButton>
      </div>
    </form>
  );
});

/** Campo de texto (ou área de texto) com rótulo, dica e erro. */
export function TextInput({
  id,
  name,
  label,
  form,
  defaultValue = '',
  hint,
  type = 'text',
  maxLength,
  inputMode,
  autoComplete = 'off',
  rows,
  className,
  placeholder,
}: {
  id: string;
  name: string;
  label: ReactNode;
  form: FinanceFormFields;
  defaultValue?: string;
  hint?: ReactNode;
  type?: 'text' | 'email' | 'tel' | 'url' | 'date' | 'month' | 'number' | 'textarea' | 'password';
  maxLength?: number;
  inputMode?: 'text' | 'numeric' | 'decimal' | 'email' | 'tel' | 'url';
  autoComplete?: string;
  rows?: number;
  className?: string;
  placeholder?: string;
}) {
  const errors = form.errors(name);
  const common = {
    ...fieldA11y(id, errors),
    name,
    maxLength,
    placeholder,
    defaultValue: type === 'password' ? undefined : form.value(name, defaultValue),
  };
  return (
    <Field id={id} label={label} errors={errors} hint={hint} className={className}>
      {type === 'textarea' ? (
        <Textarea {...common} rows={rows ?? 3} className="w-full" />
      ) : (
        <Input
          {...common}
          type={type}
          inputMode={inputMode}
          autoComplete={autoComplete}
          className="w-full"
        />
      )}
    </Field>
  );
}

/**
 * Botão que abre um diálogo com um campo de motivo (ou nenhum) e confirma uma ação já ligada ao
 * registro. Recusa com erro de campo: o erro fica no diálogo; sucesso: fecha e o aviso vai ao topo.
 */
export function ReasonDialog({
  action,
  trigger,
  title,
  description,
  reasonLabel,
  submitLabel,
  pendingLabel = 'Aguarde…',
  variant = 'secondary',
  submitVariant = 'danger',
  extra,
  testId,
  payment = false,
}: {
  action: (formData: FormData) => Promise<ActionResult<unknown>>;
  trigger: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** Sem rótulo, o diálogo só confirma (sem campo). */
  reasonLabel?: string;
  submitLabel: ReactNode;
  pendingLabel?: ReactNode;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  submitVariant?: 'primary' | 'secondary' | 'danger';
  /** Campos a mais (o último mês do fee, a data da pausa). */
  extra?: (errors: (name: string) => readonly string[] | undefined) => ReactNode;
  testId?: string;
  /** Mexe em dinheiro: o aviso de conexão diz para conferir antes de repetir. */
  payment?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const show = usePageFeedback();
  const errors = (name: string) =>
    result !== null && !result.ok ? result.errors[name] : undefined;
  const general =
    result !== null &&
    !result.ok &&
    Object.keys(result.errors).filter((k) => k !== '_form').length === 0
      ? result.message
      : null;
  const id = testId ?? 'reason';

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const outcome = await callActionSafely(
        () => action(formData),
        payment ? FINANCE_PAYMENT_CONNECTION_MESSAGES : FORM_CONNECTION_MESSAGES,
      );
      if (outcome.ok) {
        setResult(null);
        setOpen(false);
        show(outcome);
        return;
      }
      setResult(outcome as ActionResult<unknown>);
      window.requestAnimationFrame(() => focusFirstInvalidField(formRef.current));
    });
  }

  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setResult(null);
      }}
    >
      <DialogTrigger asChild>
        <Button variant={variant} className="min-h-11 px-3 text-sm" data-testid={`${id}-open`}>
          {trigger}
        </Button>
      </DialogTrigger>
      <DialogContent title={title} description={description}>
        <form
          ref={formRef}
          onSubmit={submit}
          noValidate
          className="mt-4 space-y-4"
          data-testid={`${id}-form`}
        >
          {general !== null && (
            <Alert type="error" live={false} role="alert">
              {general}
            </Alert>
          )}
          {extra?.(errors)}
          {reasonLabel !== undefined && (
            <Field id={`${id}-reason`} label={reasonLabel} errors={errors('reason')}>
              <Textarea
                {...fieldA11y(`${id}-reason`, errors('reason'))}
                name="reason"
                rows={3}
                maxLength={500}
                className="w-full"
              />
            </Field>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" className="min-h-11" onClick={() => setOpen(false)}>
              Voltar
            </Button>
            <Button
              type="submit"
              variant={submitVariant}
              className="min-h-11"
              pending={pending}
              pendingLabel={pendingLabel}
            >
              {submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}

/** Campo de data para os diálogos (pausa, vencimento). */
export function DialogDateField({
  id,
  name,
  label,
  errors,
  defaultValue,
  hint,
  type = 'date',
}: {
  id: string;
  name: string;
  label: string;
  errors?: readonly string[];
  defaultValue?: string;
  hint?: ReactNode;
  type?: 'date' | 'month';
}) {
  return (
    <Field id={id} label={label} errors={errors} hint={hint}>
      <Input
        {...fieldA11y(id, errors)}
        name={name}
        type={type}
        defaultValue={defaultValue}
        className="w-full"
      />
    </Field>
  );
}
