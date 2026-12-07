'use client';

import { type FormEvent, useState } from 'react';
import { exceedsServerActionBodyLimit, FORM_TOO_LARGE_MESSAGE } from '@/shared/rules/form-size';

/**
 * Confere o tamanho do formulário antes de a Server Action sair
 * (`src/shared/rules/form-size.ts`): acima do limite do Next, o `onSubmit`
 * cancela o envio (o React não chama a ação quando o evento foi cancelado) e
 * `error` traz a mensagem para o alerta do formulário, em vez de a resposta
 * 413 do Next virar a página genérica "Erro 500". O `action` do formulário
 * continua sendo a Server Action: sem JavaScript, o envio nativo segue
 * funcionando (e o `maxLength` dos campos é aplicado pelo navegador).
 */
export function useFormSizeGuard(previousState: unknown): {
  error: string | null;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
} {
  const [error, setError] = useState<string | null>(null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    const submitter = (event.nativeEvent as SubmitEvent).submitter ?? null;
    const data = new FormData(event.currentTarget, submitter);
    if (exceedsServerActionBodyLimit(data.entries(), previousState)) {
      event.preventDefault();
      setError(FORM_TOO_LARGE_MESSAGE);
      return;
    }
    setError(null);
  };
  return { error, onSubmit };
}
