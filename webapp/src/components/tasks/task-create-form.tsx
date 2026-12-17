'use client';

import { Fragment, useEffect, useRef } from 'react';
import { criarTarefa, type TaskFormState } from '@/app/_actions/tasks';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { Field, fieldA11y, Input, Select } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import { CREATE_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { TASK_TITLE_MAX } from '@/shared/rules/tasks';
import { TASK_FORM_FIELDS } from '@/shared/schemas/tasks';
import type { TaskAssigneeOption, TaskPriorityOption } from '@/shared/tasks-view';

const FIELDS = ['title', 'assignee', 'dueAt', 'priority'] as const;

/**
 * "Nova tarefa" (POSTS-109, POSTS-198, TELAS-148): "Título" (obrigatório, até
 * 255), "Responsável" ("Ninguém" + a equipe da agência com acesso ao
 * cliente), "Prazo" (data e hora no fuso do cliente) e "Prioridade" (padrão
 * Normal). Funciona sem JavaScript (a Server Action é o `action`). Depois de
 * criar, o quadro fecha o formulário e mostra o retorno; a prioridade
 * escolhida fica para a próxima, como no Laravel. Erros de campo abaixo de
 * cada campo, em pt-BR (no Laravel só o do título aparecia, em inglês,
 * POSTS-146). Sem conexão (ou com a resposta inesperada do servidor), o
 * formulário volta com o que estava nos campos e o aviso junto do botão
 * (ARQUITETURA §15).
 */
export const TaskCreateForm = withActionConnection(function TaskCreateForm({
  id,
  clientUlid,
  clientName,
  assignees,
  priorities,
  timeZoneLabel,
  priority,
  onPriorityChange,
  onCreated,
  connection,
}: {
  id: string;
  clientUlid: string;
  clientName: string;
  assignees: readonly TaskAssigneeOption[];
  priorities: readonly TaskPriorityOption[];
  timeZoneLabel: string;
  priority: string;
  onPriorityChange: (value: string) => void;
  onCreated: (message: string) => void;
} & ConnectionProp) {
  const connected = useConnectedActionState<TaskFormState>(connection, criarTarefa, null, {
    messages: CREATE_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const sizeGuard = useFormSizeGuard(state);
  const created = useRef(onCreated);
  created.current = onCreated;
  const errors = (name: (typeof FIELDS)[number]) => fieldErrors(state, name);
  const value = (name: (typeof FIELDS)[number], fallback: string) =>
    fieldValue(state, name) ?? draft?.[TASK_FORM_FIELDS[name]] ?? fallback;
  // O React limpa o formulário depois de cada envio: remonta com o que foi digitado no erro.
  const formKey = JSON.stringify(state !== null && !state.ok ? state.values : null);

  useEffect(() => {
    if (state?.ok) {
      created.current(state.message ?? '');
    }
  }, [state]);

  return (
    <form
      id={id}
      action={formAction}
      onSubmit={(event) => {
        sizeGuard.onSubmit(event);
        connected.onSubmit(event);
      }}
      className="card mt-3 space-y-3 p-4"
      aria-label={`Nova tarefa para ${clientName}`}
      noValidate
    >
      {/* Só os campos são recriados quando o resultado muda (o `defaultValue` passa a
          ser o enviado): o botão de envio continua montado, e o foco de quem enviou fica
          nele em vez de cair no <body> (ARQUITETURA §15). */}
      <Fragment key={formKey}>
        {/* O cliente vem da tela (campo oculto): o erro dele (cliente arquivado no meio do caminho)
          aparece no alerta do formulário. */}
        <FormAlerts
          state={state}
          fields={[...FIELDS, 'clientUlid']}
          localError={sizeGuard.error ?? fieldErrors(state, 'clientUlid')?.[0] ?? null}
        />
        <input type="hidden" name={TASK_FORM_FIELDS.clientUlid} value={clientUlid} />
        <Field id="tarefa-titulo" label="Título" errors={errors('title')}>
          <Input
            {...fieldA11y('tarefa-titulo', errors('title'))}
            name={TASK_FORM_FIELDS.title}
            maxLength={TASK_TITLE_MAX}
            aria-required="true"
            autoComplete="off"
            // O formulário abre por um clique em "Nova tarefa": o foco vai para o primeiro campo.
            autoFocus
            defaultValue={value('title', '')}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field id="tarefa-responsavel" label="Responsável" errors={errors('assignee')}>
            <Select
              {...fieldA11y('tarefa-responsavel', errors('assignee'))}
              name={TASK_FORM_FIELDS.assignee}
              defaultValue={value('assignee', '')}
            >
              <option value="">Ninguém</option>
              {assignees.map((person) => (
                <option key={person.ulid} value={person.ulid}>
                  {person.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            id="tarefa-prazo"
            label="Prazo"
            errors={errors('dueAt')}
            hint={`Data e hora no fuso do cliente (${timeZoneLabel}).`}
          >
            <Input
              {...fieldA11y('tarefa-prazo', errors('dueAt'))}
              name={TASK_FORM_FIELDS.dueAt}
              type="datetime-local"
              defaultValue={value('dueAt', '')}
            />
          </Field>
          <Field id="tarefa-prioridade" label="Prioridade" errors={errors('priority')}>
            <Select
              {...fieldA11y('tarefa-prioridade', errors('priority'))}
              name={TASK_FORM_FIELDS.priority}
              defaultValue={value('priority', priority)}
              onChange={(event) => onPriorityChange(event.target.value)}
            >
              {priorities.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Fragment>
      {connected.lostAlert}
      <SubmitButton pendingLabel="Criando…">Criar tarefa</SubmitButton>
    </form>
  );
});
