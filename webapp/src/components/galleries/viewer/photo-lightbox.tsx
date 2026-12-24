'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, Download, Heart, ThumbsUp, X } from 'lucide-react';
import { type FormEvent, type TouchEvent, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Alert } from '@/components/ui/display';
import { useImageFallback } from '@/components/ui/image-fallback';
import { GalleryCommentShortcut } from '@/shared/enums/gallery-comment-shortcut';
import { GALLERY_MESSAGES, type GalleryViewerItem } from '@/shared/galleries-view';
import { GALLERY_LIMITS } from '@/shared/rules/galleries';
import { useReturnFocus } from './return-focus';

export type LightboxItem = GalleryViewerItem & { inSelection: boolean; mySuggestion: boolean };

/**
 * Foto ampliada (F.2.3, item 5; F.6.3): a prova de 1600 px com a marca, "Foto 37 de 300" e o nome,
 * setas (e as setas do teclado; no toque, deslizar para os lados), **♡ Incluir** / **♥ Na
 * escolha** (ou **Sugerir**), os pedidos de ajuste com os atalhos e "Outro pedido…" (até 500
 * caracteres), os pedidos já feitos e as respostas da agência, o aviso de que a prévia tem marca
 * e, depois da liberação, **Baixar**. Diálogo do Radix: foco preso, Esc fecha e o foco volta à
 * foto que abriu (`useReturnFocus`: aberto por estado, o diálogo não tem gatilho do Radix).
 * Os botões só com ícone (anterior, próxima, fechar) têm `title` igual ao `aria-label`: o nome
 * aparece ao parar o mouse, como o MANUAL os descreve ("Como ler"). A área da foto cresce mas não
 * encolhe abaixo da altura da foto (`flex-[1_0_auto]`): com `flex-1` e o `min-h` explícito, no
 * desktop ela encolhia a 50dvh quando havia pedido de ajuste embaixo, e a foto (até 70dvh) passava
 * por cima de "Incluir"/"Sugerir" e do nome; agora o diálogo rola.
 */
