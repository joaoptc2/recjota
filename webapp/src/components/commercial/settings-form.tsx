'use client';

import { Fragment } from 'react';
import type { CommercialFormState } from '@/app/_actions/commercial';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { Field, fieldA11y, Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import { SETTINGS_FORM_FIELDS } from '@/shared/rules/commercial/form-fields';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { COMMERCIAL_SETTINGS_LIMITS } from '@/shared/rules/commercial/settings';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { TextField } from './fields';

type FieldName = Exclude<(typeof SETTINGS_FORM_FIELDS)[number], 'lockVersion'>;

export type CommercialSettingsInitial = Record<
  Exclude<FieldName, 'nextQuoteNumber' | 'nextContractNumber'>,
  string
>;

const S = COMMERCIAL_SCREEN_MESSAGES.settings;

/**
 * "Dados da contratada" de Configurações › Comercial (ESPEC-FASES-2-4, G.2.1, item 1): razão
 * social, CNPJ (pode ficar em branco até o dono cadastrar; preenchido, tem de ser válido),
 * endereço, contato, representante que assina (owner ou admin ativo) e cargo,
 * foro, validade, prazo para assinar, multa e juros PJ, índice, aviso de incidente LGPD,
 * suboperadores e os "Próximo número de … em <ano>" (só aumentam: o servidor recusa o menor com
 * "O próximo número não pode voltar…"). Quem não edita (gestor) vê os campos desabilitados, sem
 * o botão. Funciona sem JavaScript; no erro, os campos voltam com o que foi digitado e o foco vai
 * ao primeiro campo com erro; outra pessoa salvou no meio → 409 com o que fazer.
 */
export const CommercialSettingsForm = withActionConnection(function CommercialSettingsForm({
  action,
  initial,
  canEdit,
  lockVersion,
  year,
  nextQuoteNumber,
  nextContractNumber,
  signerCandidates,
  connection,
}: {
  action: (state: CommercialFormState, formData: FormData) => Promise<CommercialFormState>;
  initial: CommercialSettingsInitial;
  canEdit: boolean;
  lockVersion: number;
  year: number;
  nextQuoteNumber: number;
  nextContractNumber: number;
  signerCandidates: ReadonlyArray<{ ulid: string; name: string; roleLabel: string }>;
} & ConnectionProp) {
  const connected = useConnectedActionState<CommercialFormState>(connection, action, null, {
    messages: FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const errors = (name: FieldName) => fieldErrors(state, name);
  const text = (name: FieldName): string => {
    const fallback =
      name === 'nextQuoteNumber'
        ? String(nextQuoteNumber)
        : name === 'nextContractNumber'
          ? String(nextContractNumber)
          : initial[name];
    return fieldValue(state, name) ?? draft?.[name] ?? fallback;
  };
  const formKey = JSON.stringify(
    state !== null && !state.ok ? state.values : [initial, lockVersion],
  );
  const field = (
    name: FieldName,
    label: string,
    extra: Partial<Parameters<typeof TextField>[0]> = {},
  ) => (
    <TextField
      id={`comercial-${name}`}
      name={name}
      label={label}
      defaultValue={text(name)}
      errors={errors(name)}
      {...extra}
    />
  );

  return (
    <>
      <FormAlerts state={state} fields={SETTINGS_FORM_FIELDS} />
      <form
        action={formAction}
        onSubmit={connected.onSubmit}
        noValidate
        data-testid="commercial-settings-form"
      >
        <fieldset disabled={!canEdit} className="min-w-0">
          <legend className="sr-only">Dados da contratada</legend>
          <Fragment key={formKey}>
            <input type="hidden" name="lockVersion" value={lockVersion} />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {field('legalName', 'Razão social', {
                required: true,
                maxLength: 160,
                className: 'sm:col-span-2',
              })}
              {field('tradeName', 'Nome fantasia (opcional)', { maxLength: 120 })}
              {field('document', 'CNPJ', {
                inputMode: 'text',
                maxLength: 18,
                hint: S.cnpjHint,
              })}
              {field('address', 'Endereço (opcional)', {
                maxLength: 240,
                className: 'sm:col-span-2',
              })}
              {field('cityUf', 'Cidade/UF', { maxLength: 80, placeholder: 'Recife/PE' })}
              {field('email', 'E-mail', { kind: 'email', maxLength: 160, autoComplete: 'email' })}
              {field('phone', 'Telefone', { kind: 'tel', maxLength: 40 })}
              {field('website', 'Site', { maxLength: 160, placeholder: 'recjota.com.br' })}
            </div>

            <h3 className="mt-6 text-sm font-semibold text-slate-900 dark:text-slate-100">
              Quem assina pela contratada
            </h3>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field
                id="comercial-signerUserUlid"
                label="Representante que assina"
                errors={errors('signerUserUlid')}
                hint={
                  signerCandidates.length === 0
                    ? S.noSignerCandidates
                    : 'Proprietário ou administrador ativo.'
                }
              >
                <Select
                  {...fieldA11y('comercial-signerUserUlid', errors('signerUserUlid'))}
                  name="signerUserUlid"
                  defaultValue={text('signerUserUlid')}
                  className="w-full"
                >
                  <option value="">Escolher depois</option>
                  {signerCandidates.map((person) => (
                    <option key={person.ulid} value={person.ulid}>
                      {person.roleLabel === ''
                        ? person.name
                        : `${person.name} (${person.roleLabel})`}
                    </option>
                  ))}
                </Select>
              </Field>
              {field('signerTitle', 'Cargo (opcional)', { maxLength: 80, placeholder: 'Sócia' })}
            </div>

            <h3 className="mt-6 text-sm font-semibold text-slate-900 dark:text-slate-100">
              Prazos e regras dos documentos
            </h3>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              {field('forumCityUf', 'Foro', {
                required: true,
                maxLength: 80,
                placeholder: 'Recife/PE',
              })}
              {field('correctionIndex', 'Índice de correção', {
                required: true,
                maxLength: 40,
                placeholder: 'IPCA',
              })}
              {field('quoteValidityDays', 'Validade do orçamento (dias)', {
                inputMode: 'numeric',
                required: true,
                hint: `De ${COMMERCIAL_SETTINGS_LIMITS.quoteValidityDaysMin} a ${COMMERCIAL_SETTINGS_LIMITS.quoteValidityDaysMax} dias.`,
              })}
              {field('signatureDeadlineDays', 'Prazo para assinar o contrato (dias)', {
                inputMode: 'numeric',
                required: true,
                hint: `De ${COMMERCIAL_SETTINGS_LIMITS.signatureDeadlineDaysMin} a ${COMMERCIAL_SETTINGS_LIMITS.signatureDeadlineDaysMax} dias.`,
              })}
              {field('lateFeeBpsPj', 'Multa por atraso, empresa (%)', {
                inputMode: 'decimal',
                required: true,
                hint: 'Para pessoa física, o contrato limita a multa a 2%.',
              })}
              {field('interestMonthlyBpsPj', 'Juros ao mês, empresa (%)', {
                inputMode: 'decimal',
                required: true,
              })}
              {field('incidentNoticeBusinessDays', 'Aviso de incidente LGPD (dias úteis)', {
                inputMode: 'numeric',
                required: true,
              })}
              {field('suboperators', 'Suboperadores (opcional)', {
                kind: 'textarea',
                maxLength: 1000,
                rows: 3,
                hint: 'Serviços que tratam dados do cliente em nome da agência, como hospedagem e e-mail.',
                className: 'sm:col-span-2',
              })}
            </div>

            <h3 className="mt-6 text-sm font-semibold text-slate-900 dark:text-slate-100">
              Numeração
            </h3>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              {field('nextQuoteNumber', `Próximo número de orçamento em ${year}`, {
                inputMode: 'numeric',
                hint: S.nextNumberHint(nextQuoteNumber),
              })}
              {field('nextContractNumber', `Próximo número de contrato em ${year}`, {
                inputMode: 'numeric',
                hint: S.nextNumberHint(nextContractNumber),
              })}
            </div>
          </Fragment>
        </fieldset>
        {connected.lostAlert !== null && <div className="mt-4">{connected.lostAlert}</div>}
        {canEdit && (
          <div className="mt-6 flex justify-end">
            <SubmitButton pendingLabel="Salvando…">Salvar dados da contratada</SubmitButton>
          </div>
        )}
      </form>
    </>
  );
});
