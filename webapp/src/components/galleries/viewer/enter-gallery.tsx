'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import type { ActionResult } from '@/server/lib/action-result';
import { AUTH_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { GALLERY_VIEWER_FIELDS } from '@/shared/schemas/galleries';
import { requestViewerHeadingFocus } from './return-focus';

/**
 * Entrada da galeria pelo link (F.2.3, item 2): sem PIN, "Ver as fotos"; com PIN, o campo de 6
 * números (`inputmode="numeric"`, `autocomplete="one-time-code"`) e **Entrar**. Só esta Server
 * Action grava o cookie da sessão; com ela a página é relida e mostra a grade. PIN errado, pausa
 * e limite por rede aparecem junto do campo (que recebe o foco); link que deixou de valer no
 * meio (travado, revogado, encerrado) relê a página, que mostra a tela com o próximo passo. O
 * aviso de uso dos dados fica em toda tela de entrada.
 */
export function EnterGallery({
  needsPin,
  welcome,
  pinPrompt,
  privacy,
  action,
}: {
  needsPin: boolean;
  welcome: string | null;
  pinPrompt: string;
  privacy: string;
  action: (previous: null, formData: FormData) => Promise<ActionResult<{ entered: boolean }>>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const pinRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const pinId = useId();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await callActionSafely(() => action(null, formData), AUTH_CONNECTION_MESSAGES);
      if (result.ok) {
        setError(null);
        // A grade que chega com a releitura recebe o foco no título (o botão some).
        requestViewerHeadingFocus();
        router.refresh();
        return;
      }
      if (result.status === 403 || result.status === 404 || result.status === 410) {
        // O link deixou de valer (travado, revogado, encerrado): a página mostra o próximo passo.
        router.refresh();
        return;
      }
      setError(result.errors[GALLERY_VIEWER_FIELDS.pin]?.[0] ?? result.message);
      if (pinRef.current !== null) {
        pinRef.current.value = '';
        pinRef.current.focus();
      }
    });
  }

  return (
    <section
      className="card p-5 sm:p-6"
      aria-labelledby="entrada-titulo"
      data-testid="gallery-enter"
    >
      <h1 id="entrada-titulo" className="text-2xl font-semibold tracking-tight">
        {needsPin ? 'Digite o PIN' : 'Suas fotos'}
      </h1>
      {/* Nome sem espaço (ou muito longo) quebra em qualquer ponto: a entrada não alarga a 320 px. */}
      <p className="mt-2 text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
        {needsPin ? pinPrompt : welcome}
      </p>
      <form onSubmit={onSubmit} className="mt-5 space-y-4" noValidate>
        {needsPin && (
          <div>
            <label htmlFor={pinId} className="label">
              PIN
            </label>
            <input
              ref={pinRef}
              id={pinId}
              name={GALLERY_VIEWER_FIELDS.pin}
              className="input min-h-11 font-mono text-lg tracking-[0.4em]"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]*"
              maxLength={7}
              required
              aria-invalid={error !== null ? true : undefined}
              aria-describedby={error !== null ? errorId : undefined}
              data-testid="gallery-pin"
            />
          </div>
        )}
        {error !== null && (
          <Alert type="error" id={errorId} data-testid="gallery-enter-error">
            {error}
          </Alert>
        )}
        <Button type="submit" block pending={pending} className="min-h-11">
          {needsPin ? 'Entrar' : 'Ver as fotos'}
        </Button>
      </form>
      <p className="mt-4 text-sm text-slate-600 dark:text-slate-400" data-testid="gallery-privacy">
        {privacy}
      </p>
    </section>
  );
}
