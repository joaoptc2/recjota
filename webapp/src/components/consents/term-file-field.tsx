'use client';

import { Camera, FileUp } from 'lucide-react';
import { useId, useRef } from 'react';
import { buttonClasses } from '@/components/ui/button';
import { FieldError, fieldA11y } from '@/components/ui/form';
import { CONSENT_FILE_ACCEPT, CONSENT_LIMITS, CONSENT_MESSAGES } from '@/shared/rules/consents';
import { humanSize } from '@/shared/rules/media';

/** Tipos aceitos no envio do termo (a mesma lista do `accept`; o servidor confere pelos bytes). */
const ACCEPTED = new Set(CONSENT_FILE_ACCEPT.split(','));
const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';

const KIND_LABEL: Readonly<Record<string, string>> = Object.freeze({
  'application/pdf': 'PDF',
  'image/jpeg': 'foto JPEG',
  'image/png': 'imagem PNG',
  'image/webp': 'imagem WebP',
});

/**
 * Conferência no navegador antes de enviar (tipo e tamanho), com a mesma mensagem do servidor; o
 * servidor confere de novo pelos bytes. HEIC que o iPhone não converter cai aqui.
 */
export function termFileProblem(file: File): string | null {
  if (file.size === 0 || file.size > CONSENT_LIMITS.fileMaxBytes || !ACCEPTED.has(file.type)) {
    return CONSENT_MESSAGES.fileBadType;
  }
  return null;
}

/**
 * Envia o termo pela porta de anexos (`alvo=image_consent`), com o arquivo cru no corpo e **sem o
 * nome original** (revisão adversarial: o nome do termo costuma ter o nome do paciente; nada de
 * `X-Filename`). Responde `{ ok, message }` para a tela; a falha de rede vira a mensagem de conexão.
 */
export async function uploadConsentTerm(
  url: string,
  file: File,
): Promise<{ ok: boolean; message: string }> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    });
    const body = (await response.json().catch(() => null)) as {
      ok?: boolean;
      message?: string;
    } | null;
    if (body === null || typeof body.ok !== 'boolean') {
      return { ok: false, message: CONSENT_MESSAGES.fileSendFailed };
    }
    return {
      ok: body.ok,
      message:
        body.message ?? (body.ok ? CONSENT_MESSAGES.fileReceived : CONSENT_MESSAGES.fileBadType),
    };
  } catch {
    return { ok: false, message: CONSENT_MESSAGES.fileSendFailed };
  }
}

/**
 * Campo do termo assinado (ESPEC-FASE-5, C.5 e revisão adversarial): "Escolher arquivo"
 * (`accept="application/pdf,image/jpeg,image/png,image/webp"`, sem `capture`: no celular o sistema
 * oferece câmera ou arquivos) e "Tirar foto do termo" (só imagem, com a câmera traseira sugerida). O
 * arquivo escolhido aparece pelo tipo e tamanho, sem o nome (que pode ter o nome do paciente).
 */
export function TermFileField({
  file,
  onChange,
  errors,
  label = 'Termo assinado',
  disabled = false,
}: {
  file: File | null;
  onChange: (file: File | null, problem: string | null) => void;
  errors?: readonly string[];
  label?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const fileInput = `${id}-file`;
  const photoInput = `${id}-photo`;
  const hintId = `${id}-hint`;
  const pickRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);

  function picked(input: HTMLInputElement) {
    const chosen = input.files?.[0] ?? null;
    onChange(chosen, chosen === null ? null : termFileProblem(chosen));
    // Escolher o mesmo arquivo de novo precisa disparar a mudança.
    input.value = '';
  }

  const a11y = fieldA11y(fileInput, errors);
  return (
    <fieldset className="space-y-2" aria-describedby={hintId}>
      <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">{label}</legend>
      <p id={hintId} className="text-xs text-slate-600 dark:text-slate-400">
        PDF, JPEG, PNG ou WebP, até 10 MB. Sem o arquivo, a autorização fica incompleta e não vale.
      </p>
      <div className="flex flex-wrap gap-2">
        <label
          htmlFor={fileInput}
          className={buttonClasses('secondary', {
            className:
              'min-h-11 cursor-pointer gap-1.5 px-3 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand-600',
          })}
        >
          <FileUp aria-hidden="true" size={16} strokeWidth={1.7} />
          Escolher arquivo
          <input
            ref={pickRef}
            type="file"
            accept={CONSENT_FILE_ACCEPT}
            className="sr-only"
            disabled={disabled}
            onChange={(event) => picked(event.currentTarget)}
            {...a11y}
          />
        </label>
        <label
          htmlFor={photoInput}
          className={buttonClasses('secondary', {
            className:
              'min-h-11 cursor-pointer gap-1.5 px-3 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand-600',
          })}
        >
          <Camera aria-hidden="true" size={16} strokeWidth={1.7} />
          Tirar foto do termo
          <input
            ref={photoRef}
            id={photoInput}
            type="file"
            accept={PHOTO_ACCEPT}
            capture="environment"
            className="sr-only"
            disabled={disabled}
            onChange={(event) => picked(event.currentTarget)}
          />
        </label>
      </div>
      <p
        className="text-sm text-slate-700 dark:text-slate-200"
        aria-live="polite"
        data-testid="term-file-chosen"
      >
        {file === null
          ? 'Nenhum arquivo escolhido.'
          : `Arquivo escolhido: ${KIND_LABEL[file.type] ?? 'arquivo'} de ${humanSize(file.size)}.`}
      </p>
      <FieldError id={fileInput} messages={errors} />
    </fieldset>
  );
}
