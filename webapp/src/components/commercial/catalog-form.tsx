'use client';

import { Fragment, useState } from 'react';
import type { CommercialFormState } from '@/app/_actions/commercial';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { LinkButton } from '@/components/ui/button';
import { Field, fieldA11y, Select } from '@/components/ui/form';
import { MoneyInput } from '@/components/ui/money-input';
import { SubmitButton } from '@/components/ui/submit-button';
import { BillingKind } from '@/shared/enums/billing-kind';
import { ServiceUnit } from '@/shared/enums/service-unit';
import {
  CATALOG_FORM_FIELDS,
  LICENSE_FORM_FIELDS as L,
} from '@/shared/rules/commercial/form-fields';
import {
  LICENSE_KIND_LABELS,
  LICENSE_KINDS,
  LICENSE_LIMITS,
  LICENSE_MEDIA,
  LICENSE_MEDIUM_LABELS,
  LICENSE_PURPOSE_LABELS,
  LICENSE_PURPOSES,
  type LicenseTerms,
} from '@/shared/rules/commercial/license';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { QUOTE_LIMITS } from '@/shared/rules/commercial/totals';
import { CREATE_CONNECTION_MESSAGES, FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { TextField } from './fields';

type CatalogField = Exclude<(typeof CATALOG_FORM_FIELDS)[number], 'lockVersion'>;

export interface CatalogFormInitial {
  name: string;
  description: string;
  unit: ServiceUnit;
  unitLabel: string;
  defaultPrice: string;
  billing: BillingKind;
  includedRevisionRounds: string;
  deliveryBusinessDays: string;
  /** Pacote de fotos (ESPEC-FASE-5, G5-D1/D2). */
  photosIncluded: string;
  extraPhotoPrice: string;
}

const C = COMMERCIAL_SCREEN_MESSAGES.catalog;

function checkedValue(value: string | undefined, fallback: boolean): boolean {
  return value === undefined ? fallback : value === 'on' || value === 'true' || value === '1';
}

function listValue(value: string | undefined, fallback: readonly string[]): readonly string[] {
  return value === undefined ? fallback : value.split(',').filter((item) => item !== '');
}

/**
 * Formulário do serviço do catálogo (ESPEC-FASES-2-4, G.2.1, item 3): Nome, Unidade, Preço padrão
 * (R$, `MoneyInput`), Cobrança ("Uma vez"/"Todo mês"), Rodadas incluídas, Prazo (dias úteis) e
 * Descrição; na unidade "Pacote de fotos" (ESPEC-FASE-5, G5-D1), "Fotos incluídas" e "Preço da
 * foto extra (R$)", e o preço vira "Valor do pacote (R$)"; na unidade "Licença de uso", a licença padrão (tipo, finalidade, mídias, prazo em
 * meses, território, exclusividade, crédito, edição e portfólio, este desligado por padrão). Sem
 * JavaScript tudo aparece; com ele, a licença só aparece na unidade "Licença de uso" (o servidor
 * também só lê a licença nessa unidade). No erro, os campos voltam com o que foi digitado.
 */
export const CatalogItemForm = withActionConnection(function CatalogItemForm({
  action,
  initial,
  license,
  lockVersion,
  submitLabel,
  cancelHref,
  connection,
}: {
  action: (state: CommercialFormState, formData: FormData) => Promise<CommercialFormState>;
  initial: CatalogFormInitial;
  license: LicenseTerms;
  /** Só na edição (trava otimista). */
  lockVersion?: number;
  submitLabel: string;
  cancelHref: string;
} & ConnectionProp) {
  const creating = lockVersion === undefined;
  const connected = useConnectedActionState<CommercialFormState>(connection, action, null, {
    messages: creating ? CREATE_CONNECTION_MESSAGES : FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const errors = (name: string) => fieldErrors(state, name);
  const text = (name: CatalogField): string =>
    fieldValue(state, name) ?? draft?.[name] ?? String(initial[name]);
  const raw = (name: string): string | undefined => fieldValue(state, name) ?? draft?.[name];
  const formKey = JSON.stringify(
    state !== null && !state.ok ? state.values : [initial, license, lockVersion],
  );
  const [unit, setUnit] = useState<string>(text('unit'));
  const isLicense = unit === ServiceUnit.LicencaUso;
  const isPhotoPackage = unit === ServiceUnit.PacoteFotos;
  const purposes = listValue(raw(L.purposes), license.purposes);
  const media = listValue(raw(L.media), license.media);
  const licenseError = (key: keyof LicenseTerms) => errors(`licenseDefaults.${key}`);

  return (
    <>
      <FormAlerts
        state={state}
        fields={[
          ...CATALOG_FORM_FIELDS,
          ...Object.keys(license).map((k) => `licenseDefaults.${k}`),
        ]}
      />
      <form
        action={formAction}
        onSubmit={connected.onSubmit}
        noValidate
        className="grid grid-cols-1 gap-4 sm:grid-cols-2"
        data-testid="catalog-item-form"
      >
        <Fragment key={formKey}>
          {lockVersion !== undefined && (
            <input type="hidden" name="lockVersion" value={lockVersion} />
          )}
          <TextField
            id="servico-nome"
            name="name"
            label="Nome"
            defaultValue={text('name')}
            errors={errors('name')}
            required
            maxLength={120}
            placeholder="Diária de foto"
            className="sm:col-span-2"
          />
          <Field id="servico-unidade" label="Unidade" errors={errors('unit')}>
            <Select
              {...fieldA11y('servico-unidade', errors('unit'))}
              name="unit"
              defaultValue={text('unit')}
              onChange={(event) => setUnit(event.target.value)}
              className="w-full"
            >
              {ServiceUnit.values.map((value) => (
                <option key={value} value={value}>
                  {ServiceUnit.label(value)}
                </option>
              ))}
            </Select>
          </Field>
          <TextField
            id="servico-rotulo-unidade"
            name="unitLabel"
            label="Nome da unidade no orçamento (opcional)"
            defaultValue={text('unitLabel')}
            errors={errors('unitLabel')}
            maxLength={QUOTE_LIMITS.unitLabelMax}
            hint="Só com a unidade “Outro”: como a unidade aparece no orçamento, como “sessão”."
          />
          <MoneyInput
            id="servico-preco"
            name="defaultPrice"
            label={isPhotoPackage ? C.packagePriceLabel : 'Preço padrão (R$)'}
            defaultValue={text('defaultPrice')}
            errors={errors('defaultPrice')}
            hint={C.priceHint}
          />
          <fieldset
            className={isPhotoPackage ? 'min-w-0 sm:col-span-2' : 'hidden'}
            data-testid="catalog-photo-package"
          >
            <legend className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Pacote de fotos
            </legend>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Só com a unidade “Pacote de fotos”. A galeria nova pode usar este pacote.
            </p>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField
                id="servico-fotos-incluidas"
                name="photosIncluded"
                label={C.photosIncludedLabel}
                defaultValue={text('photosIncluded')}
                errors={errors('photosIncluded')}
                inputMode="numeric"
                hint={C.photosIncludedHint}
              />
              <MoneyInput
                id="servico-preco-extra"
                name="extraPhotoPrice"
                label={C.extraPhotoLabel}
                defaultValue={text('extraPhotoPrice')}
                errors={errors('extraPhotoPrice')}
                hint={C.extraPhotoHint}
              />
            </div>
          </fieldset>
          <fieldset className="min-w-0">
            <legend className="label">Cobrança</legend>
            <div className="flex flex-wrap gap-2">
              {BillingKind.values.map((value) => (
                <label
                  key={value}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm has-[:checked]:border-slate-950 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand-600 dark:border-slate-700 dark:has-[:checked]:border-slate-50"
                >
                  <input
                    type="radio"
                    name="billing"
                    value={value}
                    defaultChecked={text('billing') === value}
                    className="size-4 accent-slate-950"
                  />
                  {BillingKind.label(value)}
                </label>
              ))}
            </div>
            {(errors('billing')?.length ?? 0) > 0 && (
              <p className="mt-1.5 text-sm text-rose-700 dark:text-rose-400">
                {errors('billing')?.[0]}
              </p>
            )}
          </fieldset>
          <TextField
            id="servico-rodadas"
            name="includedRevisionRounds"
            label="Rodadas de revisão incluídas (opcional)"
            defaultValue={text('includedRevisionRounds')}
            errors={errors('includedRevisionRounds')}
            inputMode="numeric"
          />
          <TextField
            id="servico-prazo"
            name="deliveryBusinessDays"
            label="Prazo de entrega em dias úteis (opcional)"
            defaultValue={text('deliveryBusinessDays')}
            errors={errors('deliveryBusinessDays')}
            inputMode="numeric"
          />
          <TextField
            id="servico-descricao"
            name="description"
            label="Descrição (opcional)"
            kind="textarea"
            defaultValue={text('description')}
            errors={errors('description')}
            maxLength={2000}
            hint="Diga o que está incluído (horas, equipe, locações). Sai no orçamento."
            className="sm:col-span-2"
          />

          <fieldset
            className={isLicense ? 'min-w-0 sm:col-span-2' : 'hidden'}
            aria-describedby="servico-licenca-dica"
            data-testid="catalog-license"
          >
            <legend className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Licença padrão
            </legend>
            <p
              id="servico-licenca-dica"
              className="mt-1 text-xs text-slate-600 dark:text-slate-400"
            >
              {C.licenseHint}
            </p>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="servico-licenca-tipo" label="Tipo" errors={licenseError('kind')}>
                <Select
                  {...fieldA11y('servico-licenca-tipo', licenseError('kind'))}
                  name={L.kind}
                  defaultValue={raw(L.kind) ?? license.kind}
                  className="w-full"
                >
                  {LICENSE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {LICENSE_KIND_LABELS[kind]}
                    </option>
                  ))}
                </Select>
              </Field>
              <TextField
                id="servico-licenca-territorio"
                name={L.territory}
                label="Território"
                defaultValue={raw(L.territory) ?? license.territory}
                errors={licenseError('territory')}
                maxLength={LICENSE_LIMITS.territoryMax}
                placeholder="Brasil"
              />
              <TextField
                id="servico-licenca-meses"
                name={L.termMonths}
                label="Prazo em meses (opcional)"
                defaultValue={
                  raw(L.termMonths) ??
                  (license.termMonths === null ? '' : String(license.termMonths))
                }
                errors={licenseError('termMonths')}
                inputMode="numeric"
                hint="Vazio = durante a vigência do contrato."
              />
              <fieldset className="min-w-0 sm:col-span-2">
                <legend className="label">Finalidades</legend>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-3">
                  {LICENSE_PURPOSES.map((purpose) => (
                    <label
                      key={purpose}
                      className="flex min-h-11 items-center gap-2 text-sm text-slate-700 dark:text-slate-200"
                    >
                      <input
                        type="checkbox"
                        name={L.purposes}
                        value={purpose}
                        defaultChecked={purposes.includes(purpose)}
                        className="size-4 rounded border-slate-300 accent-slate-950"
                      />
                      {LICENSE_PURPOSE_LABELS[purpose]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="min-w-0 sm:col-span-2">
                <legend className="label">
                  Mídias (nenhuma marcada = todas as das finalidades)
                </legend>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-3">
                  {LICENSE_MEDIA.map((medium) => (
                    <label
                      key={medium}
                      className="flex min-h-11 items-center gap-2 text-sm text-slate-700 dark:text-slate-200"
                    >
                      <input
                        type="checkbox"
                        name={L.media}
                        value={medium}
                        defaultChecked={media.includes(medium)}
                        className="size-4 rounded border-slate-300 accent-slate-950"
                      />
                      {LICENSE_MEDIUM_LABELS[medium]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
                {(
                  [
                    [
                      L.exclusive,
                      'Exclusiva (o cliente é o único que pode usar)',
                      license.exclusive,
                    ],
                    [L.creditRequired, 'Exige crédito da agência', license.creditRequired],
                    [L.editsAllowed, 'O cliente pode editar as obras', license.editsAllowed],
                    [
                      L.portfolioUse,
                      'A agência pode usar no portfólio (deixe desmarcado se houver imagem de paciente)',
                      license.portfolioUse,
                    ],
                  ] as const
                ).map(([name, label, fallback]) => (
                  <label
                    key={name}
                    className="flex min-h-11 items-center gap-2 text-sm text-slate-700 dark:text-slate-200"
                  >
                    <input
                      type="checkbox"
                      name={name}
                      defaultChecked={checkedValue(raw(name), fallback)}
                      className="size-4 rounded border-slate-300 accent-slate-950"
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          </fieldset>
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
