'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useId } from 'react';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';

type State = ActionResult<{ reviewHref: string | null }> | null;

/**
 * "Mudar papel" de uma pessoa (tela nova, AUTH-312): select compacto +
 * botão. O retorno (sucesso ou recusa, como "único proprietário ativo") vai
 * para o alerta do topo da página. Sem conexão (ou com a resposta inesperada
 * do servidor), o aviso também vai para o topo, que recebe o foco (a linha é
 * montada de novo, com o papel que estava escolhido; ARQUITETURA §15). Nunca
 * passa da largura (WCAG 1.4.10): a lista encolhe e o botão fica ao lado, também
 * a 320 px e com a letra do navegador em 125%.
 */
export const RoleForm = withActionConnection(function RoleForm({
  action,
  roles,
  current,
  personName,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  roles: ReadonlyArray<{ value: string; label: string }>;
  current: string | null;
  personName: string;
} & ConnectionProp) {
  const show = usePageFeedback();
  const pathname = usePathname();
  const { state, formAction, onSubmit, draft } = useConnectedActionState<State>(
    connection,
    action,
    null,
    { onLost: (message) => show({ ok: false, message }) },
  );
  useEffect(() => {
    if (state !== null) {
      // Na própria página de acesso da pessoa o formulário de módulos já está logo abaixo.
      const target = state.ok ? (state.data?.reviewHref ?? null) : null;
      const reviewHref = target === pathname ? null : target;
      show({
        ok: state.ok,
        message: state.ok ? state.message : (state.errors.role?.[0] ?? state.message),
        // Troca que tirou módulos da lista escolhida: o próximo passo vai junto (LENTE-07).
        link: reviewHref === null ? null : { href: reviewHref, label: 'Revisar módulos' },
      });
    }
  }, [state, show, pathname]);
  // useId: nomes iguais (duas "Ana Souza") ou com acento não geram ids
  // repetidos nem cortados; cada rótulo aponta para o próprio select.
  const selectId = useId();
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="flex min-w-0 max-w-full items-center gap-2"
    >
      <label htmlFor={selectId} className="sr-only">
        Papel de {personName}
      </label>
      {/* Só a lista é recriada quando o papel gravado muda (o `defaultValue` passa a ser o
          novo): o botão continua montado e com o foco de quem o acionou pelo teclado. */}
      <Select
        key={current ?? 'sem-papel'}
        id={selectId}
        name="role"
        defaultValue={draft?.role ?? current ?? ''}
        className="w-auto min-w-0 py-1.5 text-xs"
      >
        {current === null && <option value="">Sem papel</option>}
        {roles.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      <SubmitButton
        variant="secondary"
        className="shrink-0 px-3 py-1.5 text-xs"
        pendingLabel="Salvando…"
      >
        Mudar papel
      </SubmitButton>
    </form>
  );
});
