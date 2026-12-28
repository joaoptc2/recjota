'use client';

import NextLink from 'next/link';
import { type ChangeEvent, Fragment, useEffect, useRef, useState, useTransition } from 'react';
import {
  type GalleryFormState,
  previaTempoDeGuarda,
  salvarTempoDeGuarda,
} from '@/app/_actions/galleries';
import { FormAlerts, fieldErrors } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  callActionSafely,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Checkbox, Field, FieldError, fieldA11y, Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { GALLERY_LIMITS, GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { GALLERY_ACTION_FIELDS as A } from '@/shared/schemas/galleries';
import { ActionForm } from './action-form';

/** O que a tela recebe de `loadRetentionSettings` (só textos e números; nada técnico). */
export interface RetentionSettingsProps {
  /** "Salvar vencimento" (Server Action passada pela página, como a da marca d'água). */
  extrasAction: (state: GalleryFormState, formData: FormData) => Promise<GalleryFormState>;
  rawMonths: number | null;
  deliveredMonths: number | null;
  dueDays: number;
  canEditRetention: boolean;
  canEditExtras: boolean;
  upcoming: readonly {
    galleryUlid: string;
    title: string;
    clientName: string;
    purgeLabel: string;
    href: string;
  }[];
}

const UNTIL_DELETED = 'ate-excluir';

const MONTH_OPTIONS = [
  { value: UNTIL_DELETED, label: 'Até eu excluir' },
  ...GALLERY_LIMITS.retentionMonthsOptions.map((months) => ({
    value: String(months),
    label: `${months} meses`,
  })),
];

function optionOf(months: number | null): string {
  return months === null ? UNTIL_DELETED : String(months);
}

/**
 * Configurações › Galerias (ESPEC-FASE-5, G.5): "Pacotes de fotos ficam em Comercial › Catálogo.",
 * **Fotos extras** (vencimento da cobrança, que vai para Financeiro › A receber), **Tempo de
 * guarda** (as duas regras, a prévia com a contagem, a caixa e **Salvar tempo de guarda**; só para
 * leitura sem `galleries.purge`) e a lista "Apagam nos próximos 30 dias".
 */
export function GalleryRetentionSettings(props: RetentionSettingsProps) {
  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="settings-retention">
      <p className="text-sm text-slate-700 dark:text-slate-200">
        {GALLERY_MESSAGES.packagesInCatalog}
      </p>

      <div className="flex min-w-0 flex-col gap-2" data-testid="settings-extras-billing">
        <h3 className="text-sm font-semibold">Fotos extras</h3>
        {props.canEditExtras ? (
          <ActionForm
            action={props.extrasAction}
            idPrefix="extras"
            submitLabel="Salvar vencimento"
            pendingLabel="Salvando…"
            fields={[
              {
                name: A.dueDays,
                label: 'Vencimento da cobrança (dias depois da escolha)',
                kind: 'number',
                required: true,
                defaultValue: String(props.dueDays),
                hint: 'A cobrança vai para Financeiro › A receber.',
              },
            ]}
          />
        ) : (
          <p className="text-sm text-slate-700 dark:text-slate-200">
            Vencimento da cobrança: {props.dueDays} dias depois da escolha. A cobrança vai para
            Financeiro › A receber.
          </p>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-2" data-testid="settings-retention-rule">
        <h3 className="text-sm font-semibold">Tempo de guarda</h3>
        {props.rawMonths === null && props.deliveredMonths === null && (
          <p className="text-sm text-slate-700 dark:text-slate-200">
            {GALLERY_MESSAGES.retentionDefault}
          </p>
        )}
        {props.canEditRetention ? (
          <RetentionForm rawMonths={props.rawMonths} deliveredMonths={props.deliveredMonths} />
        ) : (
          <ReadOnlyRule rawMonths={props.rawMonths} deliveredMonths={props.deliveredMonths} />
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-2" data-testid="settings-upcoming-purges">
        <h3 className="text-sm font-semibold">Apagam nos próximos 30 dias</h3>
        {props.upcoming.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {GALLERY_MESSAGES.upcomingPurgesEmpty}
          </p>
        ) : (
          <ul className="flex min-w-0 flex-col divide-y divide-slate-200 dark:divide-slate-800">
            {props.upcoming.map((row) => (
              <li
                key={row.galleryUlid}
                className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-sm"
              >
                <NextLink
                  href={row.href}
                  className="min-w-0 font-medium text-slate-900 underline-offset-2 [overflow-wrap:anywhere] hover:underline dark:text-slate-100"
                >
                  {row.title}
                </NextLink>
                <span className="text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                  {row.clientName} · apaga em {row.purgeLabel}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ReadOnlyRule({
  rawMonths,
  deliveredMonths,
}: {
  rawMonths: number | null;
  deliveredMonths: number | null;
}) {
  const label = (months: number | null) =>
    MONTH_OPTIONS.find((option) => option.value === optionOf(months))?.label ?? 'Até eu excluir';
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm text-slate-700 dark:text-slate-200">
      <p>Fotos que não foram entregues (brutos e não escolhidas): {label(rawMonths)}</p>
      <p>Fotos entregues ao cliente: {label(deliveredMonths)}</p>
      <p className="text-slate-600 dark:text-slate-300">{GALLERY_MESSAGES.retentionReadOnly}</p>
    </div>
  );
}

type State = GalleryFormState;

/**
 * As duas regras, a prévia (lida no servidor a cada troca; a contagem vai junto no envio e o
 * servidor confere de novo: lista mudada → 409 "A lista mudou…"), a caixa "Entendi que as fotos
 * apagadas não voltam." e **Salvar tempo de guarda**. Sem JavaScript, o envio funciona e o servidor
 * pede a conferência.
 */
const RetentionForm = withActionConnection(function RetentionForm({
  rawMonths,
  deliveredMonths,
  connection,
}: {
  rawMonths: number | null;
  deliveredMonths: number | null;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(connection, salvarTempoDeGuarda, null, {
    messages: FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction } = connected;
  const show = usePageFeedback();
  const handled = useRef<State>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [preview, setPreview] = useState<{ message: string; count: number | null } | null>(null);
  const [previewing, startPreview] = useTransition();

  useEffect(() => {
    if (state === null || state === handled.current) {
      return;
    }
    handled.current = state;
    if (state.ok && state.message) {
      show({ ok: true, message: state.message });
      setPreview(null);
    }
  }, [state, show]);

  function refreshPreview(_event?: ChangeEvent<HTMLSelectElement>) {
    const form = formRef.current;
    if (form === null) {
      return;
    }
    const body = new FormData(form);
    startPreview(async () => {
      const result = await callActionSafely(() => previaTempoDeGuarda(body));
      if (result.ok) {
        setPreview({ message: result.message ?? '', count: result.data?.confirmCount ?? null });
      } else {
        setPreview({ message: result.message, count: null });
      }
    });
  }

  const ackErrors = fieldErrors(state, A.acknowledge);
  // O React limpa os campos do formulário depois da ação: na recusa, eles voltam com o que foi
  // enviado (como no ActionForm); no sucesso, com a regra salva.
  const failedValues = state !== null && !state.ok ? state.values : undefined;
  const sent = failedValues ?? connected.draft ?? undefined;
  const rawValue = sent?.[A.rawMonths] ?? optionOf(rawMonths);
  const deliveredValue = sent?.[A.deliveredMonths] ?? optionOf(deliveredMonths);
  const formKey = JSON.stringify([sent ?? state?.ok ?? 0, rawMonths, deliveredMonths]);
  const rawId = 'guarda-brutos';
  const deliveredId = 'guarda-entregues';
  const ackId = 'guarda-entendi';

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={connected.onSubmit}
      className="grid min-w-0 grid-cols-1 gap-3"
      noValidate
      data-testid="retention-form"
    >
      <FormAlerts
        state={state !== null && !state.ok ? state : null}
        fields={[A.rawMonths, A.deliveredMonths, A.acknowledge]}
        className=""
      />
      <Fragment key={formKey}>
        <Field
          id={rawId}
          label="Fotos que não foram entregues (brutos e não escolhidas)"
          errors={fieldErrors(state, A.rawMonths)}
        >
          <Select
            name={A.rawMonths}
            defaultValue={rawValue}
            onChange={refreshPreview}
            className="w-full"
            {...fieldA11y(rawId, fieldErrors(state, A.rawMonths))}
          >
            {MONTH_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id={deliveredId}
          label="Fotos entregues ao cliente"
          errors={fieldErrors(state, A.deliveredMonths)}
          hint="Os prazos contam a partir do encerramento da galeria. Nunca sai foto usada em post."
        >
          <Select
            name={A.deliveredMonths}
            defaultValue={deliveredValue}
            onChange={refreshPreview}
            className="w-full"
            {...fieldA11y(deliveredId, fieldErrors(state, A.deliveredMonths))}
          >
            {MONTH_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
      </Fragment>
      <input type="hidden" name={A.confirmCount} value={preview?.count ?? ''} />
      <p
        role="status"
        aria-live="polite"
        className="min-h-5 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200"
        data-testid="retention-preview"
      >
        {previewing ? 'Conferindo as galerias encerradas…' : (preview?.message ?? '')}
      </p>
      <div>
        <Checkbox
          name={A.acknowledge}
          label={GALLERY_MESSAGES.retentionAcknowledge}
          {...fieldA11y(ackId, ackErrors)}
        />
        <FieldError id={ackId} messages={ackErrors} />
      </div>
      {connected.lostAlert}
      <div className="flex flex-wrap gap-2">
        <SubmitButton variant="primary" pendingLabel="Salvando…">
          Salvar tempo de guarda
        </SubmitButton>
      </div>
    </form>
  );
});
