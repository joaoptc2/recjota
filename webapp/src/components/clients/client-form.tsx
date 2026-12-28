'use client';

import { Fragment } from 'react';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { BrDocumentInput } from '@/components/ui/br-document-input';
import { LinkButton } from '@/components/ui/button';
import { ColorField } from '@/components/ui/color-field';
import { Field, fieldA11y, Input, Select, Textarea } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';
import { ClientStatus } from '@/shared/enums/client-status';
import { CREATE_CONNECTION_MESSAGES, FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import {
  CLIENT_DOCUMENT_TEXT,
  CLIENT_TEXT_MAX,
  DOCUMENT_MAX,
  NOTES_MAX,
} from '@/shared/schemas/clients';

type State = ActionResult | null;

export interface ClientFormValues {
  name: string;
  legalName: string;
  document: string;
  timezone: string;
  contractStart: string;
  status: ClientStatus;
  notes: string;
  primaryColor: string;
}

const FIELDS = [
  'name',
  'legalName',
  'document',
  'timezone',
  'contractStart',
  'status',
  'notes',
  'primaryColor',
] as const;

/**
 * Cadastro e edição dos dados do cliente (tela nova, CLIENTES-186). Funciona
 * sem JavaScript (a Server Action é o `action`). Depois de um erro, os
 * campos voltam com o que foi digitado (`values`). O retorno (sucesso, erro
 * geral) fica junto do botão, e o erro de campo leva o foco ao campo. Sem
 * conexão (ou com a resposta inesperada do servidor), o formulário volta com
 * o que estava nos campos e o aviso junto do botão (ARQUITETURA §15).
 */
export const ClientForm = withActionConnection(function ClientForm({
  action,
  initial,
  brazilTimezones,
  otherTimezones,
  agencyColor,
  submitLabel,
  cancelHref,
  creating = false,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  initial: ClientFormValues;
  brazilTimezones: readonly string[];
  otherTimezones: readonly string[];
  agencyColor: string;
  submitLabel: string;
  cancelHref: string;
  /** Cadastro novo: o aviso de conexão lembra de conferir antes de enviar de novo. */
  creating?: boolean;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(connection, action, null, {
    messages: creating ? CREATE_CONNECTION_MESSAGES : FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const value = (name: (typeof FIELDS)[number]) =>
    fieldValue(state, name) ?? draft?.[name] ?? initial[name];
  const errors = (name: (typeof FIELDS)[number]) => fieldErrors(state, name);
  const formKey = JSON.stringify(state !== null && !state.ok ? state.values : initial);
  const sizeGuard = useFormSizeGuard(state);

  return (
    <form
      action={formAction}
      onSubmit={(event) => {
        sizeGuard.onSubmit(event);
        connected.onSubmit(event);
      }}
      className="grid gap-4 sm:grid-cols-2"
      noValidate
    >
      {/* Só os campos são recriados quando o resultado muda (o `defaultValue` passa a
            ser o gravado ou o enviado): o botão de envio continua montado, e o foco de quem
            enviou fica nele em vez de cair no <body> (ARQUITETURA §15). */}
      <Fragment key={formKey}>
        <Field id="name" label="Nome do cliente" errors={errors('name')} className="sm:col-span-2">
          <Input
            {...fieldA11y('name', errors('name'))}
            name="name"
            required
            maxLength={CLIENT_TEXT_MAX}
            autoComplete="organization"
            defaultValue={value('name')}
          />
        </Field>
        <Field id="legalName" label="Razão social (opcional)" errors={errors('legalName')}>
          <Input
            {...fieldA11y('legalName', errors('legalName'))}
            name="legalName"
            maxLength={CLIENT_TEXT_MAX}
            defaultValue={value('legalName')}
          />
        </Field>
        {/* CNPJ primeiro (ESPEC-FASE-5, D-D1 a D-D3): teclado de texto (o CNPJ novo tem letras) e
            a pontuação entra ao sair do campo; o servidor valida e grava normalizado. */}
        <Field
          id="document"
          label={CLIENT_DOCUMENT_TEXT.label}
          errors={errors('document')}
          hint={CLIENT_DOCUMENT_TEXT.hint}
        >
          <BrDocumentInput
            {...fieldA11y('document', errors('document'))}
            name="document"
            accepts="any"
            // O limite do schema (32), não o 24 do componente: o valor antigo fora do padrão pode ter
            // até 32 caracteres e continua editável (ESPEC-FASE-5, D-D3; desvio em _notas/f5-d2.md).
            maxLength={DOCUMENT_MAX}
            defaultValue={value('document')}
          />
        </Field>
        <Field
          id="timezone"
          label="Fuso horário"
          errors={errors('timezone')}
          hint="As datas deste cliente (posts, prazos, validade de acesso) aparecem neste fuso."
        >
          <Select
            {...fieldA11y('timezone', errors('timezone'))}
            name="timezone"
            defaultValue={value('timezone')}
          >
            <optgroup label="Brasil">
              {brazilTimezones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </optgroup>
            <optgroup label="Outros fusos">
              {otherTimezones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </optgroup>
          </Select>
        </Field>
        <Field id="status" label="Situação" errors={errors('status')}>
          <Select
            {...fieldA11y('status', errors('status'))}
            name="status"
            defaultValue={value('status')}
          >
            {ClientStatus.values.map((status) => (
              <option key={status} value={status}>
                {ClientStatus.label(status)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id="contractStart"
          label="Início do contrato (opcional)"
          errors={errors('contractStart')}
        >
          <Input
            {...fieldA11y('contractStart', errors('contractStart'))}
            name="contractStart"
            type="date"
            defaultValue={value('contractStart')}
          />
        </Field>
        <ColorField
          id="primaryColor"
          label="Cor do cliente (opcional)"
          defaultValue={value('primaryColor')}
          placeholder={agencyColor}
          errors={errors('primaryColor')}
          hint="Usada no portal e na página de aprovação. Em branco, vale a cor da agência."
          optional
        />
        <Field
          id="notes"
          label="Observações (opcional)"
          errors={errors('notes')}
          className="sm:col-span-2"
        >
          <Textarea
            {...fieldA11y('notes', errors('notes'))}
            name="notes"
            rows={4}
            maxLength={NOTES_MAX}
            defaultValue={value('notes')}
          />
        </Field>
      </Fragment>
      {/* O retorno fica junto do botão (o formulário é longo: no celular, um aviso no topo
            ficava fora da tela de quem tocou o botão; o erro de campo leva o foco ao campo,
            ARQUITETURA §15). */}
      <div className="min-w-0 sm:col-span-2 empty:hidden">
        <FormAlerts state={state} fields={FIELDS} localError={sizeGuard.error} className="" />
      </div>
      {connected.lostAlert !== null && <div className="sm:col-span-2">{connected.lostAlert}</div>}
      <div className="flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
        <LinkButton href={cancelHref} variant="secondary">
          Cancelar
        </LinkButton>
        <SubmitButton pendingLabel="Salvando…">{submitLabel}</SubmitButton>
      </div>
    </form>
  );
});
