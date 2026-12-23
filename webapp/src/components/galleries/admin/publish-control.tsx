'use client';

import { useId, useState, useTransition } from 'react';
import { publicarGaleria } from '@/app/_actions/galleries';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';

/**
 * "Publicar galeria" (F.2.1-E): as conferências ficam no caso de uso (sem fotos, prévias em
 * andamento, sem quem decide, paciente sem PIN), e a recusa volta no aviso do topo dizendo o que
 * fazer. "Enviar convite por e-mail" manda o link a quem tem e-mail; quem não tem recebe pelo
 * WhatsApp ou pelo link copiado na aba Pessoas. Quem não compartilha (criador) vê o botão
 * indisponível com o motivo ao lado.
 */
export function PublishControl({
  galleryUlid,
  canShare,
}: {
  galleryUlid: string;
  canShare: boolean;
}) {
  const show = usePageFeedback();
  const checkboxId = useId();
  const noteId = useId();
  const [notify, setNotify] = useState(true);
  const [pending, startTransition] = useTransition();

  if (!canShare) {
    return (
      <div className="flex flex-col gap-1 sm:items-end">
        <Button variant="primary" disabled aria-describedby={noteId}>
          Publicar galeria
        </Button>
        <p id={noteId} className="text-xs text-slate-600 dark:text-slate-300">
          {GALLERY_MESSAGES.creatorCannotShare}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 sm:items-end" data-testid="gallery-publish">
      <label htmlFor={checkboxId} className="flex items-center gap-2 text-sm">
        <input
          id={checkboxId}
          type="checkbox"
          className="size-4"
          checked={notify}
          onChange={(event) => setNotify(event.target.checked)}
        />
        Enviar convite por e-mail a quem tem e-mail
      </label>
      <Button
        variant="primary"
        pending={pending}
        pendingLabel="Publicando…"
        onClick={() =>
          startTransition(async () => {
            show(await callActionSafely(() => publicarGaleria(galleryUlid, notify)));
          })
        }
      >
        Publicar galeria
      </Button>
    </div>
  );
}
