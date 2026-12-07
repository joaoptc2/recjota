import { ImageOff, LoaderCircle, Play } from 'lucide-react';
import { cn } from '@/components/ui/cn';
import type { CalendarThumb as Thumb } from '@/shared/calendar-view';

/**
 * Miniatura da primeira mídia do post nos cartões do calendário (Lista e
 * Grade; MIDIA-369, TELAS-429): sempre pela rota autenticada
 * (`/api/midia/<ulid>/miniatura`, com a policy), com carregamento preguiçoso.
 * Enquanto o worker gera a miniatura, "Processando…"; se ele não conseguiu
 * ler o arquivo, "Sem miniatura"; post sem mídia, o quadro vazio (como no
 * Laravel). Vídeo leva o símbolo de play. Imagem decorativa (`alt=""`): o
 * texto do cartão diz o que é o post. Serve em Server e Client Components.
 */
export function CalendarThumb({
  thumb,
  compact = false,
  className,
}: {
  thumb: Thumb | null;
  /** Quadro pequeno (48 px da Lista): só o ícone, sem o texto. */
  compact?: boolean;
  className?: string;
}) {
  if (thumb === null) {
    return <span aria-hidden="true" className={cn('block size-full', className)} />;
  }
  if (thumb.url === null) {
    const pending = thumb.processingStatus === 'pending';
    const label = pending ? 'Processando…' : 'Sem miniatura';
    return (
      <span
        className={cn(
          'flex size-full flex-col items-center justify-center gap-1 p-1 text-center text-[10px] leading-tight text-slate-600 dark:text-slate-400',
          className,
        )}
        title={label}
      >
        {pending ? (
          <LoaderCircle aria-hidden="true" size={16} className="animate-spin" />
        ) : (
          <ImageOff aria-hidden="true" size={16} />
        )}
        <span className={compact ? 'sr-only' : undefined}>{label}</span>
      </span>
    );
  }
  return (
    <span className={cn('relative block size-full', className)}>
      {/* biome-ignore lint/performance/noImgElement: miniatura autenticada (rota com a policy) */}
      <img src={thumb.url} alt="" loading="lazy" className="size-full object-cover" />
      {thumb.isVideo && (
        <span className="absolute bottom-1 left-1 rounded bg-black/60 p-0.5 text-white">
          <Play aria-hidden="true" size={10} strokeWidth={2} />
        </span>
      )}
    </span>
  );
}
