'use client';

import { type FormEvent, useRef, useState, useTransition } from 'react';
import { atualizarFinanceiro, type FinanceFormState } from '@/app/_actions/finance';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { Checkbox, Field, fieldA11y, Input, Select } from '@/components/ui/form';
import { MoneyInput } from '@/components/ui/money-input';
import type { ActionResult } from '@/server/lib/action-result';
import { FinanceAccountKind } from '@/shared/enums/finance-account-kind';
import { FinanceAdjustmentIndex } from '@/shared/enums/finance-adjustment-index';
import { FinanceCategoryKind } from '@/shared/enums/finance-category-kind';
import { FinanceFileKind } from '@/shared/enums/finance-file-kind';
import { FinanceTaxRegime } from '@/shared/enums/finance-tax-regime';
import {
  invoiceSumText,
  FINANCE_SCREEN_TEXT as T,
  taxDueDayField,
  taxRateHint,
} from '@/shared/finance-screens';
import {
  adjustmentPreviewText,
  FINANCE_MESSAGES,
  FINANCE_ROUTES,
  type FinanceAttachmentTarget,
  pixReceiverPreview,
  recurrencePreviewText,
} from '@/shared/finance-view';
import {
  adjustedAmount,
  competenceFromMonthInput,
  FINANCE_REMINDER_OFFSET_LABELS,
  FINANCE_REMINDER_OFFSETS,
  recurrenceCompetencesDue,
  recurrenceDueDate,
} from '@/shared/rules/finance';
import { formatBrl } from '@/shared/rules/money';
import { normalizePixText, PIX_DEFAULTS, PIX_LIMITS } from '@/shared/rules/pix-brcode';
import { DialogDateField, FinanceForm, ReasonDialog, TextInput } from './finance-form';

/**
 * Formulários do Financeiro que não são do título (ESPEC-FASES-2-4, H.2 e H.7): envio de arquivo
 * pela rota de anexos (A.12), **Registrar nota emitida**, contas, categorias, Pix (com senha),
 * imposto, lembretes, contato de cobrança, **Novo fee mensal** com a prévia (a mesma função da
 * rotina, `recurrenceCompetencesDue`), **Aplicar reajuste**, **Encerrar fee** e **Definir
 * vencimento** da parcela "na entrega".
 */

type Action = (state: FinanceFormState, formData: FormData) => Promise<FinanceFormState>;

// ---------------------------------------------------------------------------
// Envio de arquivo

