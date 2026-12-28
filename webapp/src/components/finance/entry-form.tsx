'use client';

import { type FormEvent, useState } from 'react';
import type { FinanceFormState } from '@/app/_actions/finance';
import { Checkbox, Field, fieldA11y, Select } from '@/components/ui/form';
import { MoneyInput } from '@/components/ui/money-input';
import { FinanceCategoryKind } from '@/shared/enums/finance-category-kind';
import type { FinanceDirection } from '@/shared/enums/finance-direction';
import { FinancePaymentMethod } from '@/shared/enums/finance-payment-method';
import { createEntryLabel, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import {
  cardDueText,
  FINANCE_MESSAGES,
  formatCalendarDate,
  installmentLabel,
} from '@/shared/finance-view';
import {
  cardDueDate,
  categoryKindsFor,
  FINANCE_INSTALLMENT_INTERVAL_LABELS,
  FINANCE_INSTALLMENT_INTERVALS,
  type FinanceInstallmentInterval,
  installmentPlan,
  installmentPlanProblem,
  isCalendarDate,
} from '@/shared/rules/finance';
import { formatBrl, parseBrlToCents } from '@/shared/rules/money';
import { FinanceForm, type FinanceFormFields, TextInput } from './finance-form';

/**
 * Formulários do título (ESPEC-FASES-2-4, H.2.2-C): **Novo a receber** / **Novo a pagar** com o
 * parcelamento (1 a 36, sinal em %, intervalo) e a prévia viva das parcelas (a mesma conta do caso
 * de uso: `installmentPlan`, "A diferença de centavos fica nas primeiras parcelas."); no cartão, o
 * vencimento da fatura. E o **Editar título**. Só as categorias da direção aparecem.
 */

export interface EntryFormOption {
  ulid: string;
  name: string;
}

export interface EntryCategoryOption extends EntryFormOption {
  kind: FinanceCategoryKind;
}

export interface EntryAccountOption extends EntryFormOption {
  kind: 'bank' | 'cash' | 'card';
  kindLabel: string;
  cardClosingDay: number | null;
  cardDueDay: number | null;
}

const NEW_FIELDS = [
  'direction',
  'clientUlid',
  'counterpartyName',
  'categoryUlid',
  'accountUlid',
  'description',
  'notes',
  'jobLabel',
  'amount',
  'competence',
  'firstDueOn',
  'spentOn',
  'installments',
  'downPaymentPercent',
  'interval',
  'clientVisible',
  'boletoUrl',
  'boletoLine',
  'paymentMethod',
] as const;

function CategorySelect({
  id,
  form,
  direction,
  categories,
  initial,
}: {
  id: string;
  form: FinanceFormFields;
  direction: FinanceDirection;
  categories: readonly EntryCategoryOption[];
  initial: string;
}) {
  const kinds = categoryKindsFor(direction);
  const groups = kinds
    .map((kind) => ({ kind, items: categories.filter((category) => category.kind === kind) }))
    .filter((group) => group.items.length > 0);
  const errors = form.errors('categoryUlid');
  return (
    <Field
      id={id}
      label={T.categoryField}
      errors={errors}
      hint={groups.length === 0 ? T.noCategoriesYet : undefined}
    >
      <Select
        {...fieldA11y(id, errors)}
        name="categoryUlid"
        defaultValue={form.value('categoryUlid', initial)}
        className="w-full"
      >
        <option value="">{T.categoryPick}</option>
        {groups.map((group) => (
          <optgroup key={group.kind} label={FinanceCategoryKind.label(group.kind)}>
            {group.items.map((category) => (
              <option key={category.ulid} value={category.ulid}>
                {category.name}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>
    </Field>
  );
}

function AccountSelect({
  id,
  form,
  accounts,
  initial,
  onChange,
}: {
  id: string;
  form: FinanceFormFields;
  accounts: readonly EntryAccountOption[];
  initial: string;
  onChange?: (ulid: string) => void;
}) {
  const errors = form.errors('accountUlid');
  return (
    <Field id={id} label={T.accountField} errors={errors}>
      <Select
        {...fieldA11y(id, errors)}
        name="accountUlid"
        defaultValue={form.value('accountUlid', initial)}
        onChange={(event) => onChange?.(event.currentTarget.value)}
        className="w-full"
      >
        <option value="">{T.accountNone}</option>
        {accounts.map((account) => (
          <option key={account.ulid} value={account.ulid}>
            {account.name} ({account.kindLabel})
          </option>
        ))}
      </Select>
    </Field>
  );
}

function MethodSelect({
  id,
  form,
  initial,
}: {
  id: string;
  form: FinanceFormFields;
  initial: string;
}) {
  const errors = form.errors('paymentMethod');
  return (
    <Field id={id} label={T.methodField} errors={errors}>
      <Select
        {...fieldA11y(id, errors)}
        name="paymentMethod"
        defaultValue={form.value('paymentMethod', initial)}
        className="w-full"
      >
        <option value="">{T.methodNone}</option>
        {FinancePaymentMethod.values.map((method) => (
          <option key={method} value={method}>
            {FinancePaymentMethod.label(method)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

interface Live {
  amount: string;
  installments: string;
  downPaymentPercent: string;
  firstDueOn: string;
  interval: string;
  spentOn: string;
  accountUlid: string;
}

function percentBps(text: string): number | null {
  const clean = text.trim().replace(/\s*%$/, '');
  if (clean === '') return 0;
  const match = /^(\d{1,3})(?:,(\d{1,2}))?$/.exec(clean);
  return match === null ? null : Number(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`);
}

/** A prévia das parcelas (ou o problema), com a mesma conta do servidor. */
function PlanPreview({ live }: { live: Live }) {
  const parsed = parseBrlToCents(live.amount);
  const count = Number(live.installments || '1');
  const bps = percentBps(live.downPaymentPercent);
  if (
    !parsed.ok ||
    parsed.cents === 0 ||
    !Number.isInteger(count) ||
    bps === null ||
    !isCalendarDate(live.firstDueOn)
  ) {
    return null;
  }
  const problem = installmentPlanProblem(parsed.cents, count, bps);
  if (problem !== null) {
    return <p className="text-sm text-brand-700 dark:text-brand-300">{problem}</p>;
  }
  if (count <= 1) return null;
  const interval = (FINANCE_INSTALLMENT_INTERVALS as readonly string[]).includes(live.interval)
    ? (live.interval as FinanceInstallmentInterval)
    : 'monthly';
  const plan = installmentPlan({
    totalCents: parsed.cents,
    count,
    downPaymentBps: bps,
    firstDueOn: live.firstDueOn,
    interval,
  });
  return (
    <div
      className="rounded-lg border border-slate-200 p-3 dark:border-slate-700"
      data-testid="installments-preview"
    >
      <p className="text-sm font-medium">{T.previewTitle}</p>
      <ul className="mt-2 space-y-1 text-sm">
        {plan.map((part) => (
          <li key={part.number} className="flex flex-wrap justify-between gap-2">
            <span>
              {installmentLabel({
                number: part.number,
                count: part.count,
                isDownPayment: part.isDownPayment,
              })}{' '}
              · {formatCalendarDate(part.dueOn)}
            </span>
            <span className="tabular-nums">{formatBrl(part.amountCents)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
        {FINANCE_MESSAGES.installmentsCentsNote}
      </p>
    </div>
  );
}

/** **Novo a receber** / **Novo a pagar**. */
export function NewEntryForm({
  action,
  direction,
  today,
  clients,
  clientUlid,
  categories,
  accounts,
}: {
  action: (state: FinanceFormState, formData: FormData) => Promise<FinanceFormState>;
  direction: FinanceDirection;
  today: string;
  clients: readonly EntryFormOption[];
  clientUlid: string | null;
  categories: readonly EntryCategoryOption[];
  accounts: readonly EntryAccountOption[];
}) {
  const receivable = direction === 'receivable';
  const usable = accounts.filter((account) => (receivable ? account.kind !== 'card' : true));
  const [live, setLive] = useState<Live>({
    amount: '',
    installments: '1',
    downPaymentPercent: '',
    firstDueOn: today,
    interval: 'monthly',
    spentOn: today,
    accountUlid: '',
  });
  const count = Number(live.installments || '1');
  const card = usable.find(
    (account) => account.ulid === live.accountUlid && account.kind === 'card',
  );

  function onInput(event: FormEvent<HTMLDivElement>) {
    const target = event.target as HTMLInputElement;
    if (target.name in live) {
      setLive((current) => ({ ...current, [target.name]: target.value }));
    }
  }

  return (
    <FinanceForm
      action={action}
      fields={NEW_FIELDS}
      submitLabel={createEntryLabel(Number.isInteger(count) ? count : 1)}
      pendingLabel="Criando…"
      testId="entry-form"
    >
      {(form) => (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" onInput={onInput} onChange={onInput}>
          <input type="hidden" name="direction" value={direction} />
          {receivable ? (
            <Field
              id="entry-client"
              label={T.clientField}
              errors={form.errors('clientUlid')}
              hint={clients.length === 0 ? T.noClientsYet : undefined}
              className="sm:col-span-2"
            >
              <Select
                {...fieldA11y('entry-client', form.errors('clientUlid'))}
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
          ) : (
            <>
              <TextInput
                id="entry-counterparty"
                name="counterpartyName"
                label={T.counterpartyField}
                form={form}
                maxLength={160}
              />
              <Field
                id="entry-client"
                label={T.payableClientField}
                errors={form.errors('clientUlid')}
                hint={T.payableClientHint}
              >
                <Select
                  {...fieldA11y('entry-client', form.errors('clientUlid'))}
                  name="clientUlid"
                  defaultValue={form.value('clientUlid', clientUlid ?? '')}
                  className="w-full"
                >
                  <option value="">{T.noClient}</option>
                  {clients.map((client) => (
                    <option key={client.ulid} value={client.ulid}>
                      {client.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          )}
          <CategorySelect
            id="entry-category"
            form={form}
            direction={direction}
            categories={categories}
            initial=""
          />
          <TextInput
            id="entry-description"
            name="description"
            label={T.descriptionField}
            form={form}
            maxLength={200}
            placeholder="Gestão de redes — jan/2027"
          />
          <MoneyInput
            id="entry-amount"
            name="amount"
            label={T.amountField}
            defaultValue={form.value('amount')}
            errors={form.errors('amount')}
          />
          <TextInput
            id="entry-competence"
            name="competence"
            type="month"
            label={T.competenceField}
            form={form}
            defaultValue={today.slice(0, 7)}
          />
          <TextInput
            id="entry-first-due"
            name="firstDueOn"
            type="date"
            label={T.firstDueField}
            form={form}
            defaultValue={today}
          />
          <AccountSelect
            id="entry-account"
            form={form}
            accounts={usable}
            initial=""
            onChange={(ulid) => setLive((current) => ({ ...current, accountUlid: ulid }))}
          />
          {card !== undefined && card.cardClosingDay !== null && card.cardDueDay !== null && (
            <div className="sm:col-span-2">
              <TextInput
                id="entry-spent-on"
                name="spentOn"
                type="date"
                label={T.spentOnField}
                form={form}
                defaultValue={today}
              />
              {isCalendarDate(live.spentOn) && (
                <p className="mt-1 text-sm text-slate-700 dark:text-slate-200" aria-live="polite">
                  {cardDueText(cardDueDate(live.spentOn, card.cardClosingDay, card.cardDueDay))}
                </p>
              )}
            </div>
          )}
          <TextInput
            id="entry-installments"
            name="installments"
            type="number"
            inputMode="numeric"
            label={T.installmentsField}
            form={form}
            defaultValue="1"
          />
          <TextInput
            id="entry-down"
            name="downPaymentPercent"
            label={T.downPaymentField}
            form={form}
            inputMode="decimal"
            placeholder="0"
          />
          <Field id="entry-interval" label={T.intervalField} errors={form.errors('interval')}>
            <Select
              {...fieldA11y('entry-interval', form.errors('interval'))}
              name="interval"
              defaultValue={form.value('interval', 'monthly')}
              className="w-full"
            >
              {FINANCE_INSTALLMENT_INTERVALS.map((interval) => (
                <option key={interval} value={interval}>
                  {FINANCE_INSTALLMENT_INTERVAL_LABELS[interval]}
                </option>
              ))}
            </Select>
          </Field>
          <MethodSelect id="entry-method" form={form} initial="" />
          <div className="sm:col-span-2" aria-live="polite">
            <PlanPreview live={live} />
          </div>
          {receivable && (
            <Checkbox
              id="entry-visible"
              name="clientVisible"
              label={T.clientVisibleField}
              defaultChecked={form.value('clientVisible', 'on') === 'on'}
              className="min-h-11 sm:col-span-2"
            />
          )}
          {receivable && count <= 1 && (
            <>
              <TextInput
                id="entry-boleto-url"
                name="boletoUrl"
                type="url"
                label={T.boletoUrlField}
                form={form}
                maxLength={2000}
                placeholder="https://"
              />
              <TextInput
                id="entry-boleto-line"
                name="boletoLine"
                label={T.boletoLineField}
                form={form}
                inputMode="numeric"
                maxLength={60}
              />
            </>
          )}
          <TextInput
            id="entry-job"
            name="jobLabel"
            label={T.jobLabelField}
            form={form}
            maxLength={120}
          />
          <TextInput
            id="entry-notes"
            name="notes"
            type="textarea"
            label={T.notesField}
            form={form}
            maxLength={2000}
            className="sm:col-span-2"
          />
        </div>
      )}
    </FinanceForm>
  );
}

const EDIT_FIELDS = [
  'counterpartyName',
  'categoryUlid',
  'accountUlid',
  'description',
  'notes',
  'jobLabel',
  'amount',
  'competence',
  'dueOn',
  'clientVisible',
  'boletoUrl',
  'boletoLine',
  'paymentMethod',
] as const;

export interface EditEntryInitial {
  direction: FinanceDirection;
  lockVersion: number;
  counterpartyName: string;
  categoryUlid: string;
  accountUlid: string;
  description: string;
  notes: string;
  jobLabel: string;
  amount: string;
  competence: string;
  dueOn: string;
  clientVisible: boolean;
  boletoUrl: string;
  boletoLine: string;
  paymentMethod: string;
}

/** **Editar título** (a versão lida vai junto: 409 se outra pessoa mexeu). */
export function EditEntryForm({
  action,
  initial,
  categories,
  accounts,
}: {
  action: (state: FinanceFormState, formData: FormData) => Promise<FinanceFormState>;
  initial: EditEntryInitial;
  categories: readonly EntryCategoryOption[];
  accounts: readonly EntryAccountOption[];
}) {
  const receivable = initial.direction === 'receivable';
  return (
    <FinanceForm
      action={action}
      fields={EDIT_FIELDS}
      submitLabel={T.saveEntry}
      testId="entry-edit-form"
    >
      {(form) => (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <input type="hidden" name="lockVersion" value={initial.lockVersion} />
          {!receivable && (
            <TextInput
              id="edit-counterparty"
              name="counterpartyName"
              label={T.counterpartyField}
              form={form}
              defaultValue={initial.counterpartyName}
              maxLength={160}
            />
          )}
          <CategorySelect
            id="edit-category"
            form={form}
            direction={initial.direction}
            categories={categories}
            initial={initial.categoryUlid}
          />
          <TextInput
            id="edit-description"
            name="description"
            label={T.descriptionField}
            form={form}
            defaultValue={initial.description}
            maxLength={200}
          />
          <MoneyInput
            id="edit-amount"
            name="amount"
            label={T.amountLabel}
            defaultValue={form.value('amount', initial.amount)}
            errors={form.errors('amount')}
          />
          <TextInput
            id="edit-competence"
            name="competence"
            type="month"
            label={T.competenceField}
            form={form}
            defaultValue={initial.competence.slice(0, 7)}
          />
          <TextInput
            id="edit-due"
            name="dueOn"
            type="date"
            label={T.dueLabel}
            form={form}
            defaultValue={initial.dueOn}
          />
          <AccountSelect
            id="edit-account"
            form={form}
            accounts={receivable ? accounts.filter((a) => a.kind !== 'card') : accounts}
            initial={initial.accountUlid}
          />
          <MethodSelect id="edit-method" form={form} initial={initial.paymentMethod} />
          {receivable && (
            <>
              <Checkbox
                id="edit-visible"
                name="clientVisible"
                label={T.clientVisibleField}
                defaultChecked={initial.clientVisible}
                className="min-h-11 sm:col-span-2"
              />
              <TextInput
                id="edit-boleto-url"
                name="boletoUrl"
                type="url"
                label={T.boletoUrlField}
                form={form}
                defaultValue={initial.boletoUrl}
                maxLength={2000}
              />
              <TextInput
                id="edit-boleto-line"
                name="boletoLine"
                label={T.boletoLineField}
                form={form}
                defaultValue={initial.boletoLine}
                inputMode="numeric"
                maxLength={60}
              />
            </>
          )}
          <TextInput
            id="edit-job"
            name="jobLabel"
            label={T.jobLabelField}
            form={form}
            defaultValue={initial.jobLabel}
            maxLength={120}
          />
          <TextInput
            id="edit-notes"
            name="notes"
            type="textarea"
            label={T.notesField}
            form={form}
            defaultValue={initial.notes}
            maxLength={2000}
            className="sm:col-span-2"
          />
        </div>
      )}
    </FinanceForm>
  );
}
