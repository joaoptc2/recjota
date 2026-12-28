'use client';

import { Fragment, useEffect, useId, useRef, useState } from 'react';
import type { GalleryFormState } from '@/app/_actions/galleries';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { CopyButton } from '@/components/ui/copy-button';
import { Field, fieldA11y, Input } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import { GalleryReviewerRole } from '@/shared/enums/gallery-reviewer-role';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { GALLERY_LIMITS, GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { GALLERY_ACTION_FIELDS as A } from '@/shared/schemas/galleries';

type State = GalleryFormState<{ url: string | null; reviewerUlid: string }>;

const FIELDS = [A.name, A.email, A.phone, A.role] as const;

const ROLE_LABELS: Record<GalleryReviewerRole, string> = {
  decider: 'Decide e envia a escolha',
  reviewer: 'Só sugere e comenta',
};

/**
 * "Adicionar pessoa" (F.2.1-D): Nome, E-mail (opcional), WhatsApp (opcional) e Papel, com a ajuda
 * "Um link por pessoa: assim a gente sabe quem escolheu o quê." Com a galeria publicada, o link da
 * pessoa nova aparece uma vez, para copiar na hora (depois, só pelo "Copiar link"). Na recusa, os
 * campos voltam com o que foi digitado e o erro fica embaixo do campo.
 */
export const ReviewerForm = withActionConnection(function ReviewerForm({
  action,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(connection, action, null, {
    messages: FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction, draft } = connected;
  const show = usePageFeedback();
  const handled = useRef<State>(null);
  const [issued, setIssued] = useState<{ url: string; name: string } | null>(null);
  const prefix = useId();
  const nameRef = useRef('');

  useEffect(() => {
    if (state === null || state === handled.current) {
      return;
    }
    handled.current = state;
    if (state.ok) {
      show(state);
      const url = state.data?.url ?? null;
      setIssued(url === null ? null : { url, name: nameRef.current });
    }
  }, [state, show]);

  const formKey = JSON.stringify(state !== null && !state.ok ? state.values : (state?.ok ?? 0));
  const value = (name: string, fallback = '') =>
    fieldValue(state, name) ?? draft?.[name] ?? fallback;
  const id = (name: string) => `${prefix}-${name}`;
  const roleErrors = fieldErrors(state, A.role) ?? [];

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <form
        action={formAction}
        onSubmit={(event) => {
          nameRef.current = String(new FormData(event.currentTarget).get(A.name) ?? '');
          connected.onSubmit?.(event);
        }}
        className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2"
        noValidate
        data-testid="reviewer-form"
      >
        <p className="text-sm text-slate-600 sm:col-span-2 dark:text-slate-300">
          {GALLERY_MESSAGES.reviewerHelp}
        </p>
        <FormAlerts
          state={state !== null && !state.ok ? state : null}
          fields={[...FIELDS]}
          className="sm:col-span-2"
        />
        <Fragment key={formKey}>
          <Field id={id(A.name)} label="Nome" errors={fieldErrors(state, A.name)}>
            <Input
              {...fieldA11y(id(A.name), fieldErrors(state, A.name))}
              name={A.name}
              aria-required="true"
              maxLength={GALLERY_LIMITS.reviewerNameMax}
              autoComplete="off"
              defaultValue={value(A.name)}
            />
          </Field>
          <Field
            id={id(A.email)}
            label="E-mail (opcional)"
            errors={fieldErrors(state, A.email)}
            hint="Com e-mail, dá para mandar o link por e-mail."
          >
            <Input
              {...fieldA11y(id(A.email), fieldErrors(state, A.email))}
              name={A.email}
              type="email"
              inputMode="email"
              maxLength={255}
              autoComplete="off"
              defaultValue={value(A.email)}
            />
          </Field>
          <Field
            id={id(A.phone)}
            label="WhatsApp (opcional)"
            errors={fieldErrors(state, A.phone)}
            hint="Com DDD, como (81) 99999-0000."
          >
            <Input
              {...fieldA11y(id(A.phone), fieldErrors(state, A.phone))}
              name={A.phone}
              type="tel"
              inputMode="tel"
              maxLength={20}
              autoComplete="off"
              defaultValue={value(A.phone)}
            />
          </Field>
          <fieldset
            className="min-w-0"
            aria-describedby={roleErrors.length > 0 ? id(`${A.role}-error`) : undefined}
          >
            <legend className="label">Papel</legend>
            <div className="mt-1 flex flex-col gap-2">
              {GalleryReviewerRole.values.map((role) => (
                <label key={role} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name={A.role}
                    value={role}
                    className="size-4"
                    defaultChecked={value(A.role, GalleryReviewerRole.Decider) === role}
                  />
                  {ROLE_LABELS[role]}
                </label>
              ))}
            </div>
            {roleErrors.length > 0 && (
              <p
                id={id(`${A.role}-error`)}
                className="mt-1 text-sm text-rose-700 dark:text-rose-300"
              >
                {roleErrors[0]}
              </p>
            )}
          </fieldset>
        </Fragment>
        {connected.lostAlert}
        <div className="sm:col-span-2">
          <SubmitButton variant="primary" pendingLabel="Salvando…">
            Adicionar pessoa
          </SubmitButton>
        </div>
      </form>
      {issued !== null && (
        <div
          className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/60"
          data-testid="issued-gallery-link"
        >
          <p className="font-medium">Link de {issued.name} (aparece só agora):</p>
          <p className="mt-1 font-mono text-xs break-all">{issued.url}</p>
          <div className="mt-2">
            <CopyButton text={issued.url} aria-label={`Copiar o link de ${issued.name}`}>
              Copiar link
            </CopyButton>
          </div>
        </div>
      )}
    </div>
  );
});
