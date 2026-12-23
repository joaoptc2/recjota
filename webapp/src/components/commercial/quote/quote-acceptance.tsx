'use client';

import { Download } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useId, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { OtpInput } from '@/components/public/otp-input';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { FieldError, fieldA11y, Input, Label } from '@/components/ui/form';
import type { ActionResult } from '@/server/lib/action-result';
import type {
  AcceptanceDoneData,
  CodeSentData,
} from '@/server/modules/commercial/quote-accept-actions';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import {
  countdownLabel,
  QUOTE_ACCEPT_FIELDS as F,
  QUOTE_SCREEN_MESSAGES as M,
  QUOTE_CONNECTION_MESSAGES,
} from '@/shared/rules/commercial/quote-screens';
import { OTP_LENGTH } from '@/shared/rules/otp';

type StepAction<T> = (previous: null, formData: FormData) => Promise<ActionResult<T>>;

export interface QuoteAcceptanceProps {
  mode: 'link' | 'portal';
  contratante: { kind: 'cpf' | 'cnpj'; name: string; document: string | null };
  contentSha256: string;
  consentTexts: Record<string, string>;
  /** Nome e e-mail sugeridos (o destinatário do link; no portal, o nome da conta). */
  prefill: { name: string; email: string };
  /** Portal: o e-mail da conta, mascarado (o código vai para ele; não há campo de e-mail). */
  accountEmail: string | null;
  requestCode: StepAction<CodeSentData>;
  confirm: StepAction<AcceptanceDoneData>;
  receiptHref: string;
  pdfHref: string | null;
  /** "Voltar" do passo 1 (fecha o painel). */
  onClose: () => void;
}

type Step =
  | { kind: 'form' }
  | { kind: 'code'; sent: CodeSentData; sentAt: number }
  | { kind: 'done'; done: AcceptanceDoneData }
  | { kind: 'stale'; message: string };

/** 404/409/410: o orçamento mudou (aceito por outra pessoa, versão nova, venceu, cancelado). */
function isStale(status: number): boolean {
  return status === 404 || status === 409 || status === 410;
}

/**
 * O aceite com código por e-mail (ESPEC-FASES-2-4, G.2.5 passos 4 a 6 e G.2.7; passo C11a), na
 * página pública e no portal. **Passo 1**, "Confirme seus dados": nome, CPF, cargo (empresa) e,
 * no link, o e-mail que recebe o código; as caixas com os textos exatos que ficam no comprovante
 * e o aviso do que é registrado. **Passo 2**, "Digite o código" (`OtpInput`), com "Enviar outro
 * código" depois de 60 s (contagem visível) e "Trocar e-mail". **Pronto**: a mensagem recebe o
 * foco, com o comprovante e o PDF. Erro de campo vai para o campo (o foco também); código errado,
 * vencido ou bloqueado aparece junto do código; o orçamento que mudou no meio (aceito por outra
 * pessoa, versão nova, vencido) troca o formulário pelo aviso com "Ver a situação atual". Sem
 * conexão, o aviso não afirma que nada mudou (mandar o mesmo código de novo é seguro).
 */
