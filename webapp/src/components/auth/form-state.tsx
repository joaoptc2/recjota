import { Alert } from '@/components/ui/display';
import type { ActionResult } from '@/server/lib/action-result';

/**
 * Leitura do resultado de uma Server Action (`ActionResult`) para os
 * formulários: erros por campo vão abaixo de cada campo; a mensagem geral
 * aparece num alerta só quando nenhum campo a explica (ex.: limite de
 * tentativas, erro inesperado) ou quando há erro do formulário (`_form`).
 */

type State = ActionResult<unknown> | null;

export function fieldErrors(state: State, field: string): readonly string[] | undefined {
  return state !== null && !state.ok ? state.errors[field] : undefined;
}

export function fieldValue(state: State, field: string): string | undefined {
  return state !== null && !state.ok ? state.values?.[field] : undefined;
}

/** Mensagem geral a mostrar no topo do formulário, ou `null`. */
export function generalError(state: State, fields: readonly string[]): string | null {
  if (state === null || state.ok) {
    return null;
  }
  const formErrors = state.errors._form;
  if (formErrors !== undefined && formErrors.length > 0) {
    return formErrors[0] ?? state.message;
  }
  const explainedByField = fields.some((field) => (state.errors[field]?.length ?? 0) > 0);
  return explainedByField ? null : state.message;
}

export function FormAlerts({
  state,
  fields,
  className = 'mb-4',
  localError = null,
}: {
  state: State;
  fields: readonly string[];
  className?: string;
  /** Erro achado no navegador antes de enviar (ex.: formulário grande demais). */
  localError?: string | null;
}) {
  const error = localError ?? generalError(state, fields);
  const success = localError === null && state?.ok ? state.message : undefined;
  return (
    <>
      {error !== null && (
        <Alert type="error" className={className} data-testid="form-error">
          {error}
        </Alert>
      )}
      {success !== undefined && (
        <Alert type="success" className={className}>
          {success}
        </Alert>
      )}
    </>
  );
}
