import { useCallback, useState } from 'react';

/**
 * Reserva da imagem que não chega (T-01, B-12, TELAS-429): a tela troca o
 * `<img>` por um texto ("Prévia indisponível", "Sem miniatura") quando a
 * imagem falha (404, derivado que sumiu do disco, URL assinada vencida).
 *
 * Só o `onError` não basta. A imagem vem no HTML do servidor e o navegador já
 * a pede antes de o JavaScript chegar; a resposta 404 costuma chegar antes da
 * hidratação, quando o React ainda não ouve o evento `error` (ele não é
 * repetido depois), e o ícone de imagem quebrada ficava na tela. Por isso o
 * `ref` confere, na montagem, se a imagem já terminou quebrada — como o
 * `next/image` faz. O que falha depois da montagem chega pelo `onError`; não
 * há intervalo entre os dois: o `ref` roda no mesmo commit que liga o
 * elemento ao React, e nenhum evento é tratado no meio dele.
 */

/** O mínimo do `<img>` que a conferência lê (funções puras testáveis fora do navegador). */
export interface ImageState {
  complete: boolean;
  naturalWidth: number;
}

/**
 * A imagem terminou e veio quebrada: `complete` com `naturalWidth` 0 (404,
 * resposta que não é imagem). A imagem `loading="lazy"` que o navegador ainda
 * não pediu (longe da tela) tem `complete` falso e não conta: ela carrega
 * depois, e se falhar o `onError` já está ligado.
 */
export function imageFailed(image: ImageState): boolean {
  return image.complete && image.naturalWidth === 0;
}

/**
 * `failed` diz se a tela deve mostrar a reserva; `imgRef` e `onError` vão no
 * `<img>`. Cada `<img>` com reserva usa o seu (o estado é por imagem).
 */
export function useImageFallback(): {
  failed: boolean;
  imgRef: (image: HTMLImageElement | null) => void;
  onError: () => void;
} {
  const [failed, setFailed] = useState(false);
  const imgRef = useCallback((image: HTMLImageElement | null) => {
    if (image !== null && imageFailed(image)) {
      setFailed(true);
    }
  }, []);
  const onError = useCallback(() => setFailed(true), []);
  return { failed, imgRef, onError };
}