export function FileUploadForm({
  target,
  ownerUlid,
  kinds,
  testId = 'finance-upload',
}: {
  target: FinanceAttachmentTarget;
  ownerUlid: string;
  kinds: readonly FinanceFileKind[];
  testId?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const show = usePageFeedback();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    const file = formData.get('file');
    const kind = String(formData.get('kind') ?? kinds[0] ?? 'other') as FinanceFileKind;
    if (!(file instanceof File) || file.size === 0) {
      setError(T.uploadPick);
      return;
    }
    startTransition(async () => {
      setError(null);
      try {
        const response = await fetch(FINANCE_ROUTES.upload(target, ownerUlid, kind), {
          method: 'POST',
          body: file,
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-Filename': encodeURIComponent(file.name),
          },
        });
        const body = (await response.json()) as ActionResult<unknown>;
        if (!body.ok) {
          setError(body.message);
          return;
        }
        formRef.current?.reset();
        await callActionSafely(() => atualizarFinanceiro());
        show({ ok: true, message: body.message ?? 'Arquivo enviado.' });
      } catch {
        setError(T.uploadFailed);
      }
    });
  }

  const id = `${testId}-${ownerUlid}`;
  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="space-y-3" data-testid={testId}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {kinds.length > 1 ? (
          <Field id={`${id}-kind`} label={T.uploadKindField}>
            <Select id={`${id}-kind`} name="kind" className="w-full">
              {kinds.map((kind) => (
                <option key={kind} value={kind}>
                  {FinanceFileKind.label(kind)}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <input type="hidden" name="kind" value={kinds[0] ?? 'other'} />
        )}
        <Field
          id={`${id}-file`}
          label={T.uploadField}
          errors={error === null ? undefined : [error]}
        >
          <Input
            {...fieldA11y(`${id}-file`, error === null ? undefined : [error])}
            name="file"
            type="file"
            accept={
              kinds.includes('invoice_xml')
                ? 'application/xml,text/xml,.xml'
                : 'application/pdf,image/jpeg,image/png,image/webp'
            }
            className="w-full"
          />
        </Field>
      </div>
      <Button
        type="submit"
        variant="secondary"
        className="min-h-11 text-sm"
        pending={pending}
        pendingLabel={T.uploading}
      >
        {T.upload}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Nota fiscal

export interface InvoiceEntryOption {
  ulid: string;
  code: string | null;
  description: string;
  competenceLabel: string;
  amountCents: number;
}

const INVOICE_FIELDS = [
  'clientUlid',
  'number',
  'issuedOn',
  'amount',
  'accessKey',
  'verificationUrl',
  'taxesNote',
  'entryUlids',
  'visibleToClient',
] as const;

export function InvoiceForm({
  action,
  clientUlid,
  today,
  entries,
}: {
  action: Action;
  clientUlid: string;
  today: string;
  entries: readonly InvoiceEntryOption[];
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(entries.map((entry) => entry.ulid)),
  );
  const selectedCents = entries
    .filter((entry) => selected.has(entry.ulid))
    .reduce((sum, entry) => sum + entry.amountCents, 0);
  return (
    <FinanceForm
      action={action}
      fields={INVOICE_FIELDS}
      submitLabel={T.invoiceSave}
      testId="invoice-form"
      resetOnSuccess
      successOnPage
    >
      {(form) => (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <input type="hidden" name="clientUlid" value={clientUlid} />
          <TextInput
            id="nf-number"
            name="number"
            label={T.invoiceNumberField}
            form={form}
            maxLength={40}
          />
          <TextInput
            id="nf-issued"
            name="issuedOn"
            type="date"
            label={T.invoiceIssuedOnField}
            form={form}
            defaultValue={today}
          />
          <MoneyInput
            id="nf-amount"
            name="amount"
            label={T.invoiceAmountField}
            defaultValue={form.value(
              'amount',
              selectedCents > 0
                ? formatBrl(selectedCents)
                    .replace(/^R\$\s?/u, '')
                    .trim()
                : '',
            )}
            errors={form.errors('amount')}
          />
          <TextInput
            id="nf-key"
            name="accessKey"
            label={T.invoiceAccessKeyField}
            form={form}
            maxLength={60}
          />
          <TextInput
            id="nf-url"
            name="verificationUrl"
            type="url"
            label={T.invoiceUrlField}
            form={form}
            maxLength={2000}
            className="sm:col-span-2"
          />
          <fieldset className="min-w-0 sm:col-span-2">
            <legend className="label">{T.invoiceEntriesField}</legend>
            <ul className="mt-1 space-y-1">
              {entries.map((entry) => (
                <li key={entry.ulid}>
                  <Checkbox
                    id={`nf-entry-${entry.ulid}`}
                    name="entryUlids"
                    value={entry.ulid}
                    checked={selected.has(entry.ulid)}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.currentTarget.checked) next.add(entry.ulid);
                      else next.delete(entry.ulid);
                      setSelected(next);
                    }}
                    label={
                      <span className="[overflow-wrap:anywhere]">
                        {entry.code !== null ? `${entry.code} · ` : ''}
                        {entry.description} · {entry.competenceLabel} ·{' '}
                        <span className="tabular-nums">{formatBrl(entry.amountCents)}</span>
                      </span>
                    }
                    className="min-h-11"
                  />
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300" aria-live="polite">
              {invoiceSumText(selectedCents)}
            </p>
            {form.errors('entryUlids') !== undefined && (
              <p className="mt-1 text-sm text-rose-700 dark:text-rose-300">
                {form.errors('entryUlids')?.[0]}
              </p>
            )}
          </fieldset>
          <TextInput
            id="nf-taxes"
            name="taxesNote"
            type="textarea"
            label={T.invoiceTaxesField}
            form={form}
            maxLength={500}
            className="sm:col-span-2"
          />
          <Checkbox
            id="nf-visible"
            name="visibleToClient"
            defaultChecked
            label={T.invoiceVisibleField}
            className="min-h-11 sm:col-span-2"
          />
          <p className="text-xs text-slate-600 sm:col-span-2 dark:text-slate-300">
            {T.invoiceFilesHint}
          </p>
        </div>
      )}
    </FinanceForm>
  );
}

// ---------------------------------------------------------------------------
// Contas e categorias

const ACCOUNT_FIELDS = [
  'name',
  'kind',
  'isBusiness',
  'bankName',
  'openingBalance',
  'openingBalanceOn',
  'cardClosingDay',
  'cardDueDay',
] as const;

export interface AccountInitial {
  lockVersion: number;
  name: string;
  kind: FinanceAccountKind;
  isBusiness: boolean;
  bankName: string;
  openingBalance: string;
  openingBalanceOn: string;
  cardClosingDay: string;
  cardDueDay: string;
}

/**
 * Conta (cadastrar ou editar). `suggested` preenche o **Cadastrar conta** da primeira conta da base
 * (ESPEC-FASE-5, D-D10: "Sicoob PJ", "Conta bancária", banco "Sicoob"), tudo editável; agência e
 * número nunca vêm preenchidos (o sistema não inventa dado bancário).
 */
export function AccountForm({
  action,
  initial,
  today,
  suggested = null,
  testId = 'account-form',
}: {
  action: Action;
  initial: AccountInitial | null;
  today: string;
  suggested?: { name: string; kind: FinanceAccountKind; bankName: string } | null;
  testId?: string;
}) {
  const [kind, setKind] = useState<FinanceAccountKind>(initial?.kind ?? suggested?.kind ?? 'bank');
  const prefix = `${testId}-`;
  return (
    <FinanceForm
      action={action}
      fields={ACCOUNT_FIELDS}
      submitLabel={T.saveAccount}
      testId={testId}
      resetOnSuccess={initial === null}
    >
      {(form) => (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {initial !== null && (
            <input type="hidden" name="lockVersion" value={initial.lockVersion} />
          )}
          <TextInput
            id={`${prefix}name`}
            name="name"
            label={T.accountNameField}
            form={form}
            defaultValue={initial?.name ?? suggested?.name ?? ''}
            maxLength={80}
            placeholder="Sicoob PJ"
          />
          <Field id={`${prefix}kind`} label={T.accountKindField} errors={form.errors('kind')}>
            <Select
              {...fieldA11y(`${prefix}kind`, form.errors('kind'))}
              name="kind"
              value={kind}
              onChange={(event) => setKind(event.currentTarget.value as FinanceAccountKind)}
              className="w-full"
            >
              {FinanceAccountKind.values.map((value) => (
                <option key={value} value={value}>
                  {FinanceAccountKind.label(value)}
                </option>
              ))}
            </Select>
          </Field>
          <Checkbox
            id={`${prefix}business`}
            name="isBusiness"
            defaultChecked={initial?.isBusiness ?? true}
            label={T.accountBusinessField}
            className="min-h-11 sm:col-span-2"
          />
          <TextInput
            id={`${prefix}bank`}
            name="bankName"
            label={T.accountBankField}
            form={form}
            defaultValue={initial?.bankName ?? suggested?.bankName ?? ''}
            maxLength={80}
          />
          {kind === 'card' ? (
            <>
              <TextInput
                id={`${prefix}closing`}
                name="cardClosingDay"
                type="number"
                inputMode="numeric"
                label={T.accountClosingField}
                form={form}
                defaultValue={initial?.cardClosingDay ?? ''}
              />
              <TextInput
                id={`${prefix}due`}
                name="cardDueDay"
                type="number"
                inputMode="numeric"
                label={T.accountDueField}
                form={form}
                defaultValue={initial?.cardDueDay ?? ''}
              />
            </>
          ) : (
            <>
              <MoneyInput
                id={`${prefix}balance`}
                name="openingBalance"
                label={T.accountBalanceField}
                defaultValue={form.value('openingBalance', initial?.openingBalance ?? '')}
                errors={form.errors('openingBalance')}
                hint="Pode ficar negativo, como -350,00."
              />
              <TextInput
                id={`${prefix}balance-on`}
                name="openingBalanceOn"
                type="date"
                label={T.accountBalanceOnField}
                form={form}
                defaultValue={initial?.openingBalanceOn ?? today}
              />
            </>
          )}
        </div>
      )}
    </FinanceForm>
  );
}

export function CategoryForm({ action }: { action: Action }) {
  return (
    <FinanceForm
      action={action}
      fields={['name', 'kind']}
      submitLabel={T.saveCategory}
      testId="category-form"
      resetOnSuccess
    >
      {(form) => (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextInput
            id="category-name"
            name="name"
            label={T.categoryNameField}
            form={form}
            maxLength={80}
          />
          <Field id="category-kind" label={T.categoryKindField} errors={form.errors('kind')}>
            <Select
              {...fieldA11y('category-kind', form.errors('kind'))}
              name="kind"
              defaultValue={form.value('kind', 'expense')}
              className="w-full"
            >
              {FinanceCategoryKind.values.map((value) => (
                <option key={value} value={value}>
                  {FinanceCategoryKind.label(value)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
    </FinanceForm>
  );
}

/** "Renomear" categoria (num diálogo). */
export function RenameCategoryDialog({
  action,
  name,
}: {
  action: (formData: FormData) => Promise<ActionResult<unknown>>;
  name: string;
}) {
  return (
    <ReasonDialog
      action={action}
      trigger={T.renameCategory}
      title={`${T.renameCategory}: ${name}`}
      submitLabel={T.saveCategory}
      submitVariant="primary"
      variant="ghost"
      testId="category-rename"
      extra={(errors) => (
        <Field id="category-rename-name" label={T.categoryNameField} errors={errors('name')}>
          <Input
            {...fieldA11y('category-rename-name', errors('name'))}
            name="name"
            defaultValue={name}
            maxLength={80}
            className="w-full"
          />
        </Field>
      )}
    />
  );
}

// ---------------------------------------------------------------------------
// Pix, imposto e lembretes (só o owner)

export function PixForm({
  action,
  current,
}: {
  action: Action;
  current: { merchantName: string; merchantCity: string } | null;
}) {
  const [name, setName] = useState(current?.merchantName ?? PIX_DEFAULTS.merchantName);
  const [city, setCity] = useState(current?.merchantCity ?? PIX_DEFAULTS.merchantCity);
  const shownName = normalizePixText(name, PIX_LIMITS.merchantNameMax) || PIX_DEFAULTS.merchantName;
  const shownCity = normalizePixText(city, PIX_LIMITS.merchantCityMax) || PIX_DEFAULTS.merchantCity;
  return (
    <FinanceForm
      action={action}
      fields={['pixKey', 'merchantName', 'merchantCity', 'password']}
      submitLabel={T.savePix}
      testId="pix-form"
    >
      {(form) => (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextInput
            id="pix-key"
            name="pixKey"
            label={T.pixKeyField}
            form={form}
            maxLength={120}
            className="sm:col-span-2"
          />
          <Field
            id="pix-name"
            label={T.pixNameField}
            errors={form.errors('merchantName')}
            hint="Até 25 letras."
          >
            <Input
              {...fieldA11y('pix-name', form.errors('merchantName'))}
              name="merchantName"
              defaultValue={form.value('merchantName', name)}
              onInput={(event) => setName(event.currentTarget.value)}
              maxLength={60}
              className="w-full"
            />
          </Field>
          <Field id="pix-city" label={T.pixCityField} errors={form.errors('merchantCity')}>
            <Input
              {...fieldA11y('pix-city', form.errors('merchantCity'))}
              name="merchantCity"
              defaultValue={form.value('merchantCity', city)}
              onInput={(event) => setCity(event.currentTarget.value)}
              maxLength={40}
              className="w-full"
            />
          </Field>
          <p
            className="text-sm text-slate-700 sm:col-span-2 dark:text-slate-200"
            aria-live="polite"
          >
            {pixReceiverPreview(shownName, shownCity)}
          </p>
          <TextInput
            id="pix-password"
            name="password"
            type="password"
            autoComplete="current-password"
            label={T.pixPasswordField}
            form={form}
            className="sm:col-span-2"
          />
        </div>
      )}
    </FinanceForm>
  );
}

/**
 * **Salvar imposto** (só o owner; ESPEC-FASE-5, D-D6 a D-D8): regime ("Simples Nacional" vem como
 * padrão), alíquota efetiva **opcional** (em branco = "não informada"; a provisão fica
 * "indisponível") e o dia do vencimento. Trocar o regime troca na hora o rótulo do dia ("O DAS vence
 * no dia" / "O imposto vence no dia") e a dica da alíquota.
 */
export function TaxForm({
  action,
  regime: initialRegime,
  rate,
  dasDay,
}: {
  action: Action;
  regime: FinanceTaxRegime;
  rate: string;
  dasDay: string;
}) {
  const [regime, setRegime] = useState<FinanceTaxRegime>(initialRegime);
  return (
    <FinanceForm
      action={action}
      fields={['regime', 'effectiveRate', 'dasDueDay']}
      submitLabel={T.saveTax}
      testId="tax-form"
    >
      {(form) => (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            id="tax-regime"
            label={T.taxRegimeField}
            errors={form.errors('regime')}
            className="sm:col-span-2"
          >
            <Select
              {...fieldA11y('tax-regime', form.errors('regime'))}
              name="regime"
              value={regime}
              onChange={(event) => setRegime(event.currentTarget.value as FinanceTaxRegime)}
              className="w-full sm:w-auto"
            >
              {FinanceTaxRegime.values.map((value) => (
                <option key={value} value={value}>
                  {FinanceTaxRegime.label(value)}
                </option>
              ))}
            </Select>
          </Field>
          <TextInput
            id="tax-rate"
            name="effectiveRate"
            label={T.taxRateField}
            form={form}
            defaultValue={rate}
            inputMode="decimal"
            hint={<span className="[overflow-wrap:anywhere]">{taxRateHint(regime)}</span>}
          />
          <TextInput
            id="tax-das"
            name="dasDueDay"
            type="number"
            inputMode="numeric"
            label={taxDueDayField(regime)}
            form={form}
            defaultValue={dasDay}
          />
        </div>
      )}
    </FinanceForm>
  );
}

export function RemindersForm({
  action,
  enabled,
  offsets,
}: {
  action: Action;
  enabled: boolean;
  offsets: readonly number[];
}) {
  return (
    <FinanceForm
      action={action}
      fields={['remindersEnabled', 'reminderOffsets']}
      submitLabel={T.saveReminders}
      testId="reminders-form"
    >
      {(form) => (
        <div className="space-y-3">
          <Checkbox
            id="reminders-enabled"
            name="remindersEnabled"
            defaultChecked={enabled}
            label={T.remindersEnabledField}
            className="min-h-11"
          />
          <fieldset className="min-w-0">
            <legend className="label">{T.remindersDaysField}</legend>
            <div className="mt-1 flex flex-col gap-1">
              {FINANCE_REMINDER_OFFSETS.map((offset) => (
                <Checkbox
                  key={offset}
                  id={`reminder-${offset}`}
                  name="reminderOffsets"
                  value={String(offset)}
                  defaultChecked={offsets.includes(offset)}
                  label={FINANCE_REMINDER_OFFSET_LABELS[offset]}
                  className="min-h-11"
                />
              ))}
            </div>
            {form.errors('reminderOffsets') !== undefined && (
              <p className="mt-1 text-sm text-rose-700 dark:text-rose-300">
                {form.errors('reminderOffsets')?.[0]}
              </p>
            )}
          </fieldset>
        </div>
      )}
    </FinanceForm>
  );
}

// ---------------------------------------------------------------------------
// Contato de cobrança

export function ChargeProfileForm({
  action,
  initial,
}: {
  action: Action;
  initial: {
    name: string;
    email: string;
    phone: string;
    remindersEnabled: boolean;
    receiptEmailEnabled: boolean;
  };
}) {
  return (
    <FinanceForm
      action={action}
      fields={[
        'contactName',
        'contactEmail',
        'contactPhone',
        'remindersEnabled',
        'receiptEmailEnabled',
      ]}
      submitLabel={T.saveContact}
      testId="charge-profile-form"
    >
      {(form) => (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextInput
            id="profile-name"
            name="contactName"
            label={T.contactNameField}
            form={form}
            defaultValue={initial.name}
            maxLength={120}
          />
          <TextInput
            id="profile-email"
            name="contactEmail"
            type="email"
            label={T.contactEmailField}
            form={form}
            defaultValue={initial.email}
            maxLength={160}
            autoComplete="email"
          />
          <TextInput
            id="profile-phone"
            name="contactPhone"
            type="tel"
            label={T.contactPhoneField}
            form={form}
            defaultValue={initial.phone}
            maxLength={40}
            placeholder="(81) 99999-0000"
          />
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Checkbox
              id="profile-reminders"
              name="remindersEnabled"
              defaultChecked={initial.remindersEnabled}
              label={T.contactRemindersField}
              className="min-h-11"
            />
            <Checkbox
              id="profile-receipt"
              name="receiptEmailEnabled"
              defaultChecked={initial.receiptEmailEnabled}
              label={T.contactReceiptField}
              className="min-h-11"
            />
          </div>
        </div>
      )}
    </FinanceForm>
  );
}

// ---------------------------------------------------------------------------
// Fee mensal

export interface FeeOption {
  ulid: string;
  name: string;
}

const FEE_FIELDS = [
  'clientUlid',
  'description',
  'amount',
  'categoryUlid',
  'accountUlid',
  'dueDay',
  'dueMonthOffset',
  'startsOn',
  'endsOn',
  'adjustmentMonth',
  'adjustmentIndex',
  'paymentMethod',
  'monthsAhead',
] as const;

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

/** A prévia do fee (H.2.2-B), com a mesma função da rotina diária. */
function feePreview(
  live: {
    startsOn: string;
    endsOn: string;
    dueDay: string;
    dueMonthOffset: string;
    monthsAhead: string;
  },
  today: string,
): string | null {
  const start = competenceFromMonthInput(live.startsOn);
  const end = live.endsOn.trim() === '' ? null : competenceFromMonthInput(live.endsOn);
  const day = Number(live.dueDay);
  const ahead = Number(live.monthsAhead);
  const offset = Number(live.dueMonthOffset);
  if (
    start === null ||
    (live.endsOn.trim() !== '' && end === null) ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > 31 ||
    !Number.isInteger(ahead) ||
    ahead < 0 ||
    ahead > 6 ||
    (offset !== 0 && offset !== 1)
  ) {
    return null;
  }
  const competences = recurrenceCompetencesDue({
    status: 'active',
    nextCompetence: start,
    endsOn: end,
    monthsAhead: ahead,
    today,
  });
  return recurrencePreviewText(
    competences.map((competence) => ({
      competence,
      dueOn: recurrenceDueDate(competence, day, offset),
    })),
    ahead,
  );
}

export function NewFeeForm({
  action,
  today,
  clients,
  clientUlid,
  categories,
  accounts,
  defaultCategoryUlid,
}: {
  action: Action;
  today: string;
  clients: readonly FeeOption[];
  clientUlid: string | null;
  categories: readonly FeeOption[];
  accounts: readonly FeeOption[];
  defaultCategoryUlid: string | null;
}) {
  const [live, setLive] = useState({
    startsOn: today.slice(0, 7),
    endsOn: '',
    dueDay: '10',
    dueMonthOffset: '0',
    monthsAhead: '2',
  });
  const [index, setIndex] = useState<string>('none');
  const preview = feePreview(live, today);

  function onInput(event: FormEvent<HTMLDivElement>) {
    const target = event.target as HTMLInputElement;
    if (target.name in live) setLive((current) => ({ ...current, [target.name]: target.value }));
    if (target.name === 'adjustmentIndex') setIndex(target.value);
  }

  return (
    <FinanceForm
      action={action}
      fields={FEE_FIELDS}
      submitLabel={T.feeCreate}
      pendingLabel="Criando…"
      testId="fee-form"
    >
      {(form) => (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" onInput={onInput} onChange={onInput}>
          <Field
            id="fee-client"
            label={T.feeClientField}
            errors={form.errors('clientUlid')}
            className="sm:col-span-2"
          >
            <Select
              {...fieldA11y('fee-client', form.errors('clientUlid'))}
              name="clientUlid"
              defaultValue={form.value('clientUlid', clientUlid ?? '')}
              className="w-full"
            >
              <option value="">{T.clientPick}</option>
              {clients.map((client) => (
                <option key={client.ulid} value={client.ulid}>
                  {client.name}
                </option>
              ))}
            </Select>
          </Field>
          <TextInput
            id="fee-description"
            name="description"
            label={T.feeDescriptionField}
            form={form}
            maxLength={200}
            placeholder="Gestão de redes"
          />
          <MoneyInput
            id="fee-amount"
            name="amount"
            label={T.feeAmountField}
            defaultValue={form.value('amount')}
            errors={form.errors('amount')}
          />
          <Field id="fee-category" label={T.feeCategoryField} errors={form.errors('categoryUlid')}>
            <Select
              {...fieldA11y('fee-category', form.errors('categoryUlid'))}
              name="categoryUlid"
              defaultValue={form.value('categoryUlid', defaultCategoryUlid ?? '')}
              className="w-full"
            >
              <option value="">{T.categoryPick}</option>
              {categories.map((category) => (
                <option key={category.ulid} value={category.ulid}>
                  {category.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="fee-account" label={T.accountField} errors={form.errors('accountUlid')}>
            <Select
              {...fieldA11y('fee-account', form.errors('accountUlid'))}
              name="accountUlid"
              defaultValue={form.value('accountUlid', '')}
              className="w-full"
            >
              <option value="">{T.accountNone}</option>
              {accounts.map((account) => (
                <option key={account.ulid} value={account.ulid}>
                  {account.name}
                </option>
              ))}
            </Select>
          </Field>
          <TextInput
            id="fee-due-day"
            name="dueDay"
            type="number"
            inputMode="numeric"
            label={T.feeDueDayField}
            form={form}
            defaultValue="10"
            hint={Number(live.dueDay) >= 29 ? FINANCE_MESSAGES.recurrenceShortMonths : undefined}
          />
          <Field
            id="fee-due-month"
            label={T.feeDueMonthField}
            errors={form.errors('dueMonthOffset')}
          >
            <Select
              {...fieldA11y('fee-due-month', form.errors('dueMonthOffset'))}
              name="dueMonthOffset"
              defaultValue={form.value('dueMonthOffset', '0')}
              className="w-full"
            >
              <option value="0">{T.feeDueSameMonth}</option>
              <option value="1">{T.feeDueNextMonth}</option>
            </Select>
          </Field>
          <TextInput
            id="fee-starts"
            name="startsOn"
            type="month"
            label={T.feeStartsField}
            form={form}
            defaultValue={today.slice(0, 7)}
          />
          <TextInput id="fee-ends" name="endsOn" type="month" label={T.feeEndsField} form={form} />
          <Field
            id="fee-index"
            label={T.feeAdjustmentIndexField}
            errors={form.errors('adjustmentIndex')}
          >
            <Select
              {...fieldA11y('fee-index', form.errors('adjustmentIndex'))}
              name="adjustmentIndex"
              defaultValue={form.value('adjustmentIndex', 'none')}
              className="w-full"
            >
              {FinanceAdjustmentIndex.values.map((value) => (
                <option key={value} value={value}>
                  {FinanceAdjustmentIndex.label(value)}
                </option>
              ))}
            </Select>
          </Field>
          {index !== 'none' && (
            <Field
              id="fee-adj-month"
              label={T.feeAdjustmentMonthField}
              errors={form.errors('adjustmentMonth')}
            >
              <Select
                {...fieldA11y('fee-adj-month', form.errors('adjustmentMonth'))}
                name="adjustmentMonth"
                defaultValue={form.value('adjustmentMonth', '')}
                className="w-full"
              >
                <option value="">Escolha o mês</option>
                {MONTHS.map((month, i) => (
                  <option key={month} value={String(i + 1)}>
                    {month}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <TextInput
            id="fee-ahead"
            name="monthsAhead"
            type="number"
            inputMode="numeric"
            label={T.feeMonthsAheadField}
            form={form}
            defaultValue="2"
          />
          <p
            className="text-sm text-slate-800 sm:col-span-2 dark:text-slate-100"
            aria-live="polite"
            data-testid="fee-preview"
          >
            {preview}
          </p>
          <p className="text-xs text-slate-600 sm:col-span-2 dark:text-slate-300">
            {T.pixAutomaticNote}
          </p>
        </div>
      )}
    </FinanceForm>
  );
}

/** **Aplicar reajuste** (percentual com a prévia "R$ 3.000,00 → R$ 3.138,60", ou valor novo). */
export function AdjustFeeDialog({
  action,
  lockVersion,
  currentCents,
  defaultFrom,
}: {
  action: (formData: FormData) => Promise<ActionResult<unknown>>;
  lockVersion: number;
  currentCents: number | null;
  defaultFrom: string;
}) {
  const [mode, setMode] = useState<'percent' | 'amount'>('percent');
  const [percent, setPercent] = useState('');
  const match = /^(\d{1,3})(?:,(\d{1,2}))?$/.exec(percent.trim().replace(/\s*%$/, ''));
  const bps = match === null ? null : Number(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`);
  const preview =
    currentCents !== null && bps !== null && bps > 0
      ? adjustmentPreviewText(currentCents, adjustedAmount(currentCents, bps))
      : null;
  return (
    <ReasonDialog
      action={action}
      trigger={T.adjust}
      title={T.adjust}
      submitLabel={T.adjust}
      submitVariant="primary"
      testId="fee-adjust"
      extra={(errors) => (
        <>
          <input type="hidden" name="lockVersion" value={lockVersion} />
          <Field id="adj-mode" label="Como reajustar">
            <Select
              id="adj-mode"
              name="adjustmentMode"
              value={mode}
              onChange={(event) => setMode(event.currentTarget.value as 'percent' | 'amount')}
              className="w-full"
            >
              <option value="percent">{T.adjustModePercent}</option>
              <option value="amount">{T.adjustModeAmount}</option>
            </Select>
          </Field>
          {mode === 'percent' ? (
            <Field id="adj-percent" label={T.adjustModePercent} errors={errors('percent')}>
              <Input
                {...fieldA11y('adj-percent', errors('percent'))}
                name="percent"
                inputMode="decimal"
                value={percent}
                onChange={(event) => setPercent(event.currentTarget.value)}
                className="w-full"
                placeholder="4,62"
              />
            </Field>
          ) : (
            <MoneyInput
              id="adj-amount"
              name="newAmount"
              label={T.adjustModeAmount}
              errors={errors('newAmount')}
            />
          )}
          <p aria-live="polite" className="text-sm">
            {mode === 'percent' ? preview : null}
          </p>
          <DialogDateField
            id="adj-from"
            name="validFrom"
            type="month"
            label={T.adjustFrom}
            errors={errors('validFrom')}
            defaultValue={defaultFrom}
          />
        </>
      )}
    />
  );
}

/** **Encerrar fee**: último mês e se cancela as parcelas em aberto depois dele. */
export function EndFeeDialog({
  action,
  lockVersion,
  defaultMonth,
  defaultMonthLabel,
}: {
  action: (formData: FormData) => Promise<ActionResult<unknown>>;
  lockVersion: number;
  defaultMonth: string;
  defaultMonthLabel: string;
}) {
  return (
    <ReasonDialog
      action={action}
      trigger={T.end}
      title={T.end}
      submitLabel={T.end}
      testId="fee-end"
      extra={(errors) => (
        <>
          <input type="hidden" name="lockVersion" value={lockVersion} />
          <DialogDateField
            id="end-month"
            name="lastCompetence"
            type="month"
            label={T.endLastMonth}
            errors={errors('lastCompetence')}
            defaultValue={defaultMonth}
          />
          <Checkbox
            id="end-cancel"
            name="cancelOpenAfter"
            label={T.endCancelOpen(defaultMonthLabel)}
            className="min-h-11"
          />
        </>
      )}
    />
  );
}

/** **Definir vencimento** da parcela "na entrega" (vira título em A receber). */
export function SetDueDateDialog({
  action,
  label,
  today,
}: {
  action: (formData: FormData) => Promise<ActionResult<unknown>>;
  label: string;
  today: string;
}) {
  return (
    <ReasonDialog
      action={action}
      trigger={T.setDueDate}
      title={`${T.setDueDate}: ${label}`}
      submitLabel={T.setDueDate}
      submitVariant="primary"
      testId="set-due-date"
      extra={(errors) => (
        <DialogDateField
          id="due-date"
          name="dueOn"
          label={T.dueDateLabel}
          errors={errors('dueOn')}
          defaultValue={today}
        />
      )}
    />
  );
}
