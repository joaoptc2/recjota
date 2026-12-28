'use client';

import { Fragment, useEffect, useState } from 'react';
import type { GalleryFormState } from '@/app/_actions/galleries';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { ClientField } from '@/components/planning/client-field';
import { LinkButton } from '@/components/ui/button';
import { Field, fieldA11y, Input, Select, Textarea } from '@/components/ui/form';
import { useFormSizeGuard } from '@/components/ui/form-size-guard';
import { MoneyInput } from '@/components/ui/money-input';
import { SubmitButton } from '@/components/ui/submit-button';
import { GalleryMode } from '@/shared/enums/gallery-mode';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import {
  CONTRACT_PACKAGE_PARAM,
  type ContractGalleryOffer,
  CUSTOM_PACKAGE_CHOICE,
} from '@/shared/rules/commercial/gallery-package';
import { CREATE_CONNECTION_MESSAGES, FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { GALLERY_LIMITS, GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { GALLERY_FORM_FIELDS as F } from '@/shared/schemas/galleries';

const FIELDS = [
  'clientUlid',
  'title',
  'mode',
  'sessionDate',
  'includedCount',
  'allowExtras',
  'extraPrice',
  'dueLocal',
  'package',
  'expiresOn',
  'containsPatients',
  'message',
] as const;

/** Campos que ficam em "Mais opções" (abre sozinho quando um deles tem erro). */
const ADVANCED = ['message'] as const;

export interface GalleryFormInitial {
  title: string;
  mode: GalleryMode;
  sessionDate: string;
  includedCount: string;
  allowExtras: boolean;
  extraPrice: string;
  dueLocal: string;
  /** Campo "Pacote" (G5-D4): `personalizado`, `catalogo:<ULID>` ou `contrato:<ULID>`. */
  package: string;
  expiresOn: string;
  containsPatients: boolean;
  message: string;
  lockVersion?: number;
}

/** O combinado aplicado pelo atalho (vale só para a montagem do formulário em que foi aplicado). */
interface AppliedPackage {
  offer: ContractGalleryOffer;
  formKey: string;
  includedTick: number;
  extrasTick: number;
}

function checked(value: string | undefined, fallback: boolean): boolean {
  return value === undefined ? fallback : value === 'on' || value === 'true' || value === '1';
}

/** Uma opção do campo "Pacote" com o valor que vai no `FormData`. */
function packageOptionOf(offer: ContractGalleryOffer): { value: string; label: string } | null {
  return offer.choice === undefined ? null : { value: offer.choice, label: offer.label };
}

/**
 * "Nova galeria" e a aba "Configurações" (ESPEC-FASES-2-4, F.2.1-A; ESPEC-FASE-5, G5-D4): título,
 * data da sessão, modo ("Seleção e entrega" ou "Só entrega"), o campo "Pacote" (combinado do
 * contrato, pacotes do catálogo ou "Personalizado": escolher preenche os campos, nada trava),
 * fotos incluídas, extras com o preço (`MoneyInput`), prazo (vencido, o link para de abrir; as
 * fotos ficam), "Disponível até", "Tem fotos de paciente" (com o aviso da LGPD) e o recado. No
 * modo "Só entrega" o pacote, as extras e o prazo somem (o servidor também os ignora). Os
 * avançados ficam em "Mais opções". Datas no fuso do cliente (`timeZoneLabel`).
 * Funciona sem JavaScript (a Server Action é o `action`); depois de um erro, os campos voltam
 * com o que foi digitado, e o foco vai ao primeiro campo com erro. Na edição vai a versão lida
 * (`lockVersion`): outra pessoa salvou no meio → 409 com o que fazer.
 */
export const GalleryForm = withActionConnection(function GalleryForm({
  action,
  initial,
  clients,
  selectedClient,
  timeZoneLabel,
  submitLabel,
  cancelHref,
  modeLocked = false,
  packageLockedNote = null,
  contractOffers,
  packageOffers = [],
  currentPackage = null,
  catalogHref = null,
  connection,
}: {
  action: (state: GalleryFormState, formData: FormData) => Promise<GalleryFormState>;
  initial: GalleryFormInitial;
  /** Só na galeria nova: os clientes que a pessoa alcança. */
  clients?: ReadonlyArray<{ ulid: string; name: string }>;
  selectedClient?: string | null;
  timeZoneLabel: string;
  submitLabel: string;
  cancelHref?: string;
  /** Galeria publicada: o modo não muda mais. */
  modeLocked?: boolean;
  /** Escolha enviada: o pacote e o preço só mudam depois de reabrir. */
  packageLockedNote?: string | null;
  /**
   * O combinado do contrato assinado de cada cliente, por ULID (passo C12; G5-D4). Vira a opção
   * "Combinado do contrato: …" do campo "Pacote" (pré-escolhida na galeria nova).
   */
  contractOffers?: Readonly<Record<string, ContractGalleryOffer>>;
  /** Os pacotes de fotos ativos do catálogo (G5-D1), como opções do campo "Pacote". */
  packageOffers?: readonly ContractGalleryOffer[];
  /**
   * Aba "Configurações": a origem congelada da galeria quando ela não está mais entre as opções
   * (pacote arquivado ou contrato trocado), para salvar sem mudar o pacote.
   */
  currentPackage?: { value: string; label: string } | null;
  /** "Comercial › Catálogo" vira link só para quem pode cadastrar pacotes. */
  catalogHref?: string | null;
} & ConnectionProp) {
  const creating = clients !== undefined;
  const connected = useConnectedActionState<GalleryFormState>(connection, action, null, {
    messages: creating ? CREATE_CONNECTION_MESSAGES : FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const sizeGuard = useFormSizeGuard(state);
  const errors = (name: (typeof FIELDS)[number]) => fieldErrors(state, name);
  const text = (name: Exclude<(typeof FIELDS)[number], 'allowExtras' | 'containsPatients'>) =>
    fieldValue(state, name) ??
    draft?.[F[name]] ??
    (name === 'clientUlid'
      ? (selectedClient ?? '')
      : String(initial[name as keyof GalleryFormInitial] ?? ''));
  const flag = (name: 'allowExtras' | 'containsPatients') =>
    checked(fieldValue(state, name) ?? draft?.[F[name]], initial[name]);
  const formKey = JSON.stringify(state !== null && !state.ok ? state.values : initial);
  const [mode, setMode] = useState<string>(text('mode'));
  const selection = mode !== GalleryMode.Delivery;
  const advancedHasError = ADVANCED.some((name) => (errors(name)?.length ?? 0) > 0);
  // O atalho do contrato segue o cliente escolhido no seletor (o `select` não é controlado: o
  // `onChange` do formulário acompanha). Sem JavaScript, é um link que reabre a página preenchida.
  const [clientUlid, setClientUlid] = useState<string>(text('clientUlid'));
  const [hydrated, setHydrated] = useState(false);
  const [applied, setApplied] = useState<AppliedPackage | null>(null);
  const [packageChoice, setPackageChoice] = useState<string>(
    text('package') === '' ? CUSTOM_PACKAGE_CHOICE : text('package'),
  );
  useEffect(() => setHydrated(true), []);
  const offer =
    clientUlid !== '' || !creating
      ? (contractOffers?.[creating ? clientUlid : (Object.keys(contractOffers ?? {})[0] ?? '')] ??
        null)
      : null;
  const offersByChoice = new Map<string, ContractGalleryOffer>();
  for (const candidate of [...(offer === null ? [] : [offer]), ...packageOffers]) {
    if (candidate.choice !== undefined) {
      offersByChoice.set(candidate.choice, candidate);
    }
  }
  const packageOptions = [
    ...(offer === null ? [] : [packageOptionOf(offer)]),
    ...packageOffers.map(packageOptionOf),
  ].filter((option): option is { value: string; label: string } => option !== null);
  if (
    currentPackage !== null &&
    currentPackage.value !== CUSTOM_PACKAGE_CHOICE &&
    !packageOptions.some((option) => option.value === currentPackage.value)
  ) {
    packageOptions.unshift(currentPackage);
  }
  const selectedPackage = packageOptions.some((option) => option.value === packageChoice)
    ? packageChoice
    : CUSTOM_PACKAGE_CHOICE;
  const noPackages = packageOptions.length === 0;
  const current = applied !== null && applied.formKey === formKey ? applied : null;
  const includedDefault = current?.offer.values.includedCount ?? text('includedCount');
  const extrasValues =
    current !== null && current.offer.values.allowExtras !== null ? current.offer.values : null;
  const allowExtrasDefault = extrasValues?.allowExtras ?? flag('allowExtras');
  const extraPriceDefault = extrasValues?.extraPrice ?? text('extraPrice');
  function applyOffer(next: ContractGalleryOffer) {
    setApplied((previous) => {
      const base = previous !== null && previous.formKey === formKey ? previous : null;
      return {
        offer: next,
        formKey,
        includedTick: (base?.includedTick ?? 0) + 1,
        extrasTick: (base?.extrasTick ?? 0) + (next.values.allowExtras === null ? 0 : 1),
      };
    });
  }

  return (
    <>
      <FormAlerts state={state} fields={FIELDS} localError={sizeGuard.error} />
      <form
        action={formAction}
        onSubmit={(event) => {
          sizeGuard.onSubmit(event);
          connected.onSubmit(event);
        }}
        onChange={(event) => {
          const target = event.target;
          if (target instanceof HTMLSelectElement && target.name === F.clientUlid) {
            setClientUlid(target.value);
            // O combinado do contrato segue o cliente: pré-escolhido quando existe (G5-D4).
            const next = contractOffers?.[target.value] ?? null;
            if (next?.choice !== undefined) {
              setPackageChoice(next.choice);
              applyOffer(next);
            } else if (packageChoice.startsWith('contrato:')) {
              setPackageChoice(CUSTOM_PACKAGE_CHOICE);
            }
          }
        }}
        className="grid grid-cols-1 gap-4 sm:grid-cols-2"
        noValidate
        data-testid="gallery-form"
      >
        <Fragment key={formKey}>
          {initial.lockVersion !== undefined && (
            <input type="hidden" name={F.lockVersion} value={initial.lockVersion} />
          )}
          {clients !== undefined && (
            <div className="min-w-0 sm:col-span-2">
              <ClientField
                id="galeria-cliente"
                name={F.clientUlid}
                options={clients}
                defaultValue={text('clientUlid')}
                errors={errors('clientUlid')}
              />
            </div>
          )}
          <Field
            id="galeria-titulo"
            label="Título"
            errors={errors('title')}
            className="sm:col-span-2"
          >
            <Input
              {...fieldA11y('galeria-titulo', errors('title'))}
              name={F.title}
              maxLength={GALLERY_LIMITS.titleMax}
              aria-required="true"
              autoComplete="off"
              placeholder="Sessão consultório, dezembro"
              defaultValue={text('title')}
            />
          </Field>
          <Field
            id="galeria-sessao"
            label="Data da sessão (opcional)"
            errors={errors('sessionDate')}
          >
            <Input
              {...fieldA11y('galeria-sessao', errors('sessionDate'))}
              name={F.sessionDate}
              type="date"
              min="1900-01-01"
              max="9998-12-31"
              defaultValue={text('sessionDate')}
            />
          </Field>
          <fieldset className="min-w-0 sm:col-span-2" aria-describedby="galeria-modo-dica">
            <legend className="label">Modo</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {GalleryMode.values.map((value) => (
                <label
                  key={value}
                  className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm has-[:checked]:border-slate-950 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand-600 dark:border-slate-700 dark:has-[:checked]:border-slate-50"
                >
                  <input
                    type="radio"
                    name={F.mode}
                    value={value}
                    defaultChecked={text('mode') === value}
                    disabled={modeLocked && text('mode') !== value}
                    onChange={() => setMode(value)}
                    className="mt-0.5 size-4 accent-slate-950"
                  />
                  <span className="min-w-0">
                    <span className="block font-medium">{GalleryMode.label(value)}</span>
                    <span className="block text-xs text-slate-600 dark:text-slate-400">
                      {value === GalleryMode.Selection
                        ? 'O cliente escolhe as fotos; depois a agência entrega as editadas.'
                        : 'As fotos já vão liberadas para baixar, sem escolha.'}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <p id="galeria-modo-dica" className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              {modeLocked
                ? 'O modo só muda enquanto a galeria é rascunho.'
                : 'Depois de publicar, o modo não muda mais.'}
            </p>
            {(errors('mode')?.length ?? 0) > 0 && (
              <p className="mt-1.5 text-sm text-rose-700 dark:text-rose-400">
                {errors('mode')?.[0]}
              </p>
            )}
          </fieldset>

          <div className="contents">
            {packageLockedNote !== null && selection && (
              <p className="text-sm text-slate-600 sm:col-span-2 dark:text-slate-300">
                {packageLockedNote}
              </p>
            )}
            <div
              className={selection ? 'min-w-0 sm:col-span-2' : 'hidden'}
              data-testid="gallery-package"
            >
              {noPackages ? (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  {catalogHref === null ? (
                    GALLERY_MESSAGES.packageNoneInCatalog
                  ) : (
                    <>
                      Nenhum pacote cadastrado. Preencha os campos abaixo ou cadastre pacotes em{' '}
                      <a
                        href={catalogHref}
                        className="font-medium text-slate-900 underline underline-offset-2 dark:text-slate-50"
                      >
                        Comercial › Catálogo
                      </a>
                      .
                    </>
                  )}
                  <input type="hidden" name={F.package} value={CUSTOM_PACKAGE_CHOICE} />
                </p>
              ) : (
                <Field
                  id="galeria-pacote"
                  label="Pacote"
                  errors={errors('package')}
                  hint="Escolher preenche as fotos incluídas e a extra; você ainda pode mudar os campos. O valor do pacote não aparece para o cliente."
                >
                  <Select
                    {...fieldA11y('galeria-pacote', errors('package'))}
                    name={F.package}
                    value={selectedPackage}
                    onChange={(event) => {
                      const value = event.target.value;
                      setPackageChoice(value);
                      const chosen = offersByChoice.get(value);
                      if (chosen !== undefined) {
                        applyOffer(chosen);
                      }
                    }}
                    className="w-full"
                  >
                    {packageOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                    <option value={CUSTOM_PACKAGE_CHOICE}>Personalizado</option>
                  </Select>
                </Field>
              )}
              {!hydrated && creating && clientUlid !== '' && packageOptions.length > 0 && (
                <ul className="mt-2 space-y-1 text-sm" aria-label="Preencher com um pacote">
                  {packageOptions.map((option) => (
                    <li key={option.value}>
                      <a
                        href={`${GALLERY_ROUTES.create(clientUlid)}&${CONTRACT_PACKAGE_PARAM}=${encodeURIComponent(option.value)}`}
                        className="text-slate-900 underline underline-offset-2 dark:text-slate-50"
                      >
                        Preencher com {option.label}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              <p role="status" className="mt-1 text-sm text-slate-700 dark:text-slate-200">
                {current !== null ? 'Pacote aplicado. Confira os campos abaixo.' : ''}
              </p>
            </div>
            <Field
              id="galeria-incluidas"
              label="Fotos incluídas no pacote"
              errors={errors('includedCount')}
              hint="Vazio = sem limite."
              className={selection ? undefined : 'hidden'}
            >
              <Input
                key={`incluidas-${current?.includedTick ?? 0}`}
                {...fieldA11y('galeria-incluidas', errors('includedCount'))}
                name={F.includedCount}
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                defaultValue={includedDefault}
              />
            </Field>
            <div className={selection ? 'min-w-0 space-y-3' : 'hidden'}>
              <label
                htmlFor="galeria-extras"
                className="flex min-h-11 items-center gap-2 text-sm text-slate-700 dark:text-slate-200"
              >
                <input
                  key={`extras-${current?.extrasTick ?? 0}`}
                  id="galeria-extras"
                  type="checkbox"
                  name={F.allowExtras}
                  defaultChecked={allowExtrasDefault}
                  className="size-4 rounded border-slate-300 accent-slate-950"
                />
                Permitir fotos extras
              </label>
              <MoneyInput
                key={`preco-extra-${current?.extrasTick ?? 0}`}
                id="galeria-preco-extra"
                name={F.extraPrice}
                label="Preço da foto extra (R$)"
                defaultValue={extraPriceDefault}
                errors={errors('extraPrice')}
                hint="O cliente vê o preço antes de escolher."
              />
            </div>
            <Field
              id="galeria-prazo"
              label="Prazo para escolher"
              errors={errors('dueLocal')}
              hint={`No fuso do cliente (${timeZoneLabel}). Vazio = sem prazo. ${GALLERY_MESSAGES.deadlineFormHelp}`}
              className={selection ? undefined : 'hidden'}
            >
              <Input
                {...fieldA11y('galeria-prazo', errors('dueLocal'))}
                name={F.dueLocal}
                type="datetime-local"
                defaultValue={text('dueLocal')}
              />
            </Field>
          </div>

          <Field
            id="galeria-validade"
            label="Disponível até"
            errors={errors('expiresOn')}
            hint="Até o fim desse dia. Depois a galeria sai do ar sozinha."
          >
            <Input
              {...fieldA11y('galeria-validade', errors('expiresOn'))}
              name={F.expiresOn}
              type="date"
              min="1900-01-01"
              max="9998-12-31"
              defaultValue={text('expiresOn')}
            />
          </Field>

          <div className="min-w-0 sm:col-span-2">
            <label
              htmlFor="galeria-paciente"
              className="flex min-h-11 items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200"
            >
              <input
                id="galeria-paciente"
                type="checkbox"
                name={F.containsPatients}
                defaultChecked={flag('containsPatients')}
                aria-describedby="galeria-paciente-dica"
                aria-invalid={(errors('containsPatients')?.length ?? 0) > 0 || undefined}
                className="size-4 rounded border-slate-300 accent-slate-950"
              />
              Tem fotos de paciente
            </label>
            <p id="galeria-paciente-dica" className="text-xs text-slate-600 dark:text-slate-400">
              {GALLERY_MESSAGES.patientHelp}
            </p>
            {(errors('containsPatients')?.length ?? 0) > 0 && (
              <p className="mt-1.5 text-sm text-rose-700 dark:text-rose-400">
                {errors('containsPatients')?.[0]}
              </p>
            )}
          </div>

          <details className="group min-w-0 sm:col-span-2" open={advancedHasError || undefined}>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-slate-700 dark:text-slate-200">
              Mais opções
            </summary>
            <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field
                id="galeria-recado"
                label="Recado para o cliente (opcional)"
                errors={errors('message')}
                hint="Aparece no topo da galeria."
                className="sm:col-span-2"
              >
                <Textarea
                  {...fieldA11y('galeria-recado', errors('message'))}
                  name={F.message}
                  maxLength={GALLERY_LIMITS.messageMax}
                  defaultValue={text('message')}
                />
              </Field>
            </div>
          </details>
        </Fragment>
        {connected.lostAlert !== null && (
          <div className="min-w-0 sm:col-span-2">{connected.lostAlert}</div>
        )}
        <div className="flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
          {cancelHref !== undefined && (
            <LinkButton href={cancelHref} variant="secondary">
              Cancelar
            </LinkButton>
          )}
          <SubmitButton pendingLabel="Salvando…">{submitLabel}</SubmitButton>
        </div>
      </form>
    </>
  );
});
