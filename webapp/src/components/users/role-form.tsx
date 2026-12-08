'use client';

import { useActionState, useEffect, useId } from 'react';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';

type State = ActionResult | null;

/**
 * "Mudar papel" de uma pessoa (tela nova, AUTH-312): select compacto +
 * botão. O retorno (sucesso ou recusa, como "único proprietário ativo") vai
 * para o alerta do topo da página.
 */
export function RoleForm({
  action,
  roles,
  current,
  personName,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  roles: ReadonlyArray<{ value: string; label: string }>;
  current: string | null;
  personName: string;
}) {
  const [state, formAction] = useActionState(action, null);
  const show = usePageFeedback();
  useEffect(() => {
    if (state !== null) {
      show({
        ok: state.ok,
        message: state.ok ? state.message : (state.errors.role?.[0] ?? state.message),
      });
    }
  }, [state, show]);
  // useId: nomes iguais (duas "Ana Souza") ou com acento não geram ids
  // repetidos nem cortados; cada rótulo aponta para o próprio select.
  const selectId = useId();
  return (
    <form action={formAction} className="flex items-center gap-2">
      <label htmlFor={selectId} className="sr-only">
        Papel de {personName}
      </label>
      {/* Só a lista é recriada quando o papel gravado muda (o `defaultValue` passa a ser o
          novo): o botão continua montado e com o foco de quem o acionou pelo teclado. */}
      <Select
        key={current ?? 'sem-papel'}
        id={selectId}
        name="role"
        defaultValue={current ?? ''}
        className="w-auto py-1.5 text-xs"
      >
        {current === null && <option value="">Sem papel</option>}
        {roles.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      <SubmitButton variant="secondary" className="px-3 py-1.5 text-xs" pendingLabel="Salvando…">
        Mudar papel
      </SubmitButton>
    </form>
  );
}
