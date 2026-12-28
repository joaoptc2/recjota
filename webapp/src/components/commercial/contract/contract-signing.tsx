'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { OtpInput } from '@/components/public/otp-input';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { Checkbox, Field, fieldA11y, Input, Textarea } from '@/components/ui/form';
import type { ActionResult } from '@/server/lib/action-result';
import type {
  ContractCodeData,
  ContractSignedData,
} from '@/server/modules/commercial/contract-public-screens';
import {
  CONTRACT_CONNECTION_MESSAGES,
  CONTRACT_SIGN_FIELDS as F,
  CONTRACT_PUBLIC_MESSAGES as M,
} from '@/shared/rules/commercial/contract-screens';
import { countdownLabel } from '@/shared/rules/commercial/quote-screens';
import { OTP_LENGTH } from '@/shared/rules/otp';

type StepAction<T> = (previous: null, formData: FormData) => Promise<ActionResult<T>>;

export interface ContractSigningProps {
  contentSha256: string;
  consentTexts: Record<string, string>;
  /** Link: "Quem assina: … O código vai para …"; portal: o e-mail da conta. */
  signerLine: string;
  requestCode: StepAction<ContractCodeData>;
  confirm: StepAction<ContractSignedData>;
  /** Só no link: "Não vou assinar". */
  decline?: StepAction<undefined>;
}

type Step =
  | { kind: 'closed' }
  | { kind: 'form' }
  | { kind: 'code'; sent: ContractCodeData; sentAt: number }
  | { kind: 'decline' }
  | { kind: 'done'; title: string; message: string }
  | { kind: 'stale'; message: string };

function isStale(status: number): boolean {
  return status === 404 || status === 409 || status === 410;
}

/**
 * A assinatura do contrato com código por e-mail (ESPEC-FASES-2-4, G.2.6 e G.2.7; passo C11b), no
 * link público e no portal. **Passo 1**: confirmar o CPF de quem assina e marcar as duas caixas
 * (os textos exatos que ficam nas evidências, com o código do documento). **Passo 2**: o código de
 * 6 números (`OtpInput`), com "Enviar outro código" depois da contagem. **Pronto**: a mensagem
 * recebe o foco, com "Ver a situação atual". No link, "Não vou assinar" pede um motivo opcional.
 * O contrato que mudou no meio (corrigido, cancelado, prazo vencido) troca o formulário pelo aviso.
 * Assinatura eletrônica simples com evidências; a tela não promete validade de cartório.
 */
