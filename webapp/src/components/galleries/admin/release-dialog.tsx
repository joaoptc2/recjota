'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { GalleryFormState } from '@/app/_actions/galleries';
import { FormAlerts, fieldErrors } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { DialogClose, DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { GALLERY_LIMITS, GALLERY_MESSAGES, releaseCheck } from '@/shared/rules/galleries';
import { GALLERY_ACTION_FIELDS as A, type ReleaseScope } from '@/shared/schemas/galleries';

type State = GalleryFormState;

export interface ReleaseItemOption {
  ulid: string;
  number: number;
  filename: string;
  selected: boolean;
}

export interface ReleaseFacts {
  /** Modo "Seleção e entrega" (sem escolha, só "Todas" e "Escolher quais"). */
  hasSelection: boolean;
  selectedCount: number;
  totalCount: number;
  releasedCount: number;
  selectedUnreleased: number;
  allUnreleased: number;
  includedCount: number | null;
  extrasPaid: boolean;
  unpaidExtras: number;
  lastSubmissionUlid: string | null;
  releaseVersion: number;
  /** As fotos ainda não liberadas (para "Escolher quais liberar"). */
  unreleased: readonly ReleaseItemOption[];
}

/**
 * **Liberar download** (F.2.1-H): (•) "As escolhidas (27)"; ( ) "Todas as fotos da galeria (300)";
 * ( ) "Escolher quais liberar". Quando a liberação passa do pacote com extras não pagas
 * (`releaseCheck`, a mesma regra do caso de uso), aparece "2 fotos extras ainda não foram
 * marcadas como pagas." com **Marcar extras como pagas e liberar**, **Liberar sem pagamento**
 * (pede o motivo, registrado) e **Cancelar**. A versão da liberação vai junto: se outra pessoa
 * liberou enquanto o diálogo estava aberto, a recusa pede para conferir de novo.
 */
export function ReleaseDialog({
  action,
  facts,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  facts: ReleaseFacts;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DialogRoot open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="primary" disabled={facts.allUnreleased === 0}>
          Liberar download
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Liberar download"
        description="As fotos liberadas ficam disponíveis em alta para baixar, pelo link de cada pessoa e no portal."
        className="sm:max-w-lg"
      >
        <div className="mt-4">
          <ReleaseForm action={action} facts={facts} onDone={() => setOpen(false)} />
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

const ReleaseForm = withActionConnection(function ReleaseForm({
  action,
  facts,
  onDone,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  facts: ReleaseFacts;
  onDone: () => void;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(connection, action, null, {
    messages: FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction } = connected;
  const show = usePageFeedback();
  const handled = useRef<State>(null);
  const prefix = useId();
  const [scope, setScope] = useState<ReleaseScope>(
    facts.hasSelection && facts.selectedUnreleased > 0 ? 'selection' : 'all',
  );
  const [chosen, setChosen] = useState<string[]>([]);

  useEffect(() => {
    if (state === null || state === handled.current) {
      return;
    }
    handled.current = state;
    if (state.ok) {
      show(state);
      onDone();
    }
  }, [state, show, onDone]);

  const toRelease =
    scope === 'selection'
      ? facts.selectedUnreleased
      : scope === 'all'
        ? facts.allUnreleased
        : chosen.length;
  const check = releaseCheck({
    included: facts.includedCount,
    alreadyReleased: facts.releasedCount,
    toRelease,
    extrasPaid: facts.extrasPaid,
  });
  const reasonErrors = fieldErrors(state, A.unpaidReason) ?? [];
  const itemErrors = fieldErrors(state, A.itemUlids) ?? [];
  const reasonId = `${prefix}-reason`;

  return (
    <form
      action={formAction}
      onSubmit={connected.onSubmit}
      className="flex min-w-0 flex-col gap-4"
      noValidate
      data-testid="release-form"
    >
      <FormAlerts
        state={state !== null && !state.ok ? state : null}
        fields={[A.unpaidReason, A.itemUlids, A.scope]}
        className=""
      />
      <input type="hidden" name={A.expectedReleaseVersion} value={facts.releaseVersion} />
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="label">O que liberar</legend>
        {facts.hasSelection && (
          <ScopeOption
            value="selection"
            current={scope}
            onChange={setScope}
            label={`As escolhidas (${facts.selectedCount})`}
            disabled={facts.selectedUnreleased === 0}
          />
        )}
        <ScopeOption
          value="all"
          current={scope}
          onChange={setScope}
          label={`Todas as fotos da galeria (${facts.totalCount})`}
        />
        <ScopeOption
          value="items"
          current={scope}
          onChange={setScope}
          label="Escolher quais liberar"
        />
        {facts.releasedCount > 0 && (
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {facts.releasedCount === 1
              ? '1 foto já está liberada e continua.'
              : `${facts.releasedCount} fotos já estão liberadas e continuam.`}
          </p>
        )}
      </fieldset>

      {scope === 'items' && (
        <fieldset className="flex min-w-0 flex-col gap-1">
          <legend className="label">Fotos a liberar</legend>
          <div className="max-h-60 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-slate-700">
            {facts.unreleased.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Todas as fotos já estão liberadas.
              </p>
            ) : (
              facts.unreleased.map((item) => (
                <label key={item.ulid} className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name={A.itemUlids}
                    value={item.ulid}
                    className="size-4 shrink-0"
                    checked={chosen.includes(item.ulid)}
                    onChange={(event) =>
                      setChosen((current) =>
                        event.target.checked
                          ? current.length >= GALLERY_LIMITS.batchMax
                            ? current
                            : [...current, item.ulid]
                          : current.filter((ulid) => ulid !== item.ulid),
                      )
                    }
                  />
                  <span className="font-mono text-xs tabular-nums">{item.number}</span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">{item.filename}</span>
                  {item.selected && (
                    <span className="text-xs text-slate-600 dark:text-slate-300">· escolhida</span>
                  )}
                </label>
              ))
            )}
          </div>
          {itemErrors.length > 0 && (
            <p className="text-sm text-rose-700 dark:text-rose-300">{itemErrors[0]}</p>
          )}
        </fieldset>
      )}

      <p className="font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
        {toRelease === 1 ? '1 FOTO A LIBERAR' : `${toRelease} FOTOS A LIBERAR`}
      </p>

      {check.kind === 'needs_reason' && (
        <div
          className="flex min-w-0 flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
          data-testid="release-unpaid"
        >
          <p className="font-medium">{GALLERY_MESSAGES.extrasUnpaid(check.extraCount)}</p>
          {facts.lastSubmissionUlid !== null && facts.unpaidExtras > 0 && (
            <div>
              <SubmitButton
                variant="primary"
                name={A.markPaid}
                value={facts.lastSubmissionUlid}
                pendingLabel="Liberando…"
              >
                Marcar extras como pagas e liberar
              </SubmitButton>
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={reasonId} className="label">
              Motivo para liberar sem pagamento (fica registrado)
            </label>
            <Textarea
              id={reasonId}
              name={A.unpaidReason}
              rows={2}
              maxLength={300}
              aria-invalid={reasonErrors.length > 0 || undefined}
              aria-describedby={reasonErrors.length > 0 ? `${reasonId}-error` : undefined}
            />
            {reasonErrors.length > 0 && (
              <p id={`${reasonId}-error`} className="text-sm text-rose-700 dark:text-rose-300">
                {reasonErrors[0]}
              </p>
            )}
          </div>
        </div>
      )}

      <input type="hidden" name={A.scope} value={scope} />
      {connected.lostAlert}
      <div className="flex flex-wrap justify-end gap-2">
        <DialogClose asChild>
          <Button variant="ghost">Cancelar</Button>
        </DialogClose>
        <SubmitButton
          variant={check.kind === 'needs_reason' ? 'secondary' : 'primary'}
          pendingLabel="Liberando…"
          disabled={toRelease === 0}
        >
          {check.kind === 'needs_reason' ? 'Liberar sem pagamento' : 'Liberar download'}
        </SubmitButton>
      </div>
    </form>
  );
});

function ScopeOption({
  value,
  current,
  onChange,
  label,
  disabled = false,
}: {
  value: ReleaseScope;
  current: ReleaseScope;
  onChange: (value: ReleaseScope) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input
        type="radio"
        name={`${A.scope}-choice`}
        value={value}
        className="size-4 shrink-0"
        checked={current === value}
        disabled={disabled}
        onChange={() => onChange(value)}
      />
      {label}
    </label>
  );
}
