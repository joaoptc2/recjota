'use client';

import { useState, useTransition } from 'react';
import { adicionarDaBiblioteca } from '@/app/_actions/galleries';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { MediaPicker } from '@/components/posts/media-picker';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import type { ComposerMedia } from '@/shared/posts-view';
import { GALLERY_LIMITS, GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { GALLERY_ACTION_FIELDS } from '@/shared/schemas/galleries';

/**
 * "Adicionar da biblioteca" (F.2.1-B): a mesma biblioteca do composer (busca, tipo, páginas), sem
 * envio aqui (o envio é o "Enviar fotos" da aba). As escolhidas entram na galeria de uma vez; o
 * retorno ("3 fotos entraram na galeria. 1 já estava nela.") vai para o aviso do topo e o diálogo
 * fecha. Na recusa (escolha já enviada, galeria encerrada, teto de 1.000), o diálogo continua
 * aberto com o motivo junto do botão.
 */
export function LibraryAddDialog({
  galleryUlid,
  clientUlid,
}: {
  galleryUlid: string;
  clientUlid: string;
}) {
  const show = usePageFeedback();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function toggle(media: ComposerMedia) {
    setError(null);
    setChosen((current) =>
      current.includes(media.ulid)
        ? current.filter((ulid) => ulid !== media.ulid)
        : current.length >= GALLERY_LIMITS.batchMax
          ? current
          : [...current, media.ulid],
    );
  }

  function submit() {
    if (chosen.length === 0) {
      setError('Escolha ao menos uma foto da biblioteca.');
      return;
    }
    startTransition(async () => {
      const formData = new FormData();
      for (const ulid of chosen) {
        formData.append(GALLERY_ACTION_FIELDS.assetUlids, ulid);
      }
      const result = await callActionSafely(() => adicionarDaBiblioteca(galleryUlid, formData));
      if (result.ok) {
        show(result);
        setChosen([]);
        setOpen(false);
      } else {
        setError(result.message ?? GALLERY_MESSAGES.libraryItemsGone);
      }
    });
  }

  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary">Adicionar da biblioteca</Button>
      </DialogTrigger>
      <DialogContent
        title="Adicionar da biblioteca"
        description="Escolha as fotos e vídeos do cliente que entram nesta galeria. Elas continuam na biblioteca."
        className="sm:max-w-3xl"
      >
        <div className="mt-4 flex min-w-0 flex-col gap-3">
          <MediaPicker
            clientUlid={clientUlid}
            selected={chosen}
            onToggle={toggle}
            canUpload={false}
          />
          {chosen.length >= GALLERY_LIMITS.batchMax && (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {GALLERY_MESSAGES.tooManyAtOnce}
            </p>
          )}
          {error !== null && (
            <p
              role="alert"
              className="text-sm text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300"
              data-testid="library-add-error"
            >
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
              {chosen.length === 1 ? '1 ESCOLHIDA' : `${chosen.length} ESCOLHIDAS`}
            </span>
            <Button
              variant="primary"
              pending={pending}
              pendingLabel="Adicionando…"
              onClick={submit}
            >
              Adicionar à galeria
            </Button>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
