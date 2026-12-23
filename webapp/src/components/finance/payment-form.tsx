'use client';

import { type FormEvent, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { Field, fieldA11y, Input, Select, Textarea } from '@/components/ui/form';
import { MoneyInput } from '@/components/ui/money-input';
import type { ActionResult } from '@/server/lib/action-result';
import { FinancePaymentMethod } from '@/shared/enums/finance-payment-method';
import { FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import {
  FINANCE_MESSAGES,
  FINANCE_PAYMENT_CONNECTION_MESSAGES,
  FINANCE_ROUTES,
  paymentSummaryText,
} from '@/shared/finance-view';
import { isCalendarDate, planPayment } from '@/shared/rules/finance';
import { centsToInput, parseBrlToCents } from '@/shared/rules/money';

/**
 * **Registrar recebimento** / **Registrar pagamento** (ESPEC-FASES-2-4, H.2.2-D): "Valor
 * recebido" já com o saldo, "Data do crédito" (hoje em Recife), conta, forma, ▸ "Juros, multa ou
 * desconto", comprovante opcional e observação; o resumo vivo (`aria-live="polite"`: "Abate
 * R$ 1.000,00 · o título fica PAGO.") usa a mesma conta do servidor (`planPayment`). A chave de
 * idempotência vem do servidor a cada abertura: o duplo clique ou a rede que caiu responde "Este
 * recebimento já estava registrado." O comprovante vai depois, pela rota de anexos, ligado ao
 * recebimento (`pagamento=`).
 */

export interface PaymentAccountOption {
  ulid: string;
  name: string;
  kindLabel: string;
}

interface PaymentData {
  alreadyRecorded: boolean;
  paymentUlid: string;
  paid: boolean;
}

function cents(text: string): number {
  const parsed = parseBrlToCents(text.trim() === '' ? '0' : text);
  return parsed.ok ? parsed.cents : Number.NaN;
}

export function PaymentForm({
  action,
  entryUlid,
  direction,
  amountCents,
  paidCents,
  today,
  idempotencyKey,
  accounts,
  defaultAccountUlid,
  defaultMethod,
}: {
  action: (formData: FormData) => Promise<ActionResult<PaymentData>>;
  entryUlid: string;
  direction: 'receivable' | 'payable';
  amountCents: number;
  paidCents: number;
  today: string;
  idempotencyKey: string;
  accounts: readonly PaymentAccountOption[];
  defaultAccountUlid: string | null;
  defaultMethod: string | null;
}) {
  const receivable = direction === 'receivable';
  const balance = amountCents - paidCents;
  const [values, setValues] = useState({
    cash: centsToInput(balance),
    charges: '',
    discount: '',
    paidOn: today,
  });
  const [result, setResult] = useState<ActionResult<unknown> | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const show = usePageFeedback();
  const errors = (name: string) =>
    result !== null && !result.ok ? result.errors[name] : undefined;

  const plan =
    Number.isNaN(cents(values.cash)) ||
    Number.isNaN(cents(values.charges)) ||
    Number.isNaN(cents(values.discount)) ||
    !isCalendarDate(values.paidOn)
      ? null
      : planPayment({
          status: 'open',
          amountCents,
          paidCents,
          cashCents: cents(values.cash),
          chargesCents: cents(values.charges),
          discountCents: cents(values.discount),
          paidOn: values.paidOn,
          today,
        });
  const summary =
    plan === null
      ? null
      : plan.ok
        ? paymentSummaryText(plan.principalCents, plan.remainingCents)
        : plan.message;

  function onInput(event: FormEvent<HTMLFormElement>) {
    const target = event.target as HTMLInputElement;
    if (target.name in values) {
      setValues((current) => ({ ...current, [target.name]: target.value }));
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    const file = formData.get('receipt');
    formData.delete('receipt');
    startTransition(async () => {
      setLocalError(null);
      const outcome = await callActionSafely(
        () => action(formData),
        FINANCE_PAYMENT_CONNECTION_MESSAGES,
      );
      if (!outcome.ok) {
        setResult(outcome as ActionResult<unknown>);
        window.requestAnimationFrame(() => focusFirstInvalidField(formRef.current));
        return;
      }
      setResult(null);
      let message = outcome.message ?? '';
      if (outcome.ok && receivable && outcome.data?.paid && !outcome.data.alreadyRecorded) {
        message = `${message} ${FINANCE_MESSAGES.noInvoiceYet}`;
      }
      const paymentUlid = outcome.data?.paymentUlid;
      if (file instanceof File && file.size > 0 && paymentUlid !== undefined) {
        try {
          const url = `${FINANCE_ROUTES.upload('finance_entry', entryUlid, 'receipt')}&pagamento=${encodeURIComponent(paymentUlid)}`;
          const response = await fetch(url, {
            method: 'POST',
            body: file,
            headers: {
              'Content-Type': file.type || 'application/octet-stream',
              'X-Filename': encodeURIComponent(file.name),
            },
          });
          const body = (await response.json()) as ActionResult<unknown>;
          if (!body.ok) message = `${message} ${T.receiptUploadFailed} (${body.message})`;
        } catch {
          message = `${message} ${T.receiptUploadFailed}`;
        }
      }
      show({ ok: true, message: message.trim() });
    });
  }

  const general =
    result !== null && !result.ok && Object.keys(result.errors).length === 0
      ? result.message
      : null;
  return (
    <form
      ref={formRef}
      onSubmit={onSubmit}
      onInput={onInput}
      noValidate
      className="space-y-4"
      data-testid="payment-form"
    >
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input type="hidden" name="expectedPaidCents" value={paidCents} />
      {accounts.length === 0 && (
        <Alert type="info" live={false}>
          {T.noAccountsForPayment}
        </Alert>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <MoneyInput
          id="pay-cash"
          name="cash"
          label={receivable ? T.cashField : T.payableCashField}
          defaultValue={values.cash}
          errors={errors('cash')}
        />
        <Field
          id="pay-date"
          label={receivable ? T.paidOnField : T.payablePaidOnField}
          errors={errors('paidOn')}
        >
          <Input
            {...fieldA11y('pay-date', errors('paidOn'))}
            name="paidOn"
            type="date"
            defaultValue={today}
            max={today}
            className="w-full"
          />
        </Field>
        <Field id="pay-account" label={T.paymentAccountField} errors={errors('accountUlid')}>
          <Select
            {...fieldA11y('pay-account', errors('accountUlid'))}
            name="accountUlid"
            defaultValue={
              defaultAccountUlid ?? (accounts.length === 1 ? (accounts[0]?.ulid ?? '') : '')
            }
            className="w-full"
          >
            <option value="">{T.paymentAccountPick}</option>
            {accounts.map((account) => (
              <option key={account.ulid} value={account.ulid}>
                {account.name} ({account.kindLabel})
              </option>
            ))}
          </Select>
        </Field>
        <Field id="pay-method" label={T.paymentMethodField} errors={errors('method')}>
          <Select
            {...fieldA11y('pay-method', errors('method'))}
            name="method"
            defaultValue={defaultMethod ?? 'pix'}
            className="w-full"
          >
            {FinancePaymentMethod.values.map((method) => (
              <option key={method} value={method}>
                {FinancePaymentMethod.label(method)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
          {T.extrasToggle}
        </summary>
        <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <MoneyInput
            id="pay-charges"
            name="charges"
            label={T.chargesField}
            errors={errors('charges')}
          />
          <MoneyInput
            id="pay-discount"
            name="discount"
            label={T.discountField}
            errors={errors('discount')}
          />
        </div>
      </details>
      {receivable && (
        <Field id="pay-receipt" label={T.receiptField}>
          <Input
            id="pay-receipt"
            name="receipt"
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            className="w-full"
          />
        </Field>
      )}
      <Field id="pay-note" label={T.paymentNoteField} errors={errors('note')}>
        <Textarea
          {...fieldA11y('pay-note', errors('note'))}
          name="note"
          rows={2}
          maxLength={500}
          className="w-full"
        />
      </Field>
      <p
        aria-live="polite"
        className="text-sm font-medium text-slate-800 dark:text-slate-100"
        data-testid="payment-summary"
      >
        {summary}
      </p>
      {(general !== null || localError !== null) && (
        <Alert type="error" live={false} role="alert">
          {localError ?? general}
        </Alert>
      )}
      <Button
        type="submit"
        className="min-h-11"
        pending={pending}
        pendingLabel="Registrando…"
        disabled={accounts.length === 0}
      >
        {receivable ? T.saveReceipt : T.savePayment}
      </Button>
    </form>
  );
}
