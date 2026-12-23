'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useId, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { errorId, FieldError, fieldA11y, Label, Textarea } from '@/components/ui/form';
import type { ActionResult } from '@/server/lib/action-result';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';
import { FINANCE_PAYER_CONNECTION_MESSAGES } from '@/shared/finance-view';

/** Campo do recado (o mesmo de `PAYER_MESSAGE_FIELD` no servidor). */
const FIELD = 'message';

/** Até 500 caracteres (`FINANCE_LIMITS.payerMessageMax`). */
const MESSAGE_MAX = 500;

type NoticeAction = (previous: null, formData: FormData) => Promise<ActionResult>;

/**
 * **Já paguei, avisar a RecJota** (ESPEC-FASES-2-4, H.2.5 e H.2.6; passo F4-12), na página do link
 * e no portal: o botão abre o recado opcional ("Algum recado? (opcional)") com **Avisar que paguei**;
 * o aviso pronto ("Pronto, avisamos a RecJota…") toma o lugar do formulário e recebe o foco.
 * Recusa: o erro do campo embaixo dele (com o foco no campo) ou o aviso geral; se a cobrança mudou
 * enquanto a tela estava aberta (paga, cancelada, link sem validade), o aviso diz o que aconteceu e
 * o botão vira **Atualizar a página**. Sem conexão, o aviso diz para tentar de novo (o recado
 * continua no campo). A ação já vem ligada ao token ou ao título pela página (`.bind`).
 */
export function PayerNotice({
  action,
  testId = 'payer-notice',
}: {
  action: NoticeAction;
  testId?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState('');
  const [errors, setErrors] = useState<Record<string, readonly string[]>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const reopenFocus = useRef(false);
  const baseId = useId();
  const fieldId = `${baseId}-recado`;
  const hintId = `${fieldId}-dica`;

  useEffect(() => {
    if (open) {
      fieldRef.current?.focus();
    } else if (reopenFocus.current) {
      reopenFocus.current = false;
      openerRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      focusFirstInvalidField(formRef.current);
    }
  }, [errors]);

  useEffect(() => {
    if (done !== null) {
      doneRef.current?.focus();
    }
  }, [done]);

  function close() {
    reopenFocus.current = true;
    setOpen(false);
    setErrors({});
    setGeneral(null);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await callActionSafely(
        () => action(null, formData),
        FINANCE_PAYER_CONNECTION_MESSAGES,
      );
      if (result.ok) {
        setErrors({});
        setGeneral(null);
        setDone(result.message ?? '');
        return;
      }
      if (result.status === 404 || result.status === 409 || result.status === 410) {
        setStale(true);
      }
      const fieldErrors = Object.fromEntries(
        Object.entries(result.errors).filter(([key]) => key !== '_form'),
      );
      setErrors(fieldErrors);
      setGeneral(Object.keys(fieldErrors).length > 0 ? null : result.message);
    });
  }

  if (done !== null) {
    return (
      <div
        ref={doneRef}
        tabIndex={-1}
        className="outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
        data-testid={`${testId}-done`}
      >
        <Alert type="success">{done}</Alert>
      </div>
    );
  }

  if (!open) {
    return (
      <Button
        ref={openerRef}
        type="button"
        variant="secondary"
        className="min-h-11 w-full sm:w-auto"
        onClick={() => setOpen(true)}
        data-testid={`${testId}-open`}
      >
        {T.alreadyPaidOpen}
      </Button>
    );
  }

  const left = MESSAGE_MAX - [...text].length;
  const fieldErrors = errors[FIELD];
  return (
    <form
      ref={formRef}
      onSubmit={onSubmit}
      noValidate
      className="card min-w-0 space-y-3 p-4"
      data-testid={`${testId}-form`}
    >
      <div>
        <Label htmlFor={fieldId}>{T.payerMessageLabel}</Label>
        <Textarea
          ref={fieldRef}
          {...fieldA11y(fieldId, fieldErrors)}
          aria-describedby={fieldErrors === undefined ? hintId : `${hintId} ${errorId(fieldId)}`}
          name={FIELD}
          rows={3}
          maxLength={MESSAGE_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <p id={hintId} className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
          {T.payerMessageHint(MESSAGE_MAX)} {T.charactersLeft(Math.max(0, left))}
        </p>
        <FieldError id={fieldId} messages={fieldErrors} />
      </div>
      {general !== null && (
        <Alert type="error" live={false} role="alert" data-testid={`${testId}-error`}>
          {general}
        </Alert>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {stale ? (
          <Button type="button" onClick={() => router.refresh()} className="min-h-11">
            Atualizar a página
          </Button>
        ) : (
          <Button
            type="submit"
            pending={pending}
            pendingLabel={T.payerPending}
            className="min-h-11"
          >
            {T.payerSubmit}
          </Button>
        )}
        <Button type="button" variant="secondary" onClick={close} className="min-h-11">
          {T.payerCancel}
        </Button>
      </div>
    </form>
  );
}
