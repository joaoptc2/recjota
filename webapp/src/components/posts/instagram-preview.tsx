'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { unavailableProps } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { PostType } from '@/shared/enums/post-type';
import type { ComposerMedia } from '@/shared/posts-view';
import {
  feedCaption,
  isCaptionTruncated,
  previewInitial,
  previewUsername,
} from '@/shared/rules/posts';

/**
 * Preview "Como vai aparecer" (`partials/instagram-preview.blade.php`,
 * POSTS-180 a POSTS-183): moldura, nome de usuário sem "@" ("suaconta" sem
 * conta) e o corte real do feed em 125 caracteres. Story: moldura 9:16 sem
 * legenda ("Stories não têm legenda."). Reel: 9:16 com a legenda em duas
 * linhas. Feed e carrossel: o cartão quadrado com "… mais".
 *
 * Diferenças do Laravel (POSTS-346): "Vídeo no feed" aparece na moldura
 * 9:16 do Reel (o motor publica como Reels); o carrossel tem setas para ver
 * cada item (lá, só o primeiro); Reel sem mídia diz "sem mídia" como o feed.
 * Nome de usuário e legenda longos sem espaço quebram em vez de alargar a
 * tela (390 px).
 */

/** Seta do carrossel: some na ponta (indisponível) e reaparece esmaecida se receber o foco. */
const ARROW_CLASS =
  'absolute left-2 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-slate-800 shadow focus-visible:outline-2 focus-visible:outline-brand-600 aria-disabled:cursor-default aria-disabled:opacity-0 aria-disabled:focus-visible:opacity-60';

function Thumb({ media, className }: { media: ComposerMedia | undefined; className?: string }) {
  if (media === undefined || media.thumbUrl === null) {
    return null;
  }
  return (
    // biome-ignore lint/performance/noImgElement: miniatura autenticada (rota com a policy)
    <img
      src={media.thumbUrl}
      alt=""
      className={cn('absolute inset-0 size-full object-cover', className)}
    />
  );
}

function Avatar({ username, size = 'size-8 text-[11px]' }: { username: string; size?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-gradient-to-tr from-amber-400 to-fuchsia-600 font-bold text-white',
        size,
      )}
    >
      {previewInitial(username)}
    </span>
  );
}

export function InstagramPreview({
  type,
  account,
  media,
  caption,
}: {
  type: PostType;
  account: { username: string | null; displayName: string | null } | null;
  media: readonly ComposerMedia[];
  caption: string;
}) {
  const [index, setIndex] = useState(0);
  const username = previewUsername(account);
  const truncated = isCaptionTruncated(caption);
  const short = feedCaption(caption);
  const current = Math.min(index, Math.max(0, media.length - 1));
  const shown = media[current];

  if (type === PostType.Story) {
    return (
      <div
        className="mx-auto w-full max-w-[380px]"
        data-testid="instagram-preview"
        data-kind="story"
      >
        <div className="relative overflow-hidden rounded-[28px] border-[6px] border-slate-900 bg-slate-950 shadow-xl dark:border-slate-700">
          <div className="relative aspect-[9/16] bg-slate-800">
            <Thumb media={media[0]} />
            <div className="absolute inset-x-3 top-3 h-0.5 rounded bg-white/60" />
            <div className="absolute inset-x-0 top-6 flex min-w-0 items-center gap-2 px-3">
              <Avatar username={username} size="size-7 text-[10px]" />
              <span className="min-w-0 text-xs font-semibold text-white drop-shadow [overflow-wrap:anywhere]">
                {username}
              </span>
            </div>
          </div>
        </div>
        <p className="mt-3 text-center text-xs text-slate-500 dark:text-slate-400">
          Stories não têm legenda.
        </p>
      </div>
    );
  }

  if (type === PostType.Reel || type === PostType.FeedVideo) {
    return (
      <div
        className="mx-auto w-full max-w-[380px]"
        data-testid="instagram-preview"
        data-kind="reel"
      >
        <div className="relative overflow-hidden rounded-[28px] border-[6px] border-slate-900 bg-slate-950 shadow-xl dark:border-slate-700">
          <div className="relative aspect-[9/16] bg-slate-800">
            {media[0] === undefined ? (
              <div className="flex h-full items-center justify-center text-xs text-slate-400">
                sem mídia
              </div>
            ) : (
              <Thumb media={media[0]} />
            )}
            <div className="absolute inset-x-0 bottom-0 min-w-0 bg-gradient-to-t from-black/80 to-transparent p-3 [overflow-wrap:anywhere]">
              <p className="text-xs font-semibold text-white">{username}</p>
              <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-white/90">{short}</p>
            </div>
          </div>
        </div>
        {type === PostType.FeedVideo && (
          <p className="mt-3 text-center text-xs text-slate-500 dark:text-slate-400">
            Vídeo no feed é publicado como Reel.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[380px]" data-testid="instagram-preview" data-kind="feed">
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex min-w-0 items-center gap-2 px-3 py-2.5">
          <Avatar username={username} />
          <span className="min-w-0 text-[13px] font-semibold [overflow-wrap:anywhere]">
            {username}
          </span>
        </div>
        <div className="relative aspect-square bg-slate-100 dark:bg-slate-800">
          {shown === undefined ? (
            <div className="flex h-full items-center justify-center text-xs text-slate-600 dark:text-slate-400">
              sem mídia
            </div>
          ) : (
            <Thumb media={shown} />
          )}
          {media.length > 1 && (
            <>
              <span className="absolute right-2.5 top-2.5 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium text-white">
                {current + 1}/{media.length}
              </span>
              {/* Na ponta, a seta continua focável (`aria-disabled`, sem o atributo `disabled`):
                  quem chegou ao último item pelo teclado fica nela, em vez de o foco cair no
                  <body>. Invisível, como antes, até receber o foco. */}
              <button
                type="button"
                {...unavailableProps(current === 0, () => setIndex(Math.max(0, current - 1)))}
                aria-label="Item anterior do carrossel"
                className={ARROW_CLASS}
              >
                <ChevronLeft aria-hidden="true" size={16} />
              </button>
              <button
                type="button"
                {...unavailableProps(current === media.length - 1, () =>
                  setIndex(Math.min(media.length - 1, current + 1)),
                )}
                aria-label="Próximo item do carrossel"
                className={cn(ARROW_CLASS, 'right-2 left-auto')}
              >
                <ChevronRight aria-hidden="true" size={16} />
              </button>
            </>
          )}
        </div>
        {media.length > 1 && (
          <div className="flex justify-center gap-1 py-2" aria-hidden="true">
            {media.map((item, position) => (
              <span
                key={item.ulid}
                className={cn(
                  'size-1.5 rounded-full',
                  position === current ? 'bg-sky-500' : 'bg-slate-300 dark:bg-slate-600',
                )}
              />
            ))}
          </div>
        )}
        <div className="min-w-0 px-3 pb-3 pt-1 text-[13px] leading-snug [overflow-wrap:anywhere]">
          <span className="font-semibold">{username}</span>
          <span className="whitespace-pre-line" data-testid="preview-caption">{` ${short}`}</span>
          {truncated && <span className="text-slate-500 dark:text-slate-400"> … mais</span>}
        </div>
      </div>
    </div>
  );
}
