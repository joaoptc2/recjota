'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useId, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { FieldError, fieldA11y, Label, Select, Textarea } from '@/components/ui/form';
import type { ActionResult } from '@/server/lib/action-result';
import type {
  AcceptanceDoneData,
  CodeSentData,
} from '@/server/modules/commercial/quote-accept-actions';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import {
  QUOTE_ACCEPT_FIELDS as F,
  QUOTE_SCREEN_MESSAGES as M,
  QUOTE_CONNECTION_MESSAGES,
  QUOTE_DECLINE_OPTIONS,
} from '@/shared/rules/commercial/quote-screens';
import { QuoteAcceptance, type QuoteAcceptanceProps } from './quote-acceptance';

type SimpleAction = (previous: null, formData: FormData) => Promise<ActionResult>;

type Panel = 'none' | 'accept' | 'change' | 'decline';

const TEXT_MAX = 2000;

/**
 * Respostas do cliente na página pública do orçamento (ESPEC-FASES-2-4, G.2.5 itens 3, 7 e 8;
 * passo C11a): o rodapé fixo com **Aceitar orçamento** (tinta) e "Pedir ajuste" e "Não vou
 * seguir" (o "Baixar PDF" fica no resumo do topo), e o painel de cada um, um por vez, depois do
 * documento. Abrir um painel leva a tela e o foco até ele; fechar devolve o foco ao botão que o
 * abriu. Recusar encerra (a página mostra o agradecimento); pedir ajuste mantém o orçamento aberto.
 */
export function PublicQuoteResponse({
  accept,
  decline,
  requestChange,
}: {
  accept: Omit<QuoteAcceptanceProps, 'onClose' | 'requestCode' | 'confirm'> & {
    requestCode: (previous: null, formData: FormData) => Promise<ActionResult<CodeSentData>>;
    confirm: (previous: null, formData: FormData) => Promise<ActionResult<AcceptanceDoneData>>;
  };
  decline: SimpleAction;
  requestChange: SimpleAction;
}) {
  const [panel, setPanel] = useState<Panel>('none');
  const [declined, setDeclined] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<Panel>('none');
  const footerButtons = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (panel !== 'none') {
      panelRef.current?.scrollIntoView({ block: 'start' });
    }
  }, [panel]);

  function open(next: Panel) {
    openerRef.current = next;
    setPanel(next);
  }

  function close() {
    const opener = openerRef.current;
    setPanel('none');
    window.requestAnimationFrame(() => footerButtons.current[opener]?.focus());
  }

  if (declined !== null) {
    return (
      <section className="card mt-6 p-5" data-testid="quote-declined" aria-live="polite">
        <Alert type="success" role="status">
          {declined}
        </Alert>
      </section>
    );
  }

  return (
    <>
      <div ref={panelRef} className="scroll-mt-4">
        {panel === 'accept' && (
          <section className="card mt-6 p-5 sm:p-6" data-testid="quote-accept-panel">
            <QuoteAcceptance {...accept} onClose={close} />
          </section>
        )}
        {panel === 'change' && (
          <section className="card mt-6 p-5 sm:p-6" data-testid="quote-change-panel">
            <TextResponseForm
              title={M.changeTitle}
              label={COMMERCIAL_MESSAGES.publicQuote.changeRequestPrompt}
              name={F.message}
              required
              submitLabel={M.changeSubmit}
              action={requestChange}
              onClose={close}
              onDone={() => undefined}
              testId="quote-change"
            />
          </section>
        )}
        {panel === 'decline' && (
          <section className="card mt-6 p-5 sm:p-6" data-testid="quote-decline-panel">
            <TextResponseForm
              title={M.declineTitle}
              label={M.declineNoteLabel}
              name={F.note}
              required={false}
              submitLabel={M.declineSubmit}
              action={decline}
              onClose={close}
              onDone={(message) => setDeclined(message)}
              withReason
              testId="quote-decline"
            />
          </section>
        )}
      </div>
      {panel === 'none' && (
        <nav
          aria-label={M.actionsLabel}
          className="sticky bottom-0 z-10 -mx-4 mt-6 border-t border-slate-200 bg-paper/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur dark:border-slate-800 dark:bg-slate-950/95"
          data-testid="quote-actions"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button
              ref={(element) => {
                footerButtons.current.accept = element;
              }}
              type="button"
              onClick={() => open('accept')}
              className="min-h-11 sm:min-w-56"
              data-testid="quote-accept"
            >
              {M.accept}
            </Button>
            <div className="flex gap-2">
              <Button
                ref={(element) => {
                  footerButtons.current.change = element;
                }}
                type="button"
                variant="secondary"
                onClick={() => open('change')}
                className="min-h-11 flex-1"
              >
                {M.change}
              </Button>
              <Button
                ref={(element) => {
                  footerButtons.current.decline = element;
                }}
                type="button"
                variant="secondary"
                onClick={() => open('decline')}
                className="min-h-11 flex-1"
              >
                {M.decline}
              </Button>
            </div>
          </div>
        </nav>
      )}
    </>
  );
}

