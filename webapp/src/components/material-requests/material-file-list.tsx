'use client';

import { Film, ImageOff } from 'lucide-react';
import { removerArquivoMaterial } from '@/app/_actions/material-requests';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { UNEXPECTED_CONNECTION_MESSAGE } from '@/components/planning/messages';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { useImageFallback } from '@/components/ui/image-fallback';
import type { MaterialFileView } from '@/shared/rules/material-requests';

function FileThumb({ file }: { file: MaterialFileView }) {
  const { failed, imgRef, onError } = useImageFallback();
  if (file.isVideo || failed) {
    return (
      <div className="flex size-full flex-col items-center justify-center gap-1 p-1 text-center text-[11px] text-slate-600 dark:text-slate-400">
        {file.isVideo ? (
          <Film aria-hidden="true" size={20} strokeWidth={1.7} />
        ) : (
          <ImageOff aria-hidden="true" size={20} strokeWidth={1.7} />
        )}
        <span>{file.isVideo ? 'Vídeo' : 'Sem miniatura'}</span>
      </div>
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: imagem autenticada (rota com a policy), sem o otimizador do Next
    <img
      ref={imgRef}
      src={file.thumbUrl}
      alt=""
      loading="lazy"
      decoding="async"
      onError={onError}
      className="size-full object-cover"
    />
  );
}

/**
 * Arquivos enviados num item do pedido de material (ESPEC-FASE-5, FA.5; trilha A2): miniatura,
 * nome, quem enviou e quando, "Baixar" e — para quem enviou (ou a agência), enquanto o item não
 * foi conferido — "Remover", com confirmação. O retorno vai para o aviso do topo da página.
 */
export function MaterialFileList({ files }: { files: readonly MaterialFileView[] }) {
  const show = usePageFeedback();
  if (files.length === 0) {
    return null;
  }
  return (
    <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label="Arquivos enviados">
      {files.map((file) => (
        <li
          key={file.ulid}
          data-material-file={file.ulid}
          className="flex min-w-0 items-center gap-3 rounded-lg border border-slate-200 p-2 dark:border-slate-700"
        >
          <div className="size-14 shrink-0 overflow-hidden rounded-md bg-slate-100 dark:bg-slate-800">
            <FileThumb file={file} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium" title={file.filename}>
              {file.filename}
            </p>
            <p className="text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
              {file.uploadedLabel}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <a
                href={file.downloadUrl}
                className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 sm:min-h-0 dark:text-brand-300"
              >
                Baixar<span className="sr-only"> {file.filename}</span>
              </a>
              {file.canRemove && (
                <ConfirmButton
                  title={`Remover "${file.filename}"?`}
                  description="O arquivo sai do item e da biblioteca. Se precisar, envie outro depois."
                  confirmLabel="Remover"
                  pendingLabel="Removendo…"
                  variant="ghost"
                  className="min-h-11 px-2 text-sm sm:min-h-0 sm:py-1"
                  onConfirm={async () => {
                    show(
                      await callActionSafely(
                        () => removerArquivoMaterial(file.ulid),
                        UNEXPECTED_CONNECTION_MESSAGE,
                      ),
                    );
                  }}
                >
                  Remover<span className="sr-only"> {file.filename}</span>
                </ConfirmButton>
              )}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
