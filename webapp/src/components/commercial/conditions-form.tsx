'use client';

import { useId, useState } from 'react';
import type { CommercialFormState } from '@/app/_actions/commercial';
import { FormAlerts, fieldErrors } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { Field, fieldA11y, Input, Select, Textarea } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import {
  QUOTE_CONDITION_KEYS,
  QUOTE_CONDITION_LIMITS,
  QUOTE_CONDITION_TITLES,
  type QuoteCondition,
  type QuoteConditionKey,
  REQUIRED_CONDITION_KEYS,
  SUGGESTED_QUOTE_CONDITIONS,
} from '@/shared/rules/commercial/conditions';
import { CONDITION_FORM_FIELDS as F } from '@/shared/rules/commercial/form-fields';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';

const S = COMMERCIAL_SCREEN_MESSAGES.settings;

function isRequired(key: QuoteConditionKey): boolean {
  return REQUIRED_CONDITION_KEYS.includes(key);
}

/**
 * "Condições padrão" de Configurações › Comercial (ESPEC-FASES-2-4, G.2.1, item 2): um bloco por
 * condição (Pagamento, Prazos, Revisões, Direitos de uso, Não inclui, Validade e os opcionais
 * Garantia, Infraestrutura e Suporte), com título e texto. Os seis obrigatórios não saem; os
 * opcionais entram por "Adicionar bloco" e saem por "Remover". **Restaurar texto sugerido** põe
 * de volta, nos campos, o texto sugerido dos blocos que têm um (nada é gravado até **Salvar
 * condições**; o aviso diz isso). Os campos vão repetidos na ordem da tela.
 */
export const DefaultConditionsForm = withActionConnection(function DefaultConditionsForm({
  action,
  initial,
  lockVersion,
  canEdit,
  connection,
}: {
  action: (state: CommercialFormState, formData: FormData) => Promise<CommercialFormState>;
  initial: readonly QuoteCondition[];
  lockVersion: number;
  canEdit: boolean;
} & ConnectionProp) {
  const connected = useConnectedActionState<CommercialFormState>(connection, action, null, {
    messages: FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction } = connected;
  const [blocks, setBlocks] = useState<QuoteCondition[]>(() =>
    initial.map((block) => ({ ...block })),
  );
  const [restored, setRestored] = useState(false);
  const [toAdd, setToAdd] = useState<string>('');
  const baseId = useId();
  const missing = QUOTE_CONDITION_KEYS.filter((key) => !blocks.some((block) => block.key === key));

  function update(index: number, patch: Partial<QuoteCondition>) {
    setRestored(false);
    setBlocks((current) =>
      current.map((block, i) => (i === index ? { ...block, ...patch } : block)),
    );
  }

  function restore() {
    setBlocks((current) =>
      current.map((block) => {
        const suggested = SUGGESTED_QUOTE_CONDITIONS.find((item) => item.key === block.key);
        return suggested === undefined ? block : { ...suggested };
      }),
    );
    setRestored(true);
  }

  function add() {
    const key = missing.find((candidate) => candidate === toAdd);
    if (key === undefined) {
      return;
    }
    setRestored(false);
    setBlocks((current) => [...current, { key, title: QUOTE_CONDITION_TITLES[key], body: '' }]);
    setToAdd('');
  }

  function remove(index: number) {
    setRestored(false);
    setBlocks((current) => current.filter((_, i) => i !== index));
  }

  return (
    <>
      <FormAlerts state={state} fields={[]} />
      <form
        action={formAction}
        onSubmit={connected.onSubmit}
        noValidate
        data-testid="commercial-conditions-form"
      >
        <input type="hidden" name={F.lockVersion} value={lockVersion} />
        <fieldset disabled={!canEdit} className="min-w-0">
          <legend className="sr-only">Condições padrão</legend>
          <ol className="flex flex-col gap-4">
            {blocks.map((block, index) => {
              const titleId = `${baseId}-titulo-${block.key}`;
              const bodyId = `${baseId}-texto-${block.key}`;
              const titleErrors = fieldErrors(state, `conditions.${index}.title`);
              const bodyErrors = fieldErrors(state, `conditions.${index}.body`);
              return (
                <li
                  key={block.key}
                  className="min-w-0 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
                  data-testid={`condition-${block.key}`}
                >
                  <input type="hidden" name={F.key} value={block.key} />
                  <div className="grid min-w-0 grid-cols-1 gap-3">
                    <Field id={titleId} label="Título do bloco" errors={titleErrors}>
                      <Input
                        {...fieldA11y(titleId, titleErrors)}
                        name={F.title}
                        value={block.title}
                        maxLength={QUOTE_CONDITION_LIMITS.titleMax}
                        autoComplete="off"
                        onChange={(event) => update(index, { title: event.target.value })}
                      />
                    </Field>
                    <Field
                      id={bodyId}
                      label={`Texto de ${QUOTE_CONDITION_TITLES[block.key]}`}
                      errors={bodyErrors}
                    >
                      <Textarea
                        {...fieldA11y(bodyId, bodyErrors)}
                        name={F.body}
                        value={block.body}
                        rows={4}
                        maxLength={QUOTE_CONDITION_LIMITS.bodyMax}
                        onChange={(event) => update(index, { body: event.target.value })}
                      />
                    </Field>
                    {!isRequired(block.key) && canEdit && (
                      <div>
                        <Button
                          type="button"
                          variant="ghost"
                          className="px-3 py-1.5 text-xs"
                          onClick={() => remove(index)}
                        >
                          Remover {QUOTE_CONDITION_TITLES[block.key]}
                        </Button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {canEdit && missing.length > 0 && (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="min-w-0 sm:w-64">
                <label htmlFor={`${baseId}-adicionar`} className="label">
                  Bloco opcional
                </label>
                <Select
                  id={`${baseId}-adicionar`}
                  value={toAdd}
                  onChange={(event) => setToAdd(event.target.value)}
                  className="w-full"
                >
                  <option value="">Escolha um bloco</option>
                  {missing.map((key) => (
                    <option key={key} value={key}>
                      {QUOTE_CONDITION_TITLES[key]}
                    </option>
                  ))}
                </Select>
              </div>
              <Button type="button" variant="secondary" onClick={add} disabled={toAdd === ''}>
                Adicionar bloco
              </Button>
            </div>
          )}
        </fieldset>
        <p role="status" className="mt-3 text-sm text-slate-600 dark:text-slate-300">
          {restored ? S.conditionsRestored : ''}
        </p>
        {connected.lostAlert !== null && <div className="mt-4">{connected.lostAlert}</div>}
        {canEdit && (
          <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" onClick={restore}>
              Restaurar texto sugerido
            </Button>
            <SubmitButton pendingLabel="Salvando…">Salvar condições</SubmitButton>
          </div>
        )}
      </form>
    </>
  );
});
