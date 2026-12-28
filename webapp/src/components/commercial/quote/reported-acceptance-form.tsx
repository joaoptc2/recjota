'use client';

import { type FormEvent, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { focusFirstInvalidField } from '@/components/feedback/field-error-focus';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { BrDocumentInput } from '@/components/ui/br-document-input';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import { Field, fieldA11y, Input, Select, Textarea } from '@/components/ui/form';
import type { ActionResult } from '@/server/lib/action-result';
import { ReportedAcceptanceChannel } from '@/shared/enums/reported-acceptance-channel';
import { QUOTE_DETAIL_MESSAGES as M } from '@/shared/rules/commercial/agency-screens';
import { QUOTE_CONNECTION_MESSAGES } from '@/shared/rules/commercial/quote-screens';

const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';

/**
 * "Registrar aceite informado" (ESPEC-FASES-2-4, G.2.2 item 4 e G.5.4; passo C10b): quem aceitou
 * (nome, CPF ou CNPJ, cargo), quando (horário de Recife), por onde, uma observação e o print ou
 * PDF da conversa. O anexo sobe primeiro por `/api/anexos/enviar` (o arquivo não passa pela
 * Server Action); depois a Server Action registra o aceite com o `uploadUlid`. Fica marcado no
 * documento como prova mais fraca. Erro de campo vai para o campo.
 */
export function ReportedAcceptanceForm({
  uploadUrl,
  register,
}: {
  uploadUrl: string;
  register: (formData: FormData) => Promise<ActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Record<string, readonly string[]>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [stage, setStage] = useState<'idle' | 'uploading' | 'saving'>('idle');
  const formRef = useRef<HTMLFormElement>(null);
  const show = usePageFeedback();

  function failWith(fieldErrors: Record<string, readonly string[]>, message: string) {
    setErrors(fieldErrors);
    setGeneral(Object.keys(fieldErrors).length > 0 ? null : message);
    window.requestAnimationFrame(() => focusFirstInvalidField(formRef.current));
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }
    const formData = new FormData(event.currentTarget);
    const file = formData.get('evidence');
    formData.delete('evidence');
    if (!(file instanceof File) || file.size === 0) {
      failWith(
        { evidenceUploadUlid: ['Anexe o print ou o PDF da conversa em que o cliente aceitou.'] },
        '',
      );
      return;
    }
    startTransition(async () => {
      setStage('uploading');
      let uploadUlid: string | null = null;
      try {
        const response = await fetch(uploadUrl, {
          method: 'POST',
          body: file,
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-Filename': encodeURIComponent(file.name),
          },
        });
        const body = (await response.json()) as ActionResult<{ uploadUlid: string }>;
        if (!body.ok) {
          setStage('idle');
          failWith({ evidenceUploadUlid: [body.message] }, body.message);
          return;
        }
        uploadUlid = body.data?.uploadUlid ?? null;
      } catch {
        setStage('idle');
        failWith({}, M.reportedUploadFailed);
        return;
      }
      if (uploadUlid === null) {
        setStage('idle');
        failWith({}, M.reportedUploadFailed);
        return;
      }
      formData.set('evidenceUploadUlid', uploadUlid);
      setStage('saving');
      const result = await callActionSafely(() => register(formData), QUOTE_CONNECTION_MESSAGES);
      setStage('idle');
      if (!result.ok) {
        failWith(result.errors, result.message);
        return;
      }
      setErrors({});
      setGeneral(null);
      setOpen(false);
      show(result);
    });
  }

  const err = (name: string) => errors[name];
  return (
    <DialogRoot open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" className="min-h-11 px-3 text-sm" data-testid="reported-open">
          {M.reported}
        </Button>
      </DialogTrigger>
      <DialogContent title={M.reportedTitle}>
        <form
          ref={formRef}
          onSubmit={onSubmit}
          noValidate
          className="mt-4 space-y-4"
          data-testid="reported-form"
        >
          {general !== null && general !== '' && (
            <Alert type="error" role="alert" live={false}>
              {general}
            </Alert>
          )}
          <Field id="ra-name" label={M.reportedName} errors={err('signerName')}>
            <Input
              {...fieldA11y('ra-name', err('signerName'))}
              name="signerName"
              maxLength={160}
              required
            />
          </Field>
          {/* Aceita CPF ou CNPJ (o rótulo continua "CPF ou CNPJ"); teclado de texto para as letras do
              CNPJ novo e pontuação ao sair do campo (ESPEC-FASE-5, D-D1 e D-D2). */}
          <Field id="ra-document" label={M.reportedDocument} errors={err('signerDocument')}>
            <BrDocumentInput
              {...fieldA11y('ra-document', err('signerDocument'))}
              name="signerDocument"
              accepts="any"
              required
            />
          </Field>
          <Field id="ra-role" label={M.reportedRole} errors={err('signerRole')}>
            <Input {...fieldA11y('ra-role', err('signerRole'))} name="signerRole" maxLength={80} />
          </Field>
          <Field id="ra-when" label={M.reportedAt} errors={err('acceptedAtLocal')}>
            <Input
              {...fieldA11y('ra-when', err('acceptedAtLocal'))}
              type="datetime-local"
              name="acceptedAtLocal"
              required
            />
          </Field>
          <Field id="ra-channel" label={M.reportedChannel} errors={err('channel')}>
            <Select
              {...fieldA11y('ra-channel', err('channel'))}
              name="channel"
              defaultValue="whatsapp"
            >
              {ReportedAcceptanceChannel.values.map((value) => (
                <option key={value} value={value}>
                  {M.reportedChannels[value]}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="ra-note" label={M.reportedNote} errors={err('note')}>
            <Textarea {...fieldA11y('ra-note', err('note'))} name="note" maxLength={1000} />
          </Field>
          <Field
            id="ra-file"
            label={M.reportedFile}
            hint={M.reportedFileHint}
            errors={err('evidenceUploadUlid')}
          >
            <Input
              {...fieldA11y('ra-file', err('evidenceUploadUlid'))}
              type="file"
              name="evidence"
              accept={ACCEPT}
              required
            />
          </Field>
          <Button
            type="submit"
            className="min-h-11"
            pending={pending}
            pendingLabel={stage === 'uploading' ? M.reportedUploading : 'Registrando…'}
            data-testid="reported-submit"
          >
            {M.reportedSubmit}
          </Button>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
