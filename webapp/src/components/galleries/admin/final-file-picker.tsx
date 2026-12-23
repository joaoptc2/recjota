'use client';

import { useState, useTransition } from 'react';
import { trocarEditada } from '@/app/_actions/galleries';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { MediaPicker } from '@/components/posts/media-picker';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import type { ComposerMedia } from '@/shared/posts-view';

/**
 * **Trocar arquivo** da editada de uma foto (F.2.1-H): escolhe na biblioteca do cliente o arquivo
 * que vale como a editada desta foto (para a editada que não achou par pelo nome, ou para trocar
 * a que entrou errada). **Tirar editada** volta a foto para "sem editada".
 */
export function FinalFilePicker({
  itemUlid,
  itemLabel,
  clientUlid,
  hasFinal,
}: {
  itemUlid: string;
  itemLabel: string;
  clientUlid: string;
  hasFinal: boolean;
}) {
  const show = usePageFeedback();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function choose(media: ComposerMedia) {
    setError(null);
    startTransition(async () => {
      const result = await callActionSafely(() => trocarEditada(itemUlid, media.ulid));
      if (result.ok) {
        show(result);
        setOpen(false);
      } else {
        setError(result.message);
      }
    });
  }

  return (
    <div className="flex flex-wrap gap-1.5">
      <DialogRoot
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setError(null);
        }}
      >
        <DialogTrigger asChild>
          <Button
            variant="secondary"
            className="px-2.5 py-1.5 text-xs"
            aria-label={`Trocar o arquivo da editada: ${itemLabel}`}
          >
            Trocar arquivo
          </Button>
        </DialogTrigger>
        <DialogContent
          title={`Editada de ${itemLabel}`}
          description="Toque no arquivo da biblioteca que é a versão editada desta foto."
          className="sm:max-w-3xl"
        >
          <div className="mt-4 flex min-w-0 flex-col gap-3" aria-busy={pending || undefined}>
            <MediaPicker
              clientUlid={clientUlid}
              selected={[]}
              onToggle={choose}
              canUpload={false}
            />
            {pending && <p className="text-sm text-slate-600 dark:text-slate-300">Trocando…</p>}
            {error !== null && (
              <p
                role="alert"
                className="text-sm text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300"
              >
                {error}
              </p>
            )}
          </div>
        </DialogContent>
      </DialogRoot>
      {hasFinal && (
        <ConfirmButton
          className="px-2.5 py-1.5 text-xs"
          title={`Tirar a editada de ${itemLabel}?`}
          description="O arquivo continua na biblioteca. A foto fica sem editada até você escolher outra."
          confirmLabel="Tirar editada"
          cancelLabel="Voltar"
          pendingLabel="Tirando…"
          onConfirm={async () => {
            show(await callActionSafely(() => trocarEditada(itemUlid, null)));
          }}
        >
          Tirar editada
        </ConfirmButton>
      )}
    </div>
  );
}
