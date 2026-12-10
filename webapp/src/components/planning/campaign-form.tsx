'use client';

import { Fragment } from 'react';
import type { CampaignFormState } from '@/app/_actions/campaigns';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { LinkButton } from '@/components/ui/button';
import { ColorField } from '@/components/ui/color-field';
import { Field, fieldA11y, Input } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import { CAMPAIGN_NAME_MAX, CAMPAIGN_OBJECTIVE_MAX } from '@/shared/rules/campaigns';
import { CREATE_CONNECTION_MESSAGES, FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { CAMPAIGN_FORM_FIELDS } from '@/shared/schemas/campaigns';
import { ClientField } from './client-field';

const FIELDS = ['clientUlid', 'name', 'objective', 'startsOn', 'endsOn', 'color'] as const;

export interface CampaignFormInitial {
  name: string;
  objective: string;
  startsOn: string;
  endsOn: string;
  color: string;
}

/**
 * Campanha nova ou em edição (tela do webapp; `SaveCampaign`, POSTS-112):
 * nome, objetivo, início e fim (dias no fuso do cliente) e cor. Na campanha
 * nova, o cliente; na edição ele não muda. Funciona sem JavaScript (a Server
 * Action é o `action`); depois de um erro, os campos voltam com o que foi
 * digitado. Sem conexão (ou com a resposta inesperada do servidor), volta
 * com o que estava nos campos e o aviso junto do botão (ARQUITETURA §15).
 */
export const CampaignForm = withActionConnection(function CampaignForm({
  action,
  initial,
  clients,
  selectedClient,
  timeZoneLabel,
  submitLabel,
  cancelHref,
  connection,
}: {
  action: (state: CampaignFormState, formData: FormData) => Promise<CampaignFormState>;
  initial: CampaignFormInitial;
  /** Só na campanha nova: os clientes que a pessoa alcança. */
  clients?: ReadonlyArray<{ ulid: string; name: string }>;
  selectedClient?: string | null;
  /** Fuso do cliente da campanha em edição (as datas são dias nele). */
  timeZoneLabel?: string;
  submitLabel: string;
  cancelHref: string;
} & ConnectionProp) {
  const connected = useConnectedActionState<CampaignFormState>(connection, action, null, {
    // A campanha nova chega com a lista de clientes; a edição, sem ela.
    messages: clients !== undefined ? CREATE_CONNECTION_MESSAGES : FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const sizeGuard = useFormSizeGuard(state);
  const errors = (name: (typeof FIELDS)[number]) => fieldErrors(state, name);
  const value = (name: Exclude<(typeof FIELDS)[number], 'clientUlid'>) =>
    fieldValue(state, name) ?? draft?.[CAMPAIGN_FORM_FIELDS[name]] ?? initial[name];
  const formKey = JSON.stringify(state !== null && !state.ok ? state.values : initial);
  const datesHint =
    timeZoneLabel === undefined
      ? 'Dias no fuso do cliente. O fim vale até as 23:59.'
      : `Dias no fuso do cliente (${timeZoneLabel}). O fim vale até as 23:59.`;

  return (
    <>
      <FormAlerts state={state} fields={FIELDS} localError={sizeGuard.error} />
      <form
        action={formAction}
        onSubmit={(event) => {
          sizeGuard.onSubmit(event);
          connected.onSubmit(event);
        }}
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
                id="campanha-cliente"
                name={CAMPAIGN_FORM_FIELDS.clientUlid}
                options={clients}
                defaultValue={
                  fieldValue(state, 'clientUlid') ??
                  draft?.[CAMPAIGN_FORM_FIELDS.clientUlid] ??
                  selectedClient ??
                  ''
                }
                errors={errors('clientUlid')}
              />
            </div>
          )}
          <Field id="campanha-nome" label="Nome" errors={errors('name')} className="sm:col-span-2">
            <Input
              {...fieldA11y('campanha-nome', errors('name'))}
              name={CAMPAIGN_FORM_FIELDS.name}
              maxLength={CAMPAIGN_NAME_MAX}
              aria-required="true"
              autoComplete="off"
              defaultValue={value('name')}
            />
          </Field>
          <Field
            id="campanha-objetivo"
            label="Objetivo (opcional)"
            errors={errors('objective')}
            className="sm:col-span-2"
          >
            <Input
              {...fieldA11y('campanha-objetivo', errors('objective'))}
              name={CAMPAIGN_FORM_FIELDS.objective}
              maxLength={CAMPAIGN_OBJECTIVE_MAX}
              autoComplete="off"
              defaultValue={value('objective')}
            />
          </Field>
          <Field
            id="campanha-inicio"
            label="Início (opcional)"
            errors={errors('startsOn')}
            hint={datesHint}
          >
            <Input
              {...fieldA11y('campanha-inicio', errors('startsOn'))}
              name={CAMPAIGN_FORM_FIELDS.startsOn}
              type="date"
              min="1900-01-01"
              max="9998-12-31"
              defaultValue={value('startsOn')}
            />
          </Field>
          <Field id="campanha-fim" label="Fim (opcional)" errors={errors('endsOn')}>
            <Input
              {...fieldA11y('campanha-fim', errors('endsOn'))}
              name={CAMPAIGN_FORM_FIELDS.endsOn}
              type="date"
              min="1900-01-01"
              max="9998-12-31"
              defaultValue={value('endsOn')}
            />
          </Field>
          <ColorField
            id="campanha-cor"
            name={CAMPAIGN_FORM_FIELDS.color}
            label="Cor"
            defaultValue={value('color')}
            placeholder="#6366F1"
            errors={errors('color')}
            hint="Identifica a campanha nas listas. Em branco, vale #6366F1."
            optional
          />
        </Fragment>
        {connected.lostAlert !== null && (
          <div className="min-w-0 sm:col-span-2">{connected.lostAlert}</div>
        )}
        <div className="flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
          <LinkButton href={cancelHref} variant="secondary">
            Cancelar
          </LinkButton>
          <SubmitButton pendingLabel="Salvando…">{submitLabel}</SubmitButton>
        </div>
      </form>
    </>
  );
});
