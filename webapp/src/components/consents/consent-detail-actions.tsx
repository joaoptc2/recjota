'use client';

import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState, useTransition } from 'react';
import { type ConsentFormState, excluirAutorizacao } from '@/app/_actions/consents';
import { useFallbackActionState } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import { Field, fieldA11y, Input } from '@/components/ui/form';
import { ACTION_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { CONSENT_MESSAGES } from '@/shared/rules/consents';
import { TermFileField, uploadConsentTerm } from './term-file-field';

/**
 * Anexar ou trocar o termo assinado no detalhe da autorização (ESPEC-FASE-5, C.5): o arquivo sobe
 * pela porta de anexos, sem o nome original; o retorno vai para o aviso do topo e a tela relê.
 */
export function ConsentFileUpload({ uploadUrl, hasFile }: { uploadUrl: string; hasFile: boolean }) {
  const router = useRouter();
  const show = usePageFeedback();
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function send() {
    if (file === null) {
      setProblem(CONSENT_MESSAGES.fileRequired);
      return;
    }
    if (problem !== null) {
      return;
    }
    startTransition(async () => {
      const result = await uploadConsentTerm(uploadUrl, file);
      if (result.ok) {
        setFile(null);
        show({ ok: true, message: hasFile ? CONSENT_MESSAGES.fileReplaced : result.message });
        router.refresh();
      } else {
        setProblem(result.message);
      }
    });
  }

  return (
    <div className="space-y-3" data-testid="consent-upload">
      <TermFileField
        label={hasFile ? 'Trocar o termo assinado' : 'Anexar o termo assinado'}
        file={file}
        errors={problem === null ? undefined : [problem]}
        disabled={pending}
        onChange={(chosen, chosenProblem) => {
          setFile(chosen);
          setProblem(chosenProblem);
        }}
      />
      <Button
        type="button"
        variant={hasFile ? 'secondary' : 'primary'}
        className="min-h-11"
        pending={pending}
        pendingLabel="Enviando o termo…"
        onClick={send}
      >
        {hasFile ? 'Trocar termo' : 'Enviar termo'}
      </Button>
    </div>
  );
}

/**
 * "Excluir autorização" (ESPEC-FASE-5, C.5): digitar "excluir" para confirmar. O termo e o arquivo
 * saem de vez; no sucesso a tela vai para a lista com o aviso.
 */
export function ConsentDeleteButton({ consentUlid }: { consentUlid: string }) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [state, dispatch, pending] = useFallbackActionState<ConsentFormState, FormData>(
    excluirAutorizacao,
    null,
    ACTION_CONNECTION_MESSAGES,
  );
  const failure = state !== null && !state.ok ? state : null;
  const fieldErrors = failure?.errors.confirmation;

  return (
    <DialogRoot open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <DialogTrigger asChild>
        <Button variant="ghost" className="min-h-11 gap-1.5 text-rose-700 dark:text-rose-300">
          <Trash2 aria-hidden="true" size={16} strokeWidth={1.7} />
          Excluir autorização
        </Button>
      </DialogTrigger>
      <DialogContent title="Excluir esta autorização?" description={CONSENT_MESSAGES.deleteHint}>
        <form action={dispatch} className="mt-4 space-y-3" noValidate>
          <input type="hidden" name="consentUlid" value={consentUlid} />
          {failure !== null && fieldErrors === undefined && (
            <Alert type="error">{failure.message}</Alert>
          )}
          <Field
            id={`${ids}-confirmation`}
            label='Digite "excluir" para confirmar'
            errors={fieldErrors}
          >
            <Input
              {...fieldA11y(`${ids}-confirmation`, fieldErrors)}
              name="confirmation"
              autoComplete="off"
              autoCapitalize="none"
              className="w-full"
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="secondary"
              className="min-h-11"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Voltar
            </Button>
            <Button
              type="submit"
              variant="danger"
              className="min-h-11"
              pending={pending}
              pendingLabel="Excluindo…"
            >
              Excluir de vez
            </Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
