'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState, useTransition } from 'react';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { LOGO_MAX_BYTES, LOGO_MESSAGES } from '@/shared/schemas/clients';

const FIELD = 'logo';
const ACCEPTED = ['image/png', 'image/webp'];

interface UploadOutcome {
  ok: boolean;
  message?: string;
  errors?: Record<string, string[]>;
}

/**
 * Logo da marca d'água (Configurações › Galerias): PNG ou WebP, de preferência com fundo
 * transparente, enviado ao route handler (`POST /api/galerias/marca-dagua/logo`, campo `logo`).
 * O navegador confere tamanho e tipo antes de enviar; o servidor confere tudo de novo. Depois de
 * gravado, aparece como opção "Logo da agência" na marca padrão e nas galerias.
 */
export function WatermarkLogoForm({ hasLogo }: { hasLogo: boolean }) {
  const router = useRouter();
  const show = usePageFeedback();
  const inputId = useId();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [version, setVersion] = useState(0);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.namedItem(FIELD);
    const file = input instanceof HTMLInputElement ? input.files?.[0] : undefined;
    if (file === undefined) {
      setError('Escolha o arquivo do logo (PNG ou WebP).');
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setError(LOGO_MESSAGES.tooLarge);
      return;
    }
    if (file.type !== '' && !ACCEPTED.includes(file.type)) {
      setError(GALLERY_MESSAGES.watermarkLogoWrongType);
      return;
    }
    const body = new FormData(form);
    startTransition(async () => {
      let outcome: UploadOutcome;
      try {
        const response = await fetch(GALLERY_ROUTES.watermarkLogo, {
          method: 'POST',
          body,
          headers: { Accept: 'application/json' },
          credentials: 'same-origin',
        });
        outcome = response.headers.get('content-type')?.includes('application/json')
          ? ((await response.json()) as UploadOutcome)
          : {
              ok: false,
              message: response.status === 413 ? LOGO_MESSAGES.tooLarge : LOGO_MESSAGES.unexpected,
            };
      } catch {
        outcome = { ok: false, message: LOGO_MESSAGES.network };
      }
      if (outcome.ok) {
        setError(null);
        form.reset();
        setVersion((current) => current + 1);
        show({ ok: true, message: outcome.message ?? GALLERY_MESSAGES.watermarkLogoSaved });
        router.refresh();
      } else {
        setError(outcome.errors?.[FIELD]?.[0] ?? outcome.message ?? LOGO_MESSAGES.unexpected);
      }
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="watermark-logo">
      <div className="flex items-center gap-4">
        {hasLogo ? (
          // biome-ignore lint/performance/noImgElement: logo privado servido pelo route handler.
          <img
            key={version}
            src={`${GALLERY_ROUTES.watermarkLogo}?v=${version}`}
            alt="Logo atual da marca d'água"
            className="h-16 w-32 shrink-0 rounded-lg border border-slate-200 bg-[repeating-conic-gradient(#e2e8f0_0_25%,#fff_0_50%)] bg-[length:16px_16px] object-contain dark:border-slate-700"
          />
        ) : null}
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {hasLogo
            ? "Este é o logo usado quando a marca d'água é 'Logo da agência'."
            : "Ainda sem logo. Envie um PNG ou WebP (de preferência com fundo transparente) para usar 'Logo da agência' na marca d'água."}
        </p>
      </div>
      <form onSubmit={submit} noValidate className="flex min-w-0 flex-col gap-2">
        <label htmlFor={inputId} className="label">
          Arquivo do logo
        </label>
        <input
          id={inputId}
          name={FIELD}
          type="file"
          accept={ACCEPTED.join(',')}
          onChange={() => setError(null)}
          aria-invalid={error !== null || undefined}
          aria-describedby={error !== null ? `${inputId}-error` : `${inputId}-hint`}
          className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-medium dark:text-slate-300 dark:file:bg-slate-800"
        />
        <p id={`${inputId}-hint`} className="text-xs text-slate-600 dark:text-slate-300">
          PNG ou WebP de até {LOGO_MAX_BYTES / (1024 * 1024)} MB.
        </p>
        {error !== null && (
          <p
            id={`${inputId}-error`}
            role="alert"
            className="text-sm text-rose-700 dark:text-rose-300"
          >
            {error}
          </p>
        )}
        <div>
          <Button type="submit" variant="secondary" pending={pending} pendingLabel="Enviando…">
            {hasLogo ? 'Trocar logo' : 'Enviar logo'}
          </Button>
        </div>
      </form>
    </div>
  );
}
