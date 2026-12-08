'use client';

import { Fragment, useActionState } from 'react';
import type { EventFormState } from '@/app/_actions/calendar-events';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import { LinkButton } from '@/components/ui/button';
import { Field, fieldA11y, Input, Select, Textarea } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import {
  EVENT_DESCRIPTION_MAX,
  EVENT_LOCATION_MAX,
  EVENT_TITLE_MAX,
  EVENT_TYPE_OPTIONS,
} from '@/shared/rules/calendar-events';
import { EVENT_FORM_FIELDS } from '@/shared/schemas/calendar-events';
import { ClientField } from './client-field';

const FIELDS = [
  'clientUlid',
  'title',
  'type',
  'date',
  'startTime',
  'endTime',
  'location',
  'description',
] as const;

export interface EventFormInitial {
  title: string;
  type: string;
  date: string;
  startTime: string;
  endTime: string;
  location: string;
  description: string;
}

/**
 * Evento do calendário, novo ou em edição (tela do webapp, POSTS-121):
 * título, tipo, dia, hora de início e de término (vazias = o dia inteiro),
 * local e descrição. No evento novo, o cliente; na edição ele não muda.
 * Funciona sem JavaScript; depois de um erro, os campos voltam com o que foi
 * digitado.
 */
export function EventForm({
  action,
  initial,
  clients,
  selectedClient,
  timeZoneLabel,
  submitLabel,
  cancelHref,
}: {
  action: (state: EventFormState, formData: FormData) => Promise<EventFormState>;
  initial: EventFormInitial;
  clients?: ReadonlyArray<{ ulid: string; name: string }>;
  selectedClient?: string | null;
  timeZoneLabel?: string;
  submitLabel: string;
  cancelHref: string;
}) {
  const [state, formAction] = useActionState(action, null);
  const sizeGuard = useFormSizeGuard(state);
  const errors = (name: (typeof FIELDS)[number]) => fieldErrors(state, name);
  const value = (name: Exclude<(typeof FIELDS)[number], 'clientUlid'>) =>
    fieldValue(state, name) ?? initial[name];
  const formKey = JSON.stringify(state !== null && !state.ok ? state.values : initial);
  const zone =
    timeZoneLabel === undefined ? 'no fuso do cliente' : `no fuso do cliente (${timeZoneLabel})`;

  return (
    <>
      <FormAlerts state={state} fields={FIELDS} localError={sizeGuard.error} />
      <form
        action={formAction}
        onSubmit={sizeGuard.onSubmit}
        className="grid grid-cols-1 gap-4 sm:grid-cols-2"
        noValidate
      >
        {/* Só os campos são recriados quando o resultado muda (o `defaultValue` passa a
            ser o enviado): o botão de envio continua montado, e o foco de quem enviou fica
            nele em vez de cair no <body> (ARQUITETURA §15). */}
        <Fragment key={formKey}>
          {clients !== undefined && (
            <div className="min-w-0 sm:col-span-2">
              <ClientField
                id="evento-cliente"
                name={EVENT_FORM_FIELDS.clientUlid}
                options={clients}
                defaultValue={fieldValue(state, 'clientUlid') ?? selectedClient ?? ''}
                errors={errors('clientUlid')}
                hint="O evento aparece no calendário deste cliente, no fuso dele."
              />
            </div>
          )}
          <Field
            id="evento-titulo"
            label="Título"
            errors={errors('title')}
            className="sm:col-span-2"
          >
            <Input
              {...fieldA11y('evento-titulo', errors('title'))}
              name={EVENT_FORM_FIELDS.title}
              maxLength={EVENT_TITLE_MAX}
              aria-required="true"
              autoComplete="off"
              defaultValue={value('title')}
            />
          </Field>
          <Field id="evento-tipo" label="Tipo" errors={errors('type')}>
            <Select
              {...fieldA11y('evento-tipo', errors('type'))}
              name={EVENT_FORM_FIELDS.type}
              defaultValue={value('type')}
            >
              {EVENT_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="evento-dia" label="Dia" errors={errors('date')}>
            <Input
              {...fieldA11y('evento-dia', errors('date'))}
              name={EVENT_FORM_FIELDS.date}
              type="date"
              min="1900-01-01"
              max="9998-12-31"
              aria-required="true"
              defaultValue={value('date')}
            />
          </Field>
          <Field
            id="evento-inicio"
            label="Começa às (opcional)"
            errors={errors('startTime')}
            hint={`Sem hora, o evento vale o dia inteiro. Horas ${zone}.`}
          >
            <Input
              {...fieldA11y('evento-inicio', errors('startTime'))}
              name={EVENT_FORM_FIELDS.startTime}
              type="time"
              defaultValue={value('startTime')}
            />
          </Field>
          <Field id="evento-fim" label="Termina às (opcional)" errors={errors('endTime')}>
            <Input
              {...fieldA11y('evento-fim', errors('endTime'))}
              name={EVENT_FORM_FIELDS.endTime}
              type="time"
              defaultValue={value('endTime')}
            />
          </Field>
          <Field
            id="evento-local"
            label="Local (opcional)"
            errors={errors('location')}
            className="sm:col-span-2"
          >
            <Input
              {...fieldA11y('evento-local', errors('location'))}
              name={EVENT_FORM_FIELDS.location}
              maxLength={EVENT_LOCATION_MAX}
              autoComplete="off"
              defaultValue={value('location')}
            />
          </Field>
          <Field
            id="evento-descricao"
            label="Descrição (opcional)"
            errors={errors('description')}
            className="sm:col-span-2"
          >
            <Textarea
              {...fieldA11y('evento-descricao', errors('description'))}
              name={EVENT_FORM_FIELDS.description}
              rows={4}
              maxLength={EVENT_DESCRIPTION_MAX}
              defaultValue={value('description')}
            />
          </Field>
        </Fragment>
        <div className="flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
          <LinkButton href={cancelHref} variant="secondary">
            Cancelar
          </LinkButton>
          <SubmitButton pendingLabel="Salvando…">{submitLabel}</SubmitButton>
        </div>
      </form>
    </>
  );
}
