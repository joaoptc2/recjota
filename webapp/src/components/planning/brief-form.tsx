'use client';

import { Fragment, useActionState } from 'react';
import { type BriefFormState, registrarBriefing } from '@/app/_actions/briefs';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import { LinkButton } from '@/components/ui/button';
import { Field, fieldA11y, Input, Textarea } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import { BRIEF_BODY_MAX, BRIEF_TITLE_MAX } from '@/shared/rules/briefs';
import { BRIEF_FORM_FIELDS } from '@/shared/schemas/briefs';
import { ClientField } from './client-field';

const FIELDS = ['clientUlid', 'title', 'body'] as const;

/**
 * "Novo briefing" (tela do webapp, POSTS-117): cliente, título (até 255) e o
 * briefing (até 10.000, com as quebras de linha). Funciona sem JavaScript;
 * depois de um erro, os campos voltam com o que foi digitado.
 */
export function BriefForm({
  clients,
  selectedClient,
  cancelHref,
}: {
  clients: ReadonlyArray<{ ulid: string; name: string }>;
  selectedClient: string | null;
  cancelHref: string;
}) {
  const [state, formAction] = useActionState<BriefFormState, FormData>(registrarBriefing, null);
  const sizeGuard = useFormSizeGuard(state);
  const errors = (name: (typeof FIELDS)[number]) => fieldErrors(state, name);
  const formKey = JSON.stringify(state !== null && !state.ok ? state.values : null);

  return (
    <>
      <FormAlerts state={state} fields={FIELDS} localError={sizeGuard.error} />
      <form
        action={formAction}
        onSubmit={sizeGuard.onSubmit}
        className="grid grid-cols-1 gap-4"
        noValidate
      >
        {/* Só os campos são recriados quando o resultado muda (o `defaultValue` passa a
            ser o enviado): o botão de envio continua montado, e o foco de quem enviou fica
            nele em vez de cair no <body> (ARQUITETURA §15). */}
        <Fragment key={formKey}>
          <ClientField
            id="briefing-cliente"
            name={BRIEF_FORM_FIELDS.clientUlid}
            options={clients}
            defaultValue={fieldValue(state, 'clientUlid') ?? selectedClient ?? ''}
            errors={errors('clientUlid')}
          />
          <Field id="briefing-titulo" label="Título" errors={errors('title')}>
            <Input
              {...fieldA11y('briefing-titulo', errors('title'))}
              name={BRIEF_FORM_FIELDS.title}
              maxLength={BRIEF_TITLE_MAX}
              aria-required="true"
              autoComplete="off"
              defaultValue={fieldValue(state, 'title') ?? ''}
            />
          </Field>
          <Field
            id="briefing-texto"
            label="Briefing (opcional)"
            errors={errors('body')}
            hint="O que o cliente pediu: objetivo, público, formato, prazos e referências."
          >
            <Textarea
              {...fieldA11y('briefing-texto', errors('body'))}
              name={BRIEF_FORM_FIELDS.body}
              rows={8}
              maxLength={BRIEF_BODY_MAX}
              defaultValue={fieldValue(state, 'body') ?? ''}
            />
          </Field>
        </Fragment>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <LinkButton href={cancelHref} variant="secondary">
            Cancelar
          </LinkButton>
          <SubmitButton pendingLabel="Registrando…">Registrar briefing</SubmitButton>
        </div>
      </form>
    </>
  );
}
