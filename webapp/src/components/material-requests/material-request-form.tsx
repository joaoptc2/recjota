'use client';

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, startTransition, useEffect, useId, useRef, useState } from 'react';
import { type MaterialFormState, salvarPedidoMaterial } from '@/app/_actions/material-requests';
import { useFallbackActionState } from '@/components/feedback/action-connection';
import { focusFirstInvalidField, hasFieldErrors } from '@/components/feedback/field-error-focus';
import { Button, LinkButton } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { Field, FieldError, fieldA11y, Input, Label, Select, Textarea } from '@/components/ui/form';
import { MaterialItemKind } from '@/shared/enums/material-item-kind';
import { CREATE_CONNECTION_MESSAGES, FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import {
  MATERIAL_FORM_BLANK_ROWS,
  MATERIAL_HINT_MAX,
  MATERIAL_ITEMS_MAX,
  MATERIAL_LABEL_MAX,
  MATERIAL_MESSAGE_MAX,
  MATERIAL_TITLE_MAX,
} from '@/shared/rules/material-requests';
import { MATERIAL_FORM_FIELDS as F } from '@/shared/schemas/material-requests';

export interface MaterialFormInitial {
  clientUlid: string | null;
  title: string;
  message: string;
  dueOn: string;
  contentIdea: { ulid: string; title: string } | null;
  items: ReadonlyArray<{ label: string; hint: string; kind: MaterialItemKind; required: boolean }>;
}

interface Row {
  key: number;
  label: string;
  hint: string;
  kind: MaterialItemKind;
  required: boolean;
}

const KIND_OPTIONS = MaterialItemKind.values.map((value) => ({
  value,
  label: MaterialItemKind.label(value),
}));

const TOP_FIELDS = ['clientUlid', 'title', 'message', 'dueOn', 'contentIdeaUlid'] as const;

function blankRow(key: number): Row {
  return { key, label: '', hint: '', kind: MaterialItemKind.Media, required: true };
}

/** Linhas iniciais com chaves fixas (0, 1, 2…): servidor e navegador montam os mesmos `id`. */
function initialRows(items: MaterialFormInitial['items']): Row[] {
  const filled = items.map((item, index) => ({ key: index, ...item }));
  const blanks = filled.length === 0 ? MATERIAL_FORM_BLANK_ROWS : 1;
  const rows = [...filled];
  for (let index = 0; index < blanks; index++) {
    rows.push(blankRow(filled.length + index));
  }
  return rows.slice(0, Math.max(MATERIAL_ITEMS_MAX, filled.length));
}

function isBlank(row: Row): boolean {
  return row.label.trim() === '' && row.hint.trim() === '';
}

/**
 * "Novo pedido" e a edição do rascunho (ESPEC-FASE-5, FA.5; trilha A2): cliente, título, mensagem
 * ao cliente, prazo (opcional), o tema da pauta (quando veio de `?tema=`) e o checklist — cada
 * linha com o que o cliente precisa mandar, o tipo ("Foto ou vídeo" ou "Texto"), se é obrigatório
 * e uma dica. Linha em branco é ignorada. Os campos são controlados (as linhas mudam na tela), então
 * o formulário depende de JavaScript: a Server Action passa por `useFallbackActionState`, e a queda
 * de conexão aparece junto do botão com tudo o que foi digitado no lugar. Erro de um item aparece
 * na própria linha (a ordem do servidor conta só as linhas preenchidas).
 */
export function MaterialRequestForm({
  requestUlid,
  clients,
  initial,
  cancelHref,
}: {
  requestUlid: string | null;
  clients: ReadonlyArray<{ ulid: string; name: string }>;
  initial: MaterialFormInitial;
  cancelHref: string;
}) {
  const [state, dispatch, pending] = useFallbackActionState<MaterialFormState, FormData>(
    salvarPedidoMaterial,
    null,
    requestUlid === null ? CREATE_CONNECTION_MESSAGES : FORM_CONNECTION_MESSAGES,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const idPrefix = useId();
  const [clientUlid, setClientUlid] = useState(initial.clientUlid ?? '');
  const [title, setTitle] = useState(initial.title);
  const [message, setMessage] = useState(initial.message);
  const [dueOn, setDueOn] = useState(initial.dueOn);
  const [contentIdea, setContentIdea] = useState(initial.contentIdea);
  const [rows, setRows] = useState<Row[]>(() => initialRows(initial.items));
  const nextKey = useRef(initial.items.length + MATERIAL_FORM_BLANK_ROWS + 1);
  /** Linhas preenchidas no último envio (o servidor numera só elas). */
  const [submittedRows, setSubmittedRows] = useState<number[]>([]);
  const [submitted, setSubmitted] = useState(0);

  const failure = state !== null && !state.ok ? state : null;
  const errors = (field: string): string[] | undefined => failure?.errors[field];

  /** Erros por linha, a partir de `items.N.campo` (N conta só as linhas preenchidas). */
  const rowErrors = new Map<number, { label?: string[]; hint?: string[]; kind?: string[] }>();
  if (failure !== null) {
    for (const [key, messages] of Object.entries(failure.errors)) {
      const match = /^items\.(\d+)\.(label|hint|kind)$/.exec(key);
      if (match === null) continue;
      const rowKey = submittedRows[Number(match[1])];
      if (rowKey === undefined) continue;
      const entry = rowErrors.get(rowKey) ?? {};
      entry[match[2] as 'label' | 'hint' | 'kind'] = messages;
      rowErrors.set(rowKey, entry);
    }
  }
  const listError = errors('items')?.[0];
  const explained =
    TOP_FIELDS.some((field) => (errors(field)?.length ?? 0) > 0) ||
    listError !== undefined ||
    rowErrors.size > 0;
  const generalError =
    failure === null ? null : (failure.errors._form?.[0] ?? (explained ? null : failure.message));

  // Recusa com erro de campo: o foco vai ao primeiro campo inválido (ARQUITETURA §15).
  useEffect(() => {
    if (submitted > 0 && hasFieldErrors(state)) {
      focusFirstInvalidField(formRef.current);
    }
  }, [state, submitted]);

  function update(key: number, patch: Partial<Row>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function move(index: number, delta: -1 | 1) {
    setRows((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const [row] = next.splice(index, 1);
      if (row !== undefined) next.splice(target, 0, row);
      return next;
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSubmittedRows(rows.filter((row) => !isBlank(row)).map((row) => row.key));
    setSubmitted((count) => count + 1);
    startTransition(() => dispatch(data));
  }

  const clientName = clients.find((client) => client.ulid === clientUlid)?.name ?? null;

  return (
    <form ref={formRef} onSubmit={submit} className="grid grid-cols-1 gap-4" noValidate>
      {generalError !== null && (
        <Alert type="error" data-testid="form-error">
          {generalError}
        </Alert>
      )}
      {requestUlid !== null && <input type="hidden" name="requestUlid" value={requestUlid} />}
      {requestUlid === null ? (
        <Field id={`${idPrefix}-cliente`} label="Cliente" errors={errors('clientUlid')}>
          <Select
            {...fieldA11y(`${idPrefix}-cliente`, errors('clientUlid'))}
            name={F.clientUlid}
            value={clientUlid}
            aria-required="true"
            className="w-full max-w-full"
            onChange={(event) => {
              setClientUlid(event.target.value);
              // O tema da pauta é de um cliente: trocar o cliente desfaz a ligação.
              setContentIdea(null);
            }}
          >
            {clientUlid === '' && <option value="">Escolha o cliente</option>}
            {clients.map((client) => (
              <option key={client.ulid} value={client.ulid}>
                {client.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <div>
          <p className="text-sm font-medium">Cliente</p>
          <p className="mt-1 text-sm [overflow-wrap:anywhere]">
            {clientName ?? 'Cliente do pedido'}
          </p>
          <input type="hidden" name={F.clientUlid} value={clientUlid} />
        </div>
      )}
      <Field
        id={`${idPrefix}-titulo`}
        label="Título"
        errors={errors('title')}
        hint="Ex.: “Fotos da clínica para março”. O cliente vê este título."
      >
        <Input
          {...fieldA11y(`${idPrefix}-titulo`, errors('title'))}
          name={F.title}
          maxLength={MATERIAL_TITLE_MAX}
          aria-required="true"
          autoComplete="off"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </Field>
      <Field
        id={`${idPrefix}-mensagem`}
        label="Mensagem para o cliente (opcional)"
        errors={errors('message')}
        hint="Explique para que é o material e como prefere receber."
      >
        <Textarea
          {...fieldA11y(`${idPrefix}-mensagem`, errors('message'))}
          name={F.message}
          rows={4}
          maxLength={MATERIAL_MESSAGE_MAX}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
        />
      </Field>
      <Field
        id={`${idPrefix}-prazo`}
        label="Prazo (opcional)"
        errors={errors('dueOn')}
        hint="O cliente recebe lembretes antes do prazo e no dia."
      >
        <Input
          {...fieldA11y(`${idPrefix}-prazo`, errors('dueOn'))}
          type="date"
          name={F.dueOn}
          className="w-full sm:w-auto"
          value={dueOn}
          onChange={(event) => setDueOn(event.target.value)}
        />
      </Field>
      {contentIdea !== null && (
        <div className="rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-700">
          <input type="hidden" name={F.contentIdeaUlid} value={contentIdea.ulid} />
          <p>
            Ligado ao tema da pauta{' '}
            <span className="font-medium [overflow-wrap:anywhere]">{contentIdea.title}</span>.
          </p>
          <Button
            type="button"
            variant="ghost"
            className="mt-1 min-h-11 px-2 text-sm"
            onClick={() => setContentIdea(null)}
          >
            Tirar a ligação com o tema
          </Button>
          <FieldError id={`${idPrefix}-tema`} messages={errors('contentIdeaUlid')} />
        </div>
      )}
      {contentIdea === null && errors('contentIdeaUlid') !== undefined && (
        <Alert type="error">{errors('contentIdeaUlid')?.[0]}</Alert>
      )}

      <fieldset className="min-w-0">
        <legend className="text-sm font-semibold">O que o cliente precisa mandar</legend>
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
          Um item por linha (até {MATERIAL_ITEMS_MAX}). Linhas em branco são ignoradas.
        </p>
        {listError !== undefined && (
          <p className="mt-2 text-sm text-rose-700 dark:text-rose-400" data-testid="items-error">
            {listError}
          </p>
        )}
        <ol className="mt-3 space-y-3">
          {rows.map((row, index) => {
            const base = `${idPrefix}-item-${row.key}`;
            const rowError = rowErrors.get(row.key);
            return (
              <li
                key={row.key}
                data-material-row
                className="min-w-0 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
              >
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Item {index + 1}
                </p>
                <div className="mt-1 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
                  <div className="min-w-0">
                    <Label htmlFor={`${base}-rotulo`}>O que mandar</Label>
                    <Input
                      {...fieldA11y(`${base}-rotulo`, rowError?.label)}
                      name={F.itemLabel}
                      maxLength={MATERIAL_LABEL_MAX}
                      autoComplete="off"
                      placeholder={index === 0 ? 'Ex.: Fotos da fachada' : undefined}
                      value={row.label}
                      onChange={(event) => update(row.key, { label: event.target.value })}
                    />
                    <FieldError id={`${base}-rotulo`} messages={rowError?.label} />
                  </div>
                  <div>
                    <Label htmlFor={`${base}-tipo`}>Tipo</Label>
                    <Select
                      {...fieldA11y(`${base}-tipo`, rowError?.kind)}
                      name={F.itemKind}
                      className="w-full sm:w-auto"
                      value={row.kind}
                      onChange={(event) =>
                        update(row.key, { kind: event.target.value as MaterialItemKind })
                      }
                    >
                      {KIND_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </Select>
                    <FieldError id={`${base}-tipo`} messages={rowError?.kind} />
                  </div>
                  <div>
                    <Label htmlFor={`${base}-obrigatorio`}>Obrigatório?</Label>
                    <Select
                      id={`${base}-obrigatorio`}
                      name={F.itemRequired}
                      className="w-full sm:w-auto"
                      value={row.required ? 'sim' : 'nao'}
                      onChange={(event) =>
                        update(row.key, { required: event.target.value !== 'nao' })
                      }
                    >
                      <option value="sim">Obrigatório</option>
                      <option value="nao">Opcional</option>
                    </Select>
                  </div>
                </div>
                <div className="mt-3 min-w-0">
                  <Label htmlFor={`${base}-dica`}>Dica para o cliente (opcional)</Label>
                  <Input
                    {...fieldA11y(`${base}-dica`, rowError?.hint)}
                    name={F.itemHint}
                    maxLength={MATERIAL_HINT_MAX}
                    autoComplete="off"
                    placeholder={index === 0 ? 'Ex.: de dia, com a placa aparecendo' : undefined}
                    value={row.hint}
                    onChange={(event) => update(row.key, { hint: event.target.value })}
                  />
                  <FieldError id={`${base}-dica`} messages={rowError?.hint} />
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11 gap-1 px-2 text-sm"
                    disabled={index === 0}
                    focusableWhenDisabled
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp aria-hidden="true" size={16} />
                    Subir<span className="sr-only"> o item {index + 1}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11 gap-1 px-2 text-sm"
                    disabled={index === rows.length - 1}
                    focusableWhenDisabled
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown aria-hidden="true" size={16} />
                    Descer<span className="sr-only"> o item {index + 1}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11 gap-1 px-2 text-sm"
                    disabled={rows.length === 1}
                    focusableWhenDisabled
                    onClick={() =>
                      setRows((current) => current.filter((item) => item.key !== row.key))
                    }
                  >
                    <Trash2 aria-hidden="true" size={16} />
                    Remover<span className="sr-only"> o item {index + 1}</span>
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
        <Button
          type="button"
          variant="secondary"
          className="mt-3 min-h-11 w-full gap-1 sm:w-auto"
          disabled={rows.length >= MATERIAL_ITEMS_MAX}
          focusableWhenDisabled
          onClick={() => setRows((current) => [...current, blankRow(nextKey.current++)])}
        >
          <Plus aria-hidden="true" size={16} />
          Adicionar item
        </Button>
      </fieldset>

      {failure !== null && failure.status === 0 && (
        <Alert type="error" data-testid="action-connection-lost">
          {failure.message}
        </Alert>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <LinkButton href={cancelHref} variant="secondary" className="min-h-11">
          Cancelar
        </LinkButton>
        <Button type="submit" className="min-h-11" pending={pending} pendingLabel="Salvando…">
          Salvar rascunho
        </Button>
      </div>
    </form>
  );
}
