'use client';

import { Fragment, useState } from 'react';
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
import type { InviteModulesOptions } from '@/server/modules/users/queries';
import { AppModule, RoleName, UserType } from '@/shared/enums';
import { EMAIL_MAX_LENGTH, NAME_MAX_LENGTH } from '@/shared/schemas/auth';
import { MODULES_TEXT } from '@/shared/schemas/users';
import { ModulesFieldset } from './modules-fieldset';

type State = ActionResult<{ role: string }> | null;

/**
 * Formulário de convite (AUTH-187): "Nome (opcional)", "E-mail", "Papel" e
 * "Enviar convite"; erros abaixo de cada campo, inclusive o do nome
 * (AUTH-327). Depois de enviar, nome e e-mail ficam limpos e o papel
 * escolhido continua (AUTH-041). Na página do cliente, o cliente vai num
 * campo oculto. Sem conexão (ou com a resposta inesperada do servidor), o
 * formulário volta com o que estava nos campos e o aviso junto do botão
 * (ARQUITETURA §15).
 *
 * Com `modules` (ESPEC-FASE-5, P.5 e P-D10; trilha P2): quem pode editar módulos vê o bloco
 * recolhido "Acesso: todos os módulos que o papel permite" (ou "os módulos do papel que você tem",
 * para quem não tem todos), com "Escolher módulos"; as caixas mudam com o papel escolhido. Quem não
 * escolhe (o gestor, na página do cliente) vê só a nota de que a pessoa recebe os módulos do portal
 * que o papel permite. Convite de proprietário: sempre todos.
 */
export const InviteForm = withActionConnection(function InviteForm({
  action,
  roles,
  defaultRole,
  clientUlid,
  modules,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  roles: ReadonlyArray<{ value: string; label: string }>;
  defaultRole: string | null;
  clientUlid?: string;
  modules?: InviteModulesOptions;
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
  // O papel escolhido na lista (as caixas do bloco "Acesso" mudam com ele); volta ao do retorno
  // quando o formulário é recriado.
  const [chosen, setChosen] = useState<{ key: string; role: string } | null>(null);
  const currentRole = chosen?.key === formKey ? chosen.role : role;
  const idPrefix = clientUlid === undefined ? 'invite' : 'client-invite';
  const sizeGuard = useFormSizeGuard(state);
  // O cliente vai num campo oculto, sem lugar para mostrar o erro dele (ex.:
  // cliente excluído com a página aberta): a mensagem sobe para o alerta.
  const clientError = fieldErrors(state, 'clientUlid')?.[0] ?? null;
  return (
    <>
      <FormAlerts
        state={state}
        fields={['name', 'email', 'role', 'clientUlid', 'modules', 'modulesMode']}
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
              onChange={(event) => setChosen({ key: formKey, role: event.currentTarget.value })}
            >
              {roles.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          {modules !== undefined && (
            <InviteAccess
              idPrefix={idPrefix}
              modules={modules}
              role={currentRole}
              state={state}
              draft={draft}
            />
          )}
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

/** As caixas de uma lista separada por vírgula (o retorno da recusa ou o rascunho), só as válidas. */
function moduleList(text: string | undefined): AppModule[] | null {
  if (text === undefined || text === '') {
    return null;
  }
  return text
    .split(',')
    .filter((key): key is AppModule => (AppModule.values as readonly string[]).includes(key));
}

/** O bloco "Acesso" do convite para o papel escolhido (P.5). */
function InviteAccess({
  idPrefix,
  modules,
  role,
  state,
  draft,
}: {
  idPrefix: string;
  modules: InviteModulesOptions;
  role: string;
  state: State;
  draft: Readonly<Record<string, string>> | null;
}) {
  const roleName = RoleName.values.find((value) => value === role);
  if (roleName === undefined) {
    return null;
  }
  if (roleName === RoleName.Owner) {
    return (
      <p className="text-sm text-slate-600 sm:col-span-4 dark:text-slate-300">
        {MODULES_TEXT.inviteOwnerNote}
      </p>
    );
  }
  const options = modules.byRole[roleName];
  if (!modules.canChoose || options === undefined) {
    return modules.note !== null && RoleName.userType(roleName) === UserType.Client ? (
      <p className="text-sm text-slate-600 sm:col-span-4 dark:text-slate-300">{modules.note}</p>
    ) : null;
  }
  const errors = [
    ...(fieldErrors(state, 'modulesMode') ?? []),
    ...(fieldErrors(state, 'modules') ?? []),
  ];
  const sentMode = fieldValue(state, 'modulesMode') ?? draft?.modulesMode;
  const initialMode = sentMode === 'custom' ? 'custom' : 'all';
  const initialChecked = moduleList(fieldValue(state, 'modules') ?? draft?.modulesDraft);
  return (
    <details
      className="min-w-0 rounded-lg border border-slate-200 p-3 sm:col-span-4 dark:border-slate-700"
      open={errors.length > 0 || initialMode === 'custom'}
      data-testid={`${idPrefix}-access`}
    >
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium [overflow-wrap:anywhere]">
        {options.coversRole ? MODULES_TEXT.inviteSummaryAll : MODULES_TEXT.inviteSummaryOwn}
      </summary>
      <div className="mt-2">
        <ModulesFieldset
          key={roleName}
          legend={MODULES_TEXT.modulesHeading}
          rows={options.rows}
          modeName="modulesMode"
          initialMode={initialMode}
          initialChecked={initialChecked}
          allLabel={options.coversRole ? MODULES_TEXT.modeAll : MODULES_TEXT.inviteOwnModes}
          canChooseAll
          errors={errors.length > 0 ? errors : undefined}
        />
      </div>
    </details>
  );
}
