'use client';

import { ImageOff } from 'lucide-react';
import { useImageFallback } from '@/components/ui/image-fallback';

/**
 * Miniatura de um dos melhores posts (METRICAS-135): a primeira mídia pela rota autenticada,
 * com o texto alternativo da mídia ou o nome do arquivo, carregamento preguiçoso. Sem mídia
 * (ou com a miniatura que não chega, T-01) fica o quadrado cinza, nunca a imagem quebrada.
 */
export function TopPostThumb({ url, alt }: { url: string | null; alt: string }) {
  const { failed, imgRef, onError } = useImageFallback();
  return (
    <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
      {url === null || failed ? (
        <ImageOff aria-hidden="true" size={18} />
      ) : (
        // biome-ignore lint/performance/noImgElement: miniatura pela rota autenticada da mídia
        <img
          ref={imgRef}
          src={url}
          alt={alt}
          loading="lazy"
          onError={onError}
          className="size-full object-cover"
        />
      )}
    </span>
  );
}