export function ContractSigning(props: ContractSigningProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [step, setStep] = useState<Step>({ kind: 'closed' });
  const [errors, setErrors] = useState<Record<string, readonly string[]>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [document, setDocument] = useState('');
  const [checks, setChecks] = useState({ read: false, esign: false });
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const lastRequest = useRef<FormData | null>(null);

  useEffect(() => {
    if (step.kind !== 'code') {
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [step.kind]);

  useEffect(() => {
    if (step.kind === 'form' || step.kind === 'decline') {
      headingRef.current?.focus();
    } else if (step.kind === 'code') {
      codeRef.current?.focus();
    } else if (step.kind === 'done' || step.kind === 'stale') {
      doneRef.current?.focus();
    }
  }, [step.kind]);

  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      focusFirstInvalidField(formRef.current);
    }
  }, [errors]);

  function fail(result: Extract<ActionResult<unknown>, { ok: false }>, fallbackField?: string) {
    if (isStale(result.status)) {
      setStep({ kind: 'stale', message: result.message });
      return;
    }
    const fieldErrors = Object.fromEntries(
      Object.entries(result.errors).filter(([name]) => name !== '_form'),
    );
    if (Object.keys(fieldErrors).length === 0 && fallbackField !== undefined) {
      setErrors({ [fallbackField]: [result.message] });
      setGeneral(null);
      return;
    }
    setErrors(fieldErrors);
    setGeneral(Object.keys(fieldErrors).length > 0 ? null : result.message);
  }

  function sendCode(formData: FormData, resend: boolean) {
    setNotice(null);
    startTransition(async () => {
      const result = await callActionSafely(
        () => props.requestCode(null, formData),
        CONTRACT_CONNECTION_MESSAGES,
      );
      if (!result.ok) {
        fail(result);
        return;
      }
      const sent = result.data as ContractCodeData;
      lastRequest.current = formData;
      setErrors({});
      setGeneral(null);
      setCode('');
      setNow(Date.now());
      setStep({ kind: 'code', sent, sentAt: Date.now() });
      if (resend) {
        setNotice(M.resent(sent.maskedEmail));
      }
    });
  }

  function onRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending) {
      sendCode(new FormData(event.currentTarget), false);
    }
  }

  function onConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || step.kind !== 'code') {
      return;
    }
    const formData = new FormData();
    formData.set(F.challengeUlid, step.sent.challengeUlid);
    formData.set(F.code, code);
    startTransition(async () => {
      const result = await callActionSafely(
        () => props.confirm(null, formData),
        CONTRACT_CONNECTION_MESSAGES,
      );
      if (!result.ok) {
        fail(result, F.code);
        return;
      }
      setErrors({});
      setGeneral(null);
      setStep({ kind: 'done', title: M.doneTitle, message: result.message ?? '' });
    });
  }

  function onDecline(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const decline = props.decline;
    if (pending || decline === undefined) {
      return;
    }
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await callActionSafely(
        () => decline(null, formData),
        CONTRACT_CONNECTION_MESSAGES,
      );
      if (!result.ok) {
        fail(result);
        return;
      }
      setErrors({});
      setGeneral(null);
      setStep({ kind: 'done', title: M.stateTitles.declined, message: result.message ?? '' });
    });
  }

  const headingClass =
    'text-xl font-semibold tracking-tight outline-none focus-visible:outline-2 focus-visible:outline-offset-2';

  if (step.kind === 'done' || step.kind === 'stale') {
    return (
      <div
        className="space-y-4"
        data-testid={step.kind === 'done' ? 'contract-sign-done' : 'contract-sign-stale'}
      >
        <h2 ref={doneRef} tabIndex={-1} className={headingClass}>
          {step.kind === 'done' ? step.title : M.refresh}
        </h2>
        <Alert
          type={step.kind === 'done' ? 'success' : 'error'}
          live={false}
          role={step.kind === 'done' ? 'status' : 'alert'}
        >
          {step.message}
        </Alert>
        <Button type="button" className="min-h-11" onClick={() => router.refresh()}>
          {M.refresh}
        </Button>
      </div>
    );
  }

  if (step.kind === 'closed') {
    return (
      <fieldset
        aria-label={M.actionsLabel}
        className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0 sm:flex-row"
        data-testid="contract-actions"
      >
        <Button
          className="min-h-11"
          onClick={() => setStep({ kind: 'form' })}
          data-testid="contract-sign-open"
        >
          {M.sign}
        </Button>
        {props.decline !== undefined && (
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={() => setStep({ kind: 'decline' })}
            data-testid="contract-decline-open"
          >
            {M.decline}
          </Button>
        )}
      </fieldset>
    );
  }

  if (step.kind === 'decline') {
    return (
      <form
        ref={formRef}
        onSubmit={onDecline}
        noValidate
        className="space-y-4"
        data-testid="contract-decline-form"
      >
        <h2 ref={headingRef} tabIndex={-1} className={headingClass}>
          {M.declineTitle}
        </h2>
        {general !== null && (
          <Alert type="error" role="alert" live={false}>
            {general}
          </Alert>
        )}
        <Field id="cs-reason" label={M.declineReason} errors={errors[F.reason]}>
          <Textarea
            {...fieldA11y('cs-reason', errors[F.reason])}
            name={F.reason}
            value={reason}
            maxLength={1000}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" className="min-h-11" pending={pending} pendingLabel="Enviando…">
            {M.declineSubmit}
          </Button>
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={() => setStep({ kind: 'closed' })}
          >
            {M.cancel}
          </Button>
        </div>
      </form>
    );
  }

  if (step.kind === 'form') {
    return (
      <form
        ref={formRef}
        onSubmit={onRequest}
        noValidate
        className="space-y-4"
        data-testid="contract-sign-form"
      >
        <p className="eyebrow">{M.step1Lead}</p>
        <h2 ref={headingRef} tabIndex={-1} className={headingClass}>
          {M.step1Title}
        </h2>
        <p className="text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
          {props.signerLine}
        </p>
        {general !== null && (
          <Alert type="error" role="alert" live={false}>
            {general}
          </Alert>
        )}
        <input type="hidden" name={F.contentSha256} value={props.contentSha256} />
        <Field id="cs-cpf" label={M.cpfLabel} hint={M.cpfHint} errors={errors[F.documentConfirm]}>
          <Input
            {...fieldA11y('cs-cpf', errors[F.documentConfirm])}
            name={F.documentConfirm}
            value={document}
            onChange={(event) => setDocument(event.target.value)}
            inputMode="numeric"
            autoComplete="off"
            maxLength={14}
            required
          />
        </Field>
        <div className="space-y-2">
          <Checkbox
            id="cs-read"
            name={F.readConfirmed}
            checked={checks.read}
            onChange={(event) =>
              setChecks((previous) => ({ ...previous, read: event.target.checked }))
            }
            label={props.consentTexts.read ?? ''}
            aria-invalid={errors[F.readConfirmed] !== undefined || undefined}
            className="items-start [&>input]:mt-0.5"
          />
          {errors[F.readConfirmed]?.[0] !== undefined && (
            <p className="text-sm text-rose-700 dark:text-rose-400">
              {errors[F.readConfirmed]?.[0]}
            </p>
          )}
          <Checkbox
            id="cs-esign"
            name={F.esignConfirmed}
            checked={checks.esign}
            onChange={(event) =>
              setChecks((previous) => ({ ...previous, esign: event.target.checked }))
            }
            label={props.consentTexts.esign ?? ''}
            aria-invalid={errors[F.esignConfirmed] !== undefined || undefined}
            className="items-start [&>input]:mt-0.5"
          />
          {errors[F.esignConfirmed]?.[0] !== undefined && (
            <p className="text-sm text-rose-700 dark:text-rose-400">
              {errors[F.esignConfirmed]?.[0]}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            type="submit"
            className="min-h-11"
            pending={pending}
            pendingLabel={M.sendingCode}
            data-testid="contract-send-code"
          >
            {M.sendCode}
          </Button>
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={() => setStep({ kind: 'closed' })}
          >
            {M.cancel}
          </Button>
        </div>
      </form>
    );
  }

  const wait = Math.max(0, step.sent.resendInSeconds - Math.floor((now - step.sentAt) / 1000));
  const codeErrors = errors[F.code];
  return (
    <form
      ref={formRef}
      onSubmit={onConfirm}
      noValidate
      className="space-y-4"
      data-testid="contract-code-form"
    >
      <p className="eyebrow">{M.step2Lead}</p>
      <h2 className={headingClass}>{M.step2Title}</h2>
      <p className="text-sm text-slate-700 dark:text-slate-200">{step.sent.message}</p>
      {notice !== null && (
        <Alert type="info" live={false}>
          {notice}
        </Alert>
      )}
      {general !== null && (
        <Alert type="error" role="alert" live={false}>
          {general}
        </Alert>
      )}
      <OtpInput
        id="cs-code"
        name={F.code}
        value={code}
        onChange={setCode}
        label={M.otpLabel}
        invalid={codeErrors !== undefined}
        describedBy={codeErrors !== undefined ? 'cs-code-erro' : undefined}
        inputRef={codeRef}
      />
      {codeErrors?.[0] !== undefined && (
        <p id="cs-code-erro" className="text-sm text-rose-700 dark:text-rose-400">
          {codeErrors[0]}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Button
          type="submit"
          className="min-h-11"
          pending={pending}
          pendingLabel={M.confirming}
          disabled={code.length !== OTP_LENGTH}
          focusableWhenDisabled
          data-testid="contract-confirm"
        >
          {M.confirm}
        </Button>
        <Button
          variant="secondary"
          className="min-h-11"
          disabled={wait > 0 || lastRequest.current === null}
          focusableWhenDisabled
          onClick={() => lastRequest.current !== null && sendCode(lastRequest.current, true)}
        >
          {wait > 0 ? M.resendIn(countdownLabel(wait)) : M.resend}
        </Button>
      </div>
    </form>
  );
}