export function PhotoLightbox({
  items,
  index,
  total,
  toggle,
  canComment,
  pendingToggle,
  onIndexChange,
  onClose,
  onToggle,
  onComment,
}: {
  items: readonly LightboxItem[];
  index: number | null;
  total: number;
  toggle: 'select' | 'suggest' | null;
  canComment: boolean;
  pendingToggle: boolean;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onToggle: (item: LightboxItem) => void;
  /** Devolve a mensagem de erro (ou `null` quando o pedido foi salvo). */
  onComment: (
    item: LightboxItem,
    input: { shortcut: string | null; body: string | null },
  ) => Promise<string | null>;
}) {
  const item = index === null ? undefined : items[index];
  const open = item !== undefined;
  const touchStart = useRef<number | null>(null);
  const returnFocus = useReturnFocus();

  const go = (delta: number) => {
    if (index === null || items.length === 0) return;
    const next = index + delta;
    if (next >= 0 && next < items.length) {
      onIndexChange(next);
    }
  };

  function onTouchStart(event: TouchEvent) {
    touchStart.current = event.touches[0]?.clientX ?? null;
  }
  function onTouchEnd(event: TouchEvent) {
    const start = touchStart.current;
    const end = event.changedTouches[0]?.clientX;
    touchStart.current = null;
    if (start === null || end === undefined) return;
    const delta = end - start;
    if (Math.abs(delta) > 50) {
      go(delta < 0 ? 1 : -1);
    }
  }

  return (
    <RadixDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-slate-950/90" />
        <RadixDialog.Content
          className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-slate-950 text-slate-50 focus:outline-none"
          onOpenAutoFocus={returnFocus.capture}
          onCloseAutoFocus={returnFocus.onCloseAutoFocus}
          onKeyDown={(event) => {
            const target = event.target as HTMLElement;
            if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') return;
            if (event.key === 'ArrowRight') {
              event.preventDefault();
              go(1);
            } else if (event.key === 'ArrowLeft') {
              event.preventDefault();
              go(-1);
            }
          }}
          aria-describedby={undefined}
          data-testid="viewer-lightbox"
        >
          {item !== undefined && (
            <>
              <div className="flex items-center justify-between gap-3 px-3 py-2">
                <RadixDialog.Title className="font-mono text-sm tracking-[0.12em]">
                  Foto {item.number} de {total}
                </RadixDialog.Title>
                <RadixDialog.Close
                  className="flex size-11 items-center justify-center rounded-full text-slate-200 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-brand-400"
                  aria-label="Fechar a foto"
                  title="Fechar a foto"
                >
                  <X aria-hidden="true" size={22} strokeWidth={1.8} />
                </RadixDialog.Close>
              </div>
              <div
                className="relative flex min-h-[50dvh] flex-[1_0_auto] items-center justify-center px-2"
                onTouchStart={onTouchStart}
                onTouchEnd={onTouchEnd}
              >
                <LightboxMedia key={item.ulid} item={item} />
                <button
                  type="button"
                  onClick={() => go(-1)}
                  disabled={index === 0}
                  aria-label="Foto anterior"
                  title="Foto anterior"
                  className="absolute top-1/2 left-1 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-slate-950/70 text-white ring-1 ring-white/20 disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-brand-400"
                >
                  <ChevronLeft aria-hidden="true" size={24} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  onClick={() => go(1)}
                  disabled={index === items.length - 1}
                  aria-label="Próxima foto"
                  title="Próxima foto"
                  className="absolute top-1/2 right-1 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-slate-950/70 text-white ring-1 ring-white/20 disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-brand-400"
                >
                  <ChevronRight aria-hidden="true" size={24} strokeWidth={2} />
                </button>
              </div>
              <div className="mx-auto w-full max-w-xl space-y-4 px-4 pt-3 pb-8">
                <p className="text-sm [overflow-wrap:anywhere]" data-testid="viewer-lightbox-name">
                  {item.filename}
                </p>
                <div className="flex flex-wrap gap-2">
                  {toggle !== null && (
                    <button
                      type="button"
                      aria-pressed={toggle === 'select' ? item.inSelection : item.mySuggestion}
                      aria-busy={pendingToggle || undefined}
                      onClick={() => {
                        if (!pendingToggle) onToggle(item);
                      }}
                      className={cn(
                        'inline-flex min-h-11 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold ring-1 focus-visible:outline-2 focus-visible:outline-brand-400',
                        (toggle === 'select' ? item.inSelection : item.mySuggestion)
                          ? 'bg-slate-50 text-slate-950 ring-slate-50'
                          : 'bg-transparent text-slate-50 ring-white/40 hover:bg-white/10',
                      )}
                      data-testid="viewer-lightbox-toggle"
                    >
                      {toggle === 'select' ? (
                        <>
                          <Heart
                            aria-hidden="true"
                            size={18}
                            strokeWidth={2}
                            className={item.inSelection ? 'text-brand-600' : undefined}
                            fill={item.inSelection ? 'currentColor' : 'none'}
                          />
                          {item.inSelection ? 'Na escolha' : 'Incluir'}
                        </>
                      ) : (
                        <>
                          <ThumbsUp
                            aria-hidden="true"
                            size={18}
                            strokeWidth={2}
                            fill={item.mySuggestion ? 'currentColor' : 'none'}
                          />
                          {item.mySuggestion ? 'Sugerida' : 'Sugerir'}
                        </>
                      )}
                    </button>
                  )}
                  {item.downloadUrl !== null && (
                    <a
                      href={item.downloadUrl}
                      download
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-slate-50 ring-1 ring-white/40 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-brand-400"
                    >
                      <Download aria-hidden="true" size={18} strokeWidth={1.8} />
                      Baixar
                    </a>
                  )}
                </div>
                {canComment && <CommentForm key={item.ulid} item={item} onComment={onComment} />}
                {item.comments.length > 0 && (
                  <section aria-label="Pedidos de ajuste desta foto">
                    <h2 className="text-sm font-semibold">Pedidos de ajuste</h2>
                    <ul className="mt-2 space-y-2 text-sm" data-testid="viewer-lightbox-comments">
                      {item.comments.map((comment) => (
                        <li
                          key={comment.ulid}
                          className="rounded-lg bg-white/5 px-3 py-2 [overflow-wrap:anywhere]"
                        >
                          <span className="font-semibold">
                            {comment.fromAgency ? `${comment.author} respondeu` : comment.author}:
                          </span>{' '}
                          {comment.text}
                          <span className="block text-xs text-slate-300">{comment.dateLabel}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                <p className="text-xs text-slate-300">{GALLERY_MESSAGES.proofNotice}</p>
              </div>
            </>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

function LightboxMedia({ item }: { item: LightboxItem }) {
  const { failed, imgRef, onError } = useImageFallback();
  if (item.proofUrl === null || failed) {
    return (
      <p className="max-w-sm px-6 text-center text-sm text-slate-200">
        {failed ? GALLERY_MESSAGES.reloadForImages : `${GALLERY_MESSAGES.preparing}…`}
      </p>
    );
  }
  if (item.kind === 'video') {
    return (
      // biome-ignore lint/a11y/useMediaCaption: export leve do vídeo da sessão, sem faixa de legenda (a agência não envia legenda)
      <video
        src={item.proofUrl}
        controls
        playsInline
        preload="metadata"
        className="max-h-[70dvh] w-full max-w-4xl"
        controlsList="nodownload"
        onContextMenu={(event) => event.preventDefault()}
      />
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: prova com marca d'água servida pela rota da sessão (sem otimização do Next).
    <img
      ref={imgRef}
      src={item.proofUrl}
      alt={`Foto ${item.number}, ${item.filename}`}
      draggable={false}
      onContextMenu={(event) => event.preventDefault()}
      onError={onError}
      className="max-h-[70dvh] max-w-full object-contain select-none [-webkit-touch-callout:none]"
    />
  );
}

const SHORTCUTS = GalleryCommentShortcut.values;

function CommentForm({
  item,
  onComment,
}: {
  item: LightboxItem;
  onComment: (
    item: LightboxItem,
    input: { shortcut: string | null; body: string | null },
  ) => Promise<string | null>;
}) {
  const [body, setBody] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyId = useId();
  const errorId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  async function send(input: { shortcut: string | null; body: string | null }) {
    if (pending) return;
    setPending(true);
    const problem = await onComment(item, input);
    setPending(false);
    setError(problem);
    if (problem === null && input.body !== null) {
      setBody('');
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = body.trim();
    if (text === '') {
      setError(GALLERY_MESSAGES.commentNeedsContent);
      textareaRef.current?.focus();
      return;
    }
    void send({ shortcut: null, body: text });
  }

  return (
    <section aria-labelledby={`${bodyId}-titulo`} data-testid="viewer-comment">
      <h2 id={`${bodyId}-titulo`} className="text-sm font-semibold">
        Pedir ajuste
      </h2>
      <div className="mt-2 flex flex-wrap gap-2">
        {SHORTCUTS.map((shortcut) => (
          <button
            key={shortcut}
            type="button"
            onClick={() => void send({ shortcut, body: null })}
            aria-busy={pending || undefined}
            className="min-h-11 rounded-full px-3 py-2 text-sm ring-1 ring-white/40 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-brand-400"
          >
            {GalleryCommentShortcut.label(shortcut)}
          </button>
        ))}
      </div>
      <form onSubmit={onSubmit} className="mt-3 space-y-2" noValidate>
        <label htmlFor={bodyId} className="block text-sm">
          Outro pedido…
        </label>
        <textarea
          ref={textareaRef}
          id={bodyId}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={GALLERY_LIMITS.commentMax}
          rows={2}
          className="block w-full rounded-lg bg-white px-3 py-2 text-slate-950 ring-1 ring-white/40 focus:ring-2 focus:ring-brand-400 focus-visible:outline-none"
          aria-invalid={error !== null ? true : undefined}
          aria-describedby={error !== null ? errorId : undefined}
        />
        <Button type="submit" variant="secondary" pending={pending} pendingLabel="Salvando…">
          Enviar pedido
        </Button>
      </form>
      {error !== null && (
        <Alert type="error" id={errorId} className="mt-2">
          {error}
        </Alert>
      )}
    </section>
  );
}
