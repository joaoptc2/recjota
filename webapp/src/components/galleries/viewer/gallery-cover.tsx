'use client';

import { ImageOff } from 'lucide-react';
import { useImageFallback } from '@/components/ui/image-fallback';

/**
 * Capa do cartão de uma galeria no portal: a grade (com marca d'água) da primeira foto. Sem prévia
 * pronta, ou se a imagem não chega (derivado que sumiu, galeria que encerrou entre a lista e o
 * pedido), fica a reserva "Prévia indisponível" no lugar do ícone de imagem quebrada.
 */
export function GalleryCover({ src, title }: { src: string | null; title: string }) {
  const { failed, imgRef, onError } = useImageFallback();
  if (src === null || failed) {
    return (
      <span className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-xs text-slate-600 dark:text-slate-400">
        <ImageOff aria-hidden="true" size={18} />
        Prévia indisponível
      </span>
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: prévia autenticada (rota com a policy)
    <img
      ref={imgRef}
      src={src}
      alt={`Capa da galeria ${title}`}
      loading="lazy"
      draggable={false}
      onError={onError}
      className="size-full object-cover"
    />
  );
}
