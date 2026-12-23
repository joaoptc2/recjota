'use client';

import NextLink from 'next/link';
import { type FormEvent, useState, useTransition } from 'react';
import {
  cobrarNoWhatsApp,
  copiarLinkDeCobranca,
  copiarPixDaCobranca,
  enviarCobrancaPorEmail,
  pausarLembretes,
  registrarContato,
  retomarLembretes,
  revogarLinksDeCobranca,
} from '@/app/_actions/finance';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { CopyButton, type CopyResolution } from '@/components/ui/copy-button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import { Field, fieldA11y, Input, Textarea } from '@/components/ui/form';
import { WhatsAppButton, type WhatsAppResolution } from '@/components/ui/whatsapp-button';
import type { ActionResult } from '@/server/lib/action-result';
import { FINANCE_SCREEN_ROUTES, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { FINANCE_MESSAGES } from '@/shared/finance-view';
import { ACTION_CONNECTION_MESSAGES } from '@/shared/rules/connection';

/**
 * Folha **Cobrar** (ESPEC-FASES-2-4, H.7): folha inferior no celular, diálogo no desktop (o
 * `DialogContent` do painel já faz as duas). **Cobrar no WhatsApp** (link novo no texto pronto),
 * **Copiar código Pix para colar no WhatsApp** (separado), **Enviar por e-mail**, **Copiar link**,
 * **Registrar contato**, **Pausar lembretes** (até uma data ou sem prazo), **Retomar lembretes** e
 * **Revogar links**. O link e o código Pix só existem no retorno da ação (nunca no HTML). Sem
 * contato de cobrança, o aviso com **Editar contato de cobrança**. O foco volta ao botão que abriu.
 */

type Outcome = { tone: 'success' | 'error'; message: string } | null;

function resultOutcome(result: ActionResult<unknown>): Outcome {
  if (result.ok) {
    return result.message === undefined || result.message === ''
      ? null
      : { tone: 'success', message: result.message };
  }
  return { tone: 'error', message: result.message };
}

export function ChargeSheet({
  entryUlid,
  clientUlid,
  description,
  balanceText,
  hasChargeContact,
  hasChargeEmail,
  remindersPaused,
  canEditContact,
  label = T.collect,
}: {
  entryUlid: string;
  clientUlid: string | null;
  description: string;
  balanceText: string;
  /** `undefined` (lista): o servidor avisa ao tentar; `false`: o aviso aparece na folha. */
  hasChargeContact?: boolean;
  hasChargeEmail?: boolean;
  remindersPaused: boolean;
  canEditContact: boolean;
  label?: string;
}) {
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [errors, setErrors] = useState<Record<string, readonly string[]>>({});
  const [pending, startTransition] = useTransition();
  const [noteKey, setNoteKey] = useState(0);

  function runAction(work: () => Promise<ActionResult<unknown>>) {
    if (pending) return;
    startTransition(async () => {
      const result = await work();
      setErrors(result.ok ? {} : result.errors);
      setOutcome(resultOutcome(result));
      if (result.ok) setNoteKey((key) => key + 1);
    });
  }

  async function resolveWhatsApp(): Promise<WhatsAppResolution> {
    const result = await callActionSafely(
      () => cobrarNoWhatsApp(entryUlid),
      ACTION_CONNECTION_MESSAGES,
    );
    if (!result.ok) return { ok: false, message: result.message };
    return { ok: true, href: result.data?.whatsAppUrl ?? '' };
  }

  async function resolvePix(): Promise<CopyResolution> {
    const result = await callActionSafely(
      () => copiarPixDaCobranca(entryUlid),
      ACTION_CONNECTION_MESSAGES,
    );
    if (!result.ok) return { ok: false, message: result.message };
    return { ok: true, text: result.data?.brcode ?? '', message: result.message };
  }

  async function resolveLink(): Promise<CopyResolution> {
    const result = await callActionSafely(
      () => copiarLinkDeCobranca(entryUlid),
      ACTION_CONNECTION_MESSAGES,
    );
    if (!result.ok) return { ok: false, message: result.message };
    return { ok: true, text: result.data?.url ?? '', message: T.chargeLinkCopied };
  }

  function onNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    runAction(() => callActionSafely(() => registrarContato(entryUlid, formData)));
  }

  function onPause(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    runAction(() => callActionSafely(() => pausarLembretes(entryUlid, formData)));
  }

  const id = `cobrar-${entryUlid}`;
  return (
    <DialogRoot
      onOpenChange={(open) => {
        if (!open) {
          setOutcome(null);
          setErrors({});
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" className="min-h-11 px-3 text-sm" data-testid="charge-open">
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent
        title={T.chargeTitle}
        description={T.chargeDescription(description, balanceText)}
      >
        <div className="mt-4 space-y-4" data-testid="charge-sheet">
          {hasChargeContact === false && (
            <Alert type="info" live={false}>
              <p>{FINANCE_MESSAGES.noChargeContact}</p>
              {canEditContact && clientUlid !== null && (
                <NextLink
                  href={FINANCE_SCREEN_ROUTES.clientFinance(clientUlid)}
                  prefetch={false}
                  className="mt-1 inline-block font-medium underline underline-offset-2"
                >
                  {T.editChargeContact}
                </NextLink>
              )}
            </Alert>
          )}
          <div className="flex flex-col gap-2">
            <WhatsAppButton
              resolveHref={resolveWhatsApp}
              className="min-h-11 w-full justify-center text-sm"
              testId="charge-whatsapp"
            >
              {T.chargeWhatsApp}
            </WhatsAppButton>
            <CopyButton
              resolveText={resolvePix}
              className="min-h-11 w-full justify-center text-sm"
              testId="charge-pix"
              fallbackLabel="Código Pix"
            >
              {T.chargePix}
            </CopyButton>
            <Button
              variant="secondary"
              className="min-h-11 w-full text-sm"
              pending={pending}
              pendingLabel="Enviando…"
              disabled={hasChargeEmail === false}
              onClick={() =>
                runAction(() => callActionSafely(() => enviarCobrancaPorEmail(entryUlid)))
              }
              data-testid="charge-email"
            >
              {T.chargeEmail}
            </Button>
            <CopyButton
              resolveText={resolveLink}
              className="min-h-11 w-full justify-center text-sm"
              testId="charge-link"
              fallbackLabel="Link de cobrança"
            >
              {T.chargeCopyLink}
            </CopyButton>
          </div>

          <div aria-live="polite" data-testid="charge-outcome">
            {outcome !== null && (
              <Alert type={outcome.tone === 'success' ? 'success' : 'error'} live={false}>
                {outcome.message}
              </Alert>
            )}
          </div>

          <form
            key={noteKey}
            onSubmit={onNote}
            noValidate
            className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-700"
          >
            <Field id={`${id}-note`} label={T.recordContactField} errors={errors.message}>
              <Textarea
                {...fieldA11y(`${id}-note`, errors.message)}
                name="message"
                rows={2}
                maxLength={1000}
                className="w-full"
              />
            </Field>
            <Button
              type="submit"
              variant="secondary"
              className="min-h-11 text-sm"
              pending={pending}
            >
              {T.recordContact}
            </Button>
          </form>

          <form
            onSubmit={onPause}
            noValidate
            className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-700"
          >
            <Field id={`${id}-until`} label={T.pauseUntilField} errors={errors.until}>
              <Input
                {...fieldA11y(`${id}-until`, errors.until)}
                name="until"
                type="date"
                className="w-full"
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                variant="secondary"
                className="min-h-11 text-sm"
                pending={pending}
              >
                {T.pauseReminders}
              </Button>
              {remindersPaused && (
                <Button
                  variant="ghost"
                  className="min-h-11 text-sm"
                  onClick={() =>
                    runAction(() => callActionSafely(() => retomarLembretes(entryUlid)))
                  }
                >
                  {T.resumeReminders}
                </Button>
              )}
            </div>
          </form>

          <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
            <ConfirmButton
              title={T.revokeConfirm}
              confirmLabel={T.revokeLinks}
              cancelLabel="Voltar"
              variant="ghost"
              confirmVariant="danger"
              className="min-h-11 px-3 text-sm"
              onConfirm={async () => {
                const result = await callActionSafely(() => revogarLinksDeCobranca(entryUlid));
                setOutcome(resultOutcome(result));
              }}
            >
              {T.revokeLinks}
            </ConfirmButton>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
