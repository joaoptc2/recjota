'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { OtpInput } from '@/components/public/otp-input';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Alert } from '@/components/ui/display';
import { WhatsAppButton } from '@/components/ui/whatsapp-button';
import type { ActionResult } from '@/server/lib/action-result';
import type {
  AgencyCodeData,
  AgencySignedData,
} from '@/server/modules/commercial/agency-screen-actions';
import {
  CONTRACT_SCREEN_MESSAGES as C,
  QUOTE_EDITOR_MESSAGES as Q,
} from '@/shared/rules/commercial/agency-screens';
import { CONTRACT_CONNECTION_MESSAGES } from '@/shared/rules/commercial/contract-screens';
import { countdownLabel } from '@/shared/rules/commercial/quote-screens';
import { OTP_LENGTH } from '@/shared/rules/otp';

type Step =
  | { kind: 'closed' }
  | { kind: 'code'; sent: AgencyCodeData; sentAt: number }
  | { kind: 'done'; message: string; data: AgencySignedData };

/**
 * "Assinar pela RecJota" (ESPEC-FASES-2-4, G.2.4 e G.5.7; passo C10b): o código vai para o e-mail
 * do representante logado; digitar os 6 números confirma a assinatura. Depois dela, o link do
 * contratante sai sozinho por e-mail e volta aqui uma vez, com "Abrir WhatsApp" e "Copiar link".
 * Código errado, vencido ou bloqueado aparece junto do campo, que recebe o foco.
 */
export function AgencySignature({
  contratanteName,
  requestCode,
  confirm,
}: {
  contratanteName: string;
  requestCode: () => Promise<ActionResult<AgencyCodeData>>;
  confirm: (formData: FormData) => Promise<ActionResult<AgencySignedData>>;
}) {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: 'closed' });
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [pending, startTransition] = useTransition();
  const codeRef = useRef<HTMLInputElement | null>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (step.kind !== 'code') {
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [step.kind]);

  useEffect(() => {
    if (step.kind === 'done') {
      doneRef.current?.focus();
    }
  }, [step.kind]);

  function askCode(resend: boolean) {
    if (pending) {
      return;
    }
    startTransition(async () => {
      const result = await callActionSafely(() => requestCode(), CONTRACT_CONNECTION_MESSAGES);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const sent = result.data as AgencyCodeData;
      setError(null);
      setCode('');
      setNow(Date.now());
      setStep({ kind: 'code', sent, sentAt: Date.now() });
      setNotice(resend ? sent.message : null);
      window.requestAnimationFrame(() => codeRef.current?.focus());
    });
  }

  function onConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || step.kind !== 'code') {
      return;
    }
    const formData = new FormData();
    formData.set('challengeUlid', step.sent.challengeUlid);
    formData.set('code', code);
    startTransition(async () => {
      const result = await callActionSafely(() => confirm(formData), CONTRACT_CONNECTION_MESSAGES);
      if (!result.ok) {
        setError(result.message);
        codeRef.current?.focus();
        return;
      }
      setError(null);
      setStep({
        kind: 'done',
        message: result.message ?? '',
        data: result.data as AgencySignedData,
      });
    });
  }

  if (step.kind === 'done') {
    return (
      <div className="space-y-3" data-testid="agency-sign-done">
        <h3
          ref={doneRef}
          tabIndex={-1}
          className="text-base font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {C.signAgencyTitle}
        </h3>
        <Alert type="success" role="status">
          {step.message}
        </Alert>
        {step.data.url !== null && (
          <div className="space-y-2">
            <p className="text-sm font-medium">{C.linkSentTitle}</p>
            <div className="flex flex-wrap gap-2">
              {step.data.whatsAppUrl !== null && (
                <WhatsAppButton
                  href={step.data.whatsAppUrl}
                  aria-label={Q.whatsAppOf(contratanteName)}
                >
                  {Q.openWhatsApp}
                </WhatsAppButton>
              )}
              <CopyButton
                text={step.data.url}
                copiedMessage={Q.linkCopied}
                aria-label={Q.copyLinkOf(contratanteName)}
              >
                {Q.copyLink}
              </CopyButton>
            </div>
          </div>
        )}
        <Button variant="secondary" className="min-h-11" onClick={() => router.refresh()}>
          Atualizar a página
        </Button>
      </div>
    );
  }

  if (step.kind === 'closed') {
    return (
      <div className="space-y-2">
        <Button
          className="min-h-11"
          pending={pending}
          pendingLabel={C.requestingCode}
          onClick={() => askCode(false)}
          data-testid="agency-sign-start"
        >
          {C.signAsAgency}
        </Button>
        {error !== null && (
          <Alert type="error" role="alert" live={false}>
            {error}
          </Alert>
        )}
      </div>
    );
  }

  const wait = Math.max(0, step.sent.resendInSeconds - Math.floor((now - step.sentAt) / 1000));
  const errorId = 'agency-code-erro';
  return (
    <form onSubmit={onConfirm} noValidate className="space-y-3" data-testid="agency-sign-form">
      <h3 className="text-base font-semibold">{C.signAgencyTitle}</h3>
      <p className="text-sm text-slate-700 dark:text-slate-200">{step.sent.message}</p>
      {notice !== null && (
        <Alert type="info" live={false}>
          {notice}
        </Alert>
      )}
      <OtpInput
        name="code"
        value={code}
        onChange={setCode}
        label="Código de 6 números"
        invalid={error !== null}
        describedBy={error !== null ? errorId : undefined}
        inputRef={codeRef}
      />
      {error !== null && (
        <p id={errorId} className="text-sm text-rose-700 dark:text-rose-400" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Button
          type="submit"
          className="min-h-11"
          pending={pending}
          pendingLabel={C.confirming}
          disabled={code.length !== OTP_LENGTH}
          focusableWhenDisabled
          data-testid="agency-sign-confirm"
        >
          {C.confirmSignature}
        </Button>
        <Button
          variant="secondary"
          className="min-h-11"
          disabled={wait > 0}
          focusableWhenDisabled
          onClick={() => askCode(true)}
        >
          {wait > 0 ? `Enviar outro código (em ${countdownLabel(wait)})` : 'Enviar outro código'}
        </Button>
      </div>
    </form>
  );
}
