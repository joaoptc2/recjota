'use client';

import { Download, Heart, MessageSquare, Play, Star, ThumbsUp } from 'lucide-react';
import { cn } from '@/components/ui/cn';
import { useImageFallback } from '@/components/ui/image-fallback';
import { GALLERY_MESSAGES, type GalleryViewerItem } from '@/shared/galleries-view';

/**
 * Uma foto na grade de quem escolhe (F.2.3, item 4): a grade com marca d'água (que abre a foto
 * ampliada), o número e o nome, ★ Destaque, "Júlia sugeriu" (para quem decide), "Na escolha"
 * (para quem sugere), o total de pedidos e, depois da liberação, **Baixar**. O coração é um
 * botão de 44 px com `aria-pressed` e o nome da foto no rótulo, com fundo claro e anel para o
 * contraste sobre qualquer foto. A prova tem a dissuasão de cópia (sem arrastar, sem o menu do
 * toque longo); os botões de baixar, não.
 */
export function ViewerCard({
  item,
  toggle,
  onOpen,
  onToggle,
  pending,
}: {
  item: GalleryViewerItem & { inSelection: boolean; mySuggestion: boolean };
  /** O botão da foto: coração (quem decide), sugestão (quem sugere) ou nada (só leitura). */
  toggle: 'select' | 'suggest' | null;
  onOpen: () => void;
  onToggle: () => void;
  pending: boolean;
}) {
  const { failed, imgRef, onError } = useImageFallback();
  const label = `Foto ${item.number}, ${item.filename}`;
  const pressed = toggle === 'select' ? item.inSelection : item.mySuggestion;
  return (
    <article
      className="card flex h-full min-w-0 flex-col overflow-hidden"
      aria-label={label}
      data-testid="viewer-item"
      data-selected={item.inSelection ? 'true' : 'false'}
    >
      <div className="relative aspect-square bg-slate-100 dark:bg-slate-800">
        <button
          type="button"
          onClick={onOpen}
          // Sem o menu "Salvar imagem" do toque longo (a prova é só para escolher; F.2.3).
          onContextMenu={(event) => event.preventDefault()}
          className="block size-full focus-visible:outline-2 focus-visible:-outline-offset-2"
          aria-label={`Ampliar foto ${item.number}, ${item.filename}`}
          aria-haspopup="dialog"
        >
          {item.gridUrl !== null && !failed ? (
            // biome-ignore lint/performance/noImgElement: prova com marca d'água servida pela rota da sessão (sem otimização do Next).
            <img
              ref={imgRef}
              src={item.gridUrl}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              className="size-full object-cover select-none [-webkit-touch-callout:none]"
              onError={onError}
            />
          ) : (
            <span className="flex size-full items-center justify-center p-3 text-center text-xs text-slate-600 dark:text-slate-300">
              {failed ? GALLERY_MESSAGES.reloadForImages : GALLERY_MESSAGES.preparing}
            </span>
          )}
          {item.kind === 'video' && (
            <span className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
              <span className="rounded-full bg-slate-950/70 p-2 text-white">
                <Play size={20} strokeWidth={2} fill="currentColor" />
              </span>
            </span>
          )}
        </button>
        {item.highlighted && (
          <span
            className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-1 rounded-full bg-white/95 px-2 py-0.5 text-[0.6875rem] font-medium text-slate-900 ring-1 ring-slate-900/10 dark:bg-slate-900/95 dark:text-slate-100 dark:ring-white/15"
            data-testid="viewer-highlight"
          >
            <Star aria-hidden="true" size={12} strokeWidth={2} fill="currentColor" />
            Destaque
          </span>
        )}
        {toggle !== null && (
          <button
            type="button"
            aria-pressed={pressed}
            aria-label={
              toggle === 'select'
                ? `Incluir ${item.filename} na escolha`
                : `Sugerir ${item.filename}`
            }
            aria-busy={pending || undefined}
            onClick={() => {
              if (!pending) {
                onToggle();
              }
            }}
            className={cn(
              'absolute right-1.5 bottom-1.5 flex size-11 items-center justify-center rounded-full bg-white/95 ring-1 ring-slate-900/15 transition focus-visible:outline-2 focus-visible:outline-offset-2 dark:bg-slate-900/95 dark:ring-white/20',
              pressed ? 'text-brand-600 dark:text-brand-400' : 'text-slate-800 dark:text-slate-100',
            )}
            data-testid={toggle === 'select' ? 'viewer-heart' : 'viewer-suggest'}
          >
            {toggle === 'select' ? (
              <Heart
                aria-hidden="true"
                size={22}
                strokeWidth={2}
                fill={pressed ? 'currentColor' : 'none'}
              />
            ) : (
              <ThumbsUp
                aria-hidden="true"
                size={20}
                strokeWidth={2}
                fill={pressed ? 'currentColor' : 'none'}
              />
            )}
          </button>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 p-2">
        <p className="truncate text-xs text-slate-700 dark:text-slate-300" title={item.filename}>
          <span className="font-mono">Foto {item.number}</span> · {item.filename}
        </p>
        <div className="flex min-w-0 flex-wrap gap-1 text-[0.6875rem] text-slate-700 dark:text-slate-300">
          {toggle !== 'select' && item.inSelection && (
            <span className="badge bg-brand-50 text-brand-700 ring-brand-600/20 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-400/30">
              <Heart aria-hidden="true" size={11} strokeWidth={2} fill="currentColor" />
              Na escolha
            </span>
          )}
          {item.suggestedBy.length > 0 && (
            <span className="min-w-0 [overflow-wrap:anywhere]" data-testid="viewer-suggested-by">
              {item.suggestedBy.join(', ')}{' '}
              {item.suggestedBy.length === 1 ? 'sugeriu' : 'sugeriram'}
            </span>
          )}
          {item.comments.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <MessageSquare aria-hidden="true" size={11} strokeWidth={2} />
              {item.comments.length === 1 ? '1 pedido' : `${item.comments.length} pedidos`}
            </span>
          )}
        </div>
        {item.downloadUrl !== null && (
          <a
            href={item.downloadUrl}
            download
            className="btn-secondary mt-auto min-h-11 px-3 py-2 text-xs"
            data-testid="viewer-download"
          >
            <Download aria-hidden="true" size={16} strokeWidth={1.8} />
            Baixar <span className="sr-only">foto {item.number}</span>
          </a>
        )}
      </div>
    </article>
  );
}