/**
 * Formulário de texto do cliente (pedir ajuste, recusar com motivo, pedir versão atualizada):
 * contador de caracteres, erro junto do campo (com o foco), sem conexão com o aviso que não
 * afirma nada, e a mensagem de sucesso no lugar do formulário.
 */
export function TextResponseForm({
  title,
  label,
  name,
  required,
  submitLabel,
  action,
  onClose,
  onDone,
  withReason = false,
  testId,
  focusOnMount = true,
}: {
  title: string;
  label: string;
  name: string;
  required: boolean;
  submitLabel: string;
  action: SimpleAction;
  onClose?: () => void;
  onDone: (message: string) => void;
  withReason?: boolean;
  testId: string;
  /** O painel aberto por um botão leva o foco ao título; o formulário que já nasce na página, não. */
  focusOnMount?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState('');
  const [reason, setReason] = useState<string>(QUOTE_DECLINE_OPTIONS[0]?.value ?? 'outro');
  const [errors, setErrors] = useState<Record<string, readonly string[]>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const textId = `${baseId}-${name}`;
  const reasonId = `${baseId}-motivo`;
  const counterId = `${textId}-contador`;

  useEffect(() => {
    if (focusOnMount) {
      headingRef.current?.focus();
    }
  }, [focusOnMount]);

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

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await callActionSafely(
        () => action(null, formData),
        QUOTE_CONNECTION_MESSAGES,
      );
      if (result.ok) {
        setErrors({});
        setGeneral(null);
        setDone(result.message ?? '');
        onDone(result.message ?? '');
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
        className="space-y-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
        data-testid={`${testId}-done`}
      >
        <Alert type="success" role="status">
          {done}
        </Alert>
        {onClose !== undefined && (
          <Button type="button" variant="secondary" onClick={onClose} className="min-h-11">
            {M.cancel}
          </Button>
        )}
      </div>
    );
  }

  const left = TEXT_MAX - [...text].length;
  const fieldErrors = errors[name];
  return (
    <form
      ref={formRef}
      onSubmit={onSubmit}
      noValidate
      className="space-y-4"
      data-testid={`${testId}-form`}
    >
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold tracking-tight outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {title}
      </h2>
      {withReason && (
        <div>
          <Label htmlFor={reasonId}>{M.declineReasonLabel}</Label>
          <Select
            {...fieldA11y(reasonId, errors[F.reason])}
            name={F.reason}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            className="min-h-11"
          >
            {QUOTE_DECLINE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <FieldError id={reasonId} messages={errors[F.reason]} />
        </div>
      )}
      <div>
        <Label htmlFor={textId}>{label}</Label>
        <Textarea
          {...fieldA11y(textId, fieldErrors)}
          aria-describedby={fieldErrors === undefined ? counterId : `${counterId} ${textId}-erro`}
          name={name}
          required={required}
          rows={4}
          maxLength={TEXT_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <p id={counterId} className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
          {M.charactersLeft(Math.max(0, left))}
        </p>
        <FieldError id={textId} messages={fieldErrors} />
      </div>
      {general !== null && (
        <Alert type="error" live={false} role="alert">
          {general}
        </Alert>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {stale ? (
          <Button type="button" onClick={() => router.refresh()} className="min-h-11">
            {M.refresh}
          </Button>
        ) : (
          <Button type="submit" pending={pending} className="min-h-11">
            {submitLabel}
          </Button>
        )}
        {onClose !== undefined && (
          <Button type="button" variant="secondary" onClick={onClose} className="min-h-11">
            {M.cancel}
          </Button>
        )}
      </div>
    </form>
  );
}