export function QuoteAcceptance(props: QuoteAcceptanceProps) {
  const { mode, contratante } = props;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [step, setStep] = useState<Step>({ kind: 'form' });
  const [errors, setErrors] = useState<Record<string, readonly string[]>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [values, setValues] = useState({
    name: props.prefill.name,
    document: '',
    role: '',
    email: props.prefill.email,
  });
  const [checks, setChecks] = useState({ read: false, esign: false, powers: false });
  const [code, setCode] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const formRef = useRef<HTMLFormElement>(null);
  const codeFormRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const lastStep1 = useRef<FormData | null>(null);
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const pj = contratante.kind === 'cnpj';

  // Contagem do "Enviar outro código" (uma vez por segundo, só no passo 2).
  useEffect(() => {
    if (step.kind !== 'code') {
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [step.kind]);

  // O foco acompanha o passo: título do passo 1 ao abrir; "Pronto" recebe o foco.
  useEffect(() => {
    if (step.kind === 'form') {
      headingRef.current?.focus();
    }
    if (step.kind === 'done' || step.kind === 'stale') {
      doneRef.current?.focus();
    }
  }, [step.kind]);

  // Erro de campo depois do envio: o foco vai ao primeiro campo recusado (ARQUITETURA §15).
  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      focusFirstInvalidField(step.kind === 'code' ? codeFormRef.current : formRef.current);
    }
  }, [errors, step.kind]);

  function fail(result: Extract<ActionResult<unknown>, { ok: false }>) {
    if (isStale(result.status)) {
      setStep({ kind: 'stale', message: result.message });
      return;
    }
    const fieldErrors = Object.fromEntries(
      Object.entries(result.errors).filter(([name]) => name !== '_form'),
    );
    setErrors(fieldErrors);
    const fieldNames = Object.keys(fieldErrors);
    // A mensagem geral só quando não há erro de campo que já diga o que fazer.
    setGeneral(fieldNames.length > 0 ? null : result.message);
  }

  function sendCode(formData: FormData, resend: boolean) {
    setNotice(null);
    startTransition(async () => {
      const result = await callActionSafely(
        () => props.requestCode(null, formData),
        QUOTE_CONNECTION_MESSAGES,
      );
      if (!result.ok) {
        fail(result);
        return;
      }
      const sent = result.data as CodeSentData;
      lastStep1.current = formData;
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

  function onSubmitStep1(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }
    sendCode(new FormData(event.currentTarget), false);
  }

  function onResend() {
    if (pending || lastStep1.current === null) {
      return;
    }
    sendCode(lastStep1.current, true);
  }

  function onSubmitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || step.kind !== 'code') {
      return;
    }
    const formData = new FormData();
    formData.set(F.challengeUlid, step.sent.challengeUlid);
    formData.set(F.code, code);
    setNotice(null);
    startTransition(async () => {
      const result = await callActionSafely(
        () => props.confirm(null, formData),
        QUOTE_CONNECTION_MESSAGES,
      );
      if (!result.ok) {
        fail(result);
        if (!isStale(result.status) && result.errors[F.code] === undefined) {
          // Código errado, vencido ou bloqueado: o texto fica junto do campo, que recebe o foco.
          setErrors({ [F.code]: [result.message] });
          setGeneral(null);
        }
        return;
      }
      setErrors({});
      setGeneral(null);
      setStep({ kind: 'done', done: result.data as AcceptanceDoneData });
    });
  }

  if (step.kind === 'stale') {
    return (
      <div className="space-y-4" data-testid="quote-accept-stale">
        <h2
          ref={doneRef}
          tabIndex={-1}
          className="text-xl font-semibold tracking-tight outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {M.refresh}
        </h2>
        <Alert type="error" live={false} role="alert">
          {step.message}
        </Alert>
        <Button type="button" onClick={() => router.refresh()} className="min-h-11">
          {M.refresh}
        </Button>
      </div>
    );
  }

  if (step.kind === 'done') {
    return (
      <div className="space-y-4" data-testid="quote-accept-done">
        <h2
          ref={doneRef}
          tabIndex={-1}
          className="text-xl font-semibold tracking-tight outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {M.doneTitle}
        </h2>
        <Alert type="success" role="status">
          {step.done.message}
        </Alert>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <a
            href={props.receiptHref}
            className="btn-primary min-h-11"
            data-testid="quote-receipt"
            rel="noopener"
          >
            <Download aria-hidden="true" size={16} strokeWidth={1.7} />
            {M.receipt}
          </a>
          {props.pdfHref !== null && (
            <a href={props.pdfHref} className="btn-secondary min-h-11" rel="noopener">
              <Download aria-hidden="true" size={16} strokeWidth={1.7} />
              {M.pdf}
            </a>
          )}
        </div>
        <p className="text-sm text-slate-700 dark:text-slate-300">{M.receiptPreparing}</p>
      </div>
    );
  }

  if (step.kind === 'code') {
    const elapsed = Math.floor((now - step.sentAt) / 1000);
    const wait = Math.max(0, step.sent.resendInSeconds - elapsed);
    const codeErrors = errors[F.code];
    const hintId = id('codigo-dica');
    return (
      <form
        ref={codeFormRef}
        onSubmit={onSubmitCode}
        noValidate
        className="space-y-4"
        data-testid="quote-accept-code"
      >
        <p className="eyebrow">{M.step2Lead}</p>
        <h2 className="text-xl font-semibold tracking-tight">{M.step2Title}</h2>
        <p
          id={hintId}
          className="text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300"
          aria-live="polite"
        >
          {notice ?? step.sent.message}
        </p>
        <OtpInput
          id={id(F.code)}
          name={F.code}
          value={code}
          onChange={setCode}
          label={M.otpLabel}
          invalid={codeErrors !== undefined}
          describedBy={codeErrors === undefined ? hintId : `${hintId} ${id(F.code)}-erro`}
          autoFocus
        />
        <div aria-live="assertive">
          <FieldError id={id(F.code)} messages={codeErrors} />
        </div>
        {general !== null && (
          <Alert type="error" live={false} role="alert">
            {general}
          </Alert>
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button
            type="submit"
            pending={pending}
            pendingLabel={M.confirming}
            disabled={code.length !== OTP_LENGTH}
            focusableWhenDisabled
            className="min-h-11"
            data-testid="quote-confirm"
          >
            {M.confirm}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={onResend}
            disabled={wait > 0 || pending}
            focusableWhenDisabled
            className="min-h-11"
            data-testid="quote-resend"
          >
            {wait > 0 ? M.resendIn(countdownLabel(wait)) : M.resend}
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setErrors({});
              setGeneral(null);
              setStep({ kind: 'form' });
            }}
            className="min-h-11"
          >
            {mode === 'link' ? M.changeEmail : M.cancel}
          </Button>
        </div>
      </form>
    );
  }

  const field = (name: string) => fieldA11y(id(name), errors[name]);
  return (
    <form
      ref={formRef}
      onSubmit={onSubmitStep1}
      noValidate
      className="space-y-4"
      data-testid="quote-accept-form"
    >
      <p className="eyebrow">{M.step1Lead}</p>
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold tracking-tight outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {M.step1Title}
      </h2>
      {pj && (
        <p className="text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
          {COMMERCIAL_MESSAGES.publicQuote.representing(
            contratante.name,
            contratante.document ?? '',
          )}
        </p>
      )}
      <input type="hidden" name={F.contentSha256} value={props.contentSha256} />
      <div>
        <Label htmlFor={id(F.name)}>{M.nameLabel}</Label>
        <Input
          {...field(F.name)}
          name={F.name}
          autoComplete="name"
          maxLength={160}
          value={values.name}
          onChange={(event) => setValues({ ...values, name: event.target.value })}
          className="min-h-11"
        />
        <FieldError id={id(F.name)} messages={errors[F.name]} />
      </div>
      <div>
        <Label htmlFor={id(F.document)}>{M.cpfLabel}</Label>
        <Input
          {...field(F.document)}
          aria-describedby={
            errors[F.document] === undefined
              ? `${id(F.document)}-dica`
              : `${id(F.document)}-dica ${id(F.document)}-erro`
          }
          name={F.document}
          inputMode="numeric"
          autoComplete="off"
          maxLength={18}
          value={values.document}
          onChange={(event) => setValues({ ...values, document: event.target.value })}
          className="min-h-11"
        />
        <p
          id={`${id(F.document)}-dica`}
          className="mt-1.5 text-xs text-slate-600 dark:text-slate-400"
        >
          {M.cpfHint}
        </p>
        <FieldError id={id(F.document)} messages={errors[F.document]} />
      </div>
      {pj && (
        <div>
          <Label htmlFor={id(F.role)}>{M.roleLabel}</Label>
          <Input
            {...field(F.role)}
            aria-describedby={
              errors[F.role] === undefined
                ? `${id(F.role)}-dica`
                : `${id(F.role)}-dica ${id(F.role)}-erro`
            }
            name={F.role}
            autoComplete="organization-title"
            maxLength={80}
            value={values.role}
            onChange={(event) => setValues({ ...values, role: event.target.value })}
            className="min-h-11"
          />
          <p
            id={`${id(F.role)}-dica`}
            className="mt-1.5 text-xs text-slate-600 dark:text-slate-400"
          >
            {M.roleHint}
          </p>
          <FieldError id={id(F.role)} messages={errors[F.role]} />
        </div>
      )}
      {mode === 'link' ? (
        <div>
          <Label htmlFor={id(F.email)}>{M.emailLabel}</Label>
          <Input
            {...field(F.email)}
            name={F.email}
            type="email"
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            value={values.email}
            onChange={(event) => setValues({ ...values, email: event.target.value })}
            className="min-h-11"
          />
          <FieldError id={id(F.email)} messages={errors[F.email]} />
        </div>
      ) : (
        props.accountEmail !== null && (
          <p className="text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
            {M.accountEmail(props.accountEmail)}
          </p>
        )
      )}
      <fieldset className="space-y-2">
        <legend className="sr-only">{M.step1Title}</legend>
        <ConsentBox
          id={id(F.readConfirmed)}
          name={F.readConfirmed}
          text={props.consentTexts.read ?? ''}
          checked={checks.read}
          onChange={(value) => setChecks({ ...checks, read: value })}
          errors={errors[F.readConfirmed]}
        />
        <ConsentBox
          id={id(F.esignConfirmed)}
          name={F.esignConfirmed}
          text={props.consentTexts.esign ?? ''}
          checked={checks.esign}
          onChange={(value) => setChecks({ ...checks, esign: value })}
          errors={errors[F.esignConfirmed]}
        />
        {pj && props.consentTexts.powers !== undefined && (
          <ConsentBox
            id={id(F.powersConfirmed)}
            name={F.powersConfirmed}
            text={props.consentTexts.powers}
            checked={checks.powers}
            onChange={(value) => setChecks({ ...checks, powers: value })}
            errors={errors[F.powersConfirmed]}
          />
        )}
      </fieldset>
      <p className="text-sm text-slate-600 dark:text-slate-400">
        {COMMERCIAL_MESSAGES.publicQuote.whatIsRecorded}
      </p>
      {general !== null && (
        <Alert type="error" live={false} role="alert" data-testid="quote-accept-error">
          {general}
        </Alert>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Button
          type="submit"
          pending={pending}
          pendingLabel={M.sendingCode}
          className="min-h-11"
          data-testid="quote-send-code"
        >
          {M.sendCode}
        </Button>
        <Button type="button" variant="secondary" onClick={props.onClose} className="min-h-11">
          {M.cancel}
        </Button>
      </div>
    </form>
  );
}

/** Caixa de consentimento: o texto exato do comprovante, alvo de 44 px, erro junto. */
function ConsentBox({
  id,
  name,
  text,
  checked,
  onChange,
  errors,
}: {
  id: string;
  name: string;
  text: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  errors: readonly string[] | undefined;
}) {
  const invalid = errors !== undefined && errors.length > 0;
  return (
    <div>
      <label
        htmlFor={id}
        className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md py-2 text-sm text-slate-800 dark:text-slate-200"
      >
        <input
          id={id}
          name={name}
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-erro` : undefined}
          className="mt-0.5 size-5 shrink-0 rounded border-slate-500 accent-slate-950 dark:accent-slate-50"
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
      </label>
      <FieldError id={id} messages={errors} />
    </div>
  );
}
