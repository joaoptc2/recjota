'use client';

import { Fragment, useActionState } from 'react';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import { Checkbox, Field, fieldA11y, Input, Textarea } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';
import { DEADLINE_HOURS_MAX, DEADLINE_HOURS_MIN, GUIDELINES_MAX } from '@/shared/schemas/clients';

type State = ActionResult | null;

export interface ClientSettingsValues {
  approvalRequired: boolean;
  internalReviewRequired: boolean;
  approvalDeadlineHours: number;
  autoPublishOnApproval: boolean;
  brandGuidelines: string;
}

const FIELDS = [
  'approvalRequired',
  'internalReviewRequired',
  'autoPublishOnApproval',
  'approvalDeadlineHours',
  'brandGuidelines',
] as const;

/** Formulário "Configuração de aprovação" do cliente (client_settings). */
export function ClientSettingsForm({
  action,
  initial,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  initial: ClientSettingsValues;
}) {
  const [state, formAction] = useActionState(action, null);
  const failed = state !== null && !state.ok;
  const checked = (
    name: 'approvalRequired' | 'internalReviewRequired' | 'autoPublishOnApproval',
  ) => (failed ? fieldValue(state, name) === 'on' : initial[name]);
  const deadline =
    fieldValue(state, 'approvalDeadlineHours') ?? String(initial.approvalDeadlineHours);
  const guidelines = fieldValue(state, 'brandGuidelines') ?? initial.brandGuidelines;
  const formKey = JSON.stringify(failed ? state.values : initial);
  const sizeGuard = useFormSizeGuard(state);

  return (
    <>
      <FormAlerts state={state} fields={FIELDS} localError={sizeGuard.error} />
      <form action={formAction} onSubmit={sizeGuard.onSubmit} className="space-y-4" noValidate>
        {/* Só os campos são recriados quando o resultado muda (o `defaultValue` passa a
            ser o gravado ou o enviado): o botão de envio continua montado, e o foco de quem
            enviou fica nele em vez de cair no <body> (ARQUITETURA §15). */}
        <Fragment key={formKey}>
          <fieldset className="space-y-3">
            <legend className="sr-only">Regras de aprovação</legend>
            <Checkbox
              id="approvalRequired"
              name="approvalRequired"
              defaultChecked={checked('approvalRequired')}
              label="Aprovação obrigatória: o cliente precisa aprovar antes de publicar"
            />
            <Checkbox
              id="internalReviewRequired"
              name="internalReviewRequired"
              defaultChecked={checked('internalReviewRequired')}
              label="Revisão interna antes: a equipe revisa antes de enviar ao cliente"
            />
            <Checkbox
              id="autoPublishOnApproval"
              name="autoPublishOnApproval"
              defaultChecked={checked('autoPublishOnApproval')}
              label="Publicar ao aprovar: o post aprovado já vai para a fila de publicação"
            />
          </fieldset>
          <Field
            id="approvalDeadlineHours"
            label="Prazo de decisão (horas)"
            errors={fieldErrors(state, 'approvalDeadlineHours')}
            hint="Tempo que o cliente tem para decidir. O link de aprovação vale até 3 vezes esse prazo (no máximo 7 dias)."
          >
            <Input
              {...fieldA11y('approvalDeadlineHours', fieldErrors(state, 'approvalDeadlineHours'))}
              name="approvalDeadlineHours"
              type="number"
              inputMode="numeric"
              min={DEADLINE_HOURS_MIN}
              max={DEADLINE_HOURS_MAX}
              step={1}
              required
              defaultValue={deadline}
              className="max-w-40"
            />
          </Field>
          <Field
            id="brandGuidelines"
            label="Diretrizes da marca (opcional)"
            errors={fieldErrors(state, 'brandGuidelines')}
            hint="Tom de voz, palavras proibidas, cores e o que mais a equipe precisa lembrar ao criar."
          >
            <Textarea
              {...fieldA11y('brandGuidelines', fieldErrors(state, 'brandGuidelines'))}
              name="brandGuidelines"
              rows={4}
              maxLength={GUIDELINES_MAX}
              defaultValue={guidelines}
            />
          </Field>
        </Fragment>
        <div className="flex justify-end">
          <SubmitButton pendingLabel="Salvando…">Salvar configuração de aprovação</SubmitButton>
        </div>
      </form>
    </>
  );
}
