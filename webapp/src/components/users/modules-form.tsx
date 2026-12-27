'use client';

import { useEffect } from 'react';
import { fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';
import type { ModuleRow } from '@/server/modules/users/module-edit';
import { AppModule } from '@/shared/enums';
import { MODULES_MODES, MODULES_TEXT, type ModulesMode } from '@/shared/schemas/users';
import { ModulesFieldset } from './modules-fieldset';

type State = ActionResult | null;

/** As caixas de uma lista separada por vírgula (o retorno da recusa ou o rascunho), só as válidas. */
function listOf(text: string | undefined): AppModule[] | null {
  if (text === undefined) {
    return null;
  }
  return text
    .split(',')
    .filter((key): key is AppModule => AppModule.values.includes(key as AppModule));
}

function modeOf(text: string | undefined): ModulesMode | null {
  return MODULES_MODES.find((mode) => mode === text) ?? null;
}

/**
 * "Módulos" da página "Acesso de {nome}" (ESPEC-FASE-5, P.5; trilha P2): a escolha
 * (`ModulesFieldset`), a assinatura da lista mostrada (`expected`, a trava otimista: quem salvou
 * uma tela velha recebe 409) e "Salvar módulos". O retorno vai para o alerta do topo da página,
 * que recebe o foco (padrão `PageFeedbackProvider`); o erro de uma caixa fica também abaixo do
 * grupo, com o foco na opção escolhida. Depois de salvar, a página volta com a lista gravada (a
 * escolha é montada de novo pela assinatura nova). Sem conexão, a escolha volta como estava, com o
 * aviso no topo (ARQUITETURA §15).
 */
export const ModulesForm = withActionConnection(function ModulesForm({
  action,
  personName,
  rows,
  mode,
  signature,
  canChooseAll,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  personName: string;
  rows: readonly ModuleRow[];
  mode: ModulesMode;
  signature: string;
  canChooseAll: boolean;
} & ConnectionProp) {
  const show = usePageFeedback();
  const { state, formAction, onSubmit, draft } = useConnectedActionState<State>(
    connection,
    action,
    null,
    { onLost: (message) => show({ ok: false, message }) },
  );
  useEffect(() => {
    if (state === null) {
      return;
    }
    const fieldError = state.ok ? undefined : (state.errors.modules ?? state.errors.mode)?.[0];
    // O erro de uma caixa já aparece abaixo do grupo, com o foco nele; o topo leva o resto.
    if (fieldError === undefined) {
      show({ ok: state.ok, message: state.message });
    }
  }, [state, show]);
  const errors = [...(fieldErrors(state, 'mode') ?? []), ...(fieldErrors(state, 'modules') ?? [])];
  // Na recusa, a escolha que voltou do servidor; sem conexão, o rascunho; senão, a gravada.
  const initialMode = modeOf(fieldValue(state, 'mode') ?? draft?.mode) ?? mode;
  const initialChecked = listOf(fieldValue(state, 'modules') ?? draft?.modulesDraft);
  return (
    <form action={formAction} onSubmit={onSubmit} className="grid gap-4" noValidate>
      <input type="hidden" name="expected" value={signature} />
      <ModulesFieldset
        key={signature}
        legend={`Módulos de ${personName}`}
        rows={rows}
        modeName="mode"
        initialMode={initialMode}
        initialChecked={initialChecked}
        canChooseAll={canChooseAll}
        errors={errors.length > 0 ? errors : undefined}
      />
      <div>
        <SubmitButton pendingLabel={MODULES_TEXT.saving}>Salvar módulos</SubmitButton>
      </div>
    </form>
  );
});
