'use client';

import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { DialogContent, DialogRoot } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import {
  GALLERY_CONNECTION_MESSAGES,
  GALLERY_MESSAGES,
  GALLERY_SUBMIT_CONNECTION_MESSAGES,
  GALLERY_VIEWER_FILTER_LABELS,
  type GallerySelectionSummary,
  type GalleryViewerData,
  galleryViewerHref,
  localSelectionSummary,
  nextSelectionPrompt,
} from '@/shared/galleries-view';
import { GALLERY_VIEWER_FIELDS as F } from '@/shared/schemas/galleries';
import { DeliveredPanel } from './delivered';
import { type LightboxItem, PhotoLightbox } from './photo-lightbox';
import { takeViewerHeadingFocus, useReturnFocus } from './return-focus';
import { ReviewSheet, type ReviewThumb } from './review-sheet';
import type { GalleryViewerActions } from './viewer-actions';
import { ViewerCard } from './viewer-card';

/**
 * A tela de quem escolhe (F.2.3 e F.2.4; `GalleryViewer` do F.6.3), a mesma no link e no portal:
 *
 * - topo: "GALERIA · 300 FOTOS", o título, o recado da agência e a faixa "Seu pacote inclui **25
 *   fotos**. Cada foto extra custa **R$ 40,00**." · "Escolha até **sex., 15/01, 18:00**" ·
 *   "Disponível até 15/03/2027"; o aviso da situação (prazo travado, escolha enviada, reaberta);
 * - quem sugere vê "Você pode sugerir fotos e pedir ajustes. Quem envia a escolha é Dra. Ana.";
 * - filtros no endereço (Todas, Destaques, Escolhidas, Não escolhidas, Sugeridas; Liberadas);
 * - a grade (2 colunas no celular, até 5 no desktop) com o coração otimista: muda na hora, e sem
 *   conexão volta ao que era com o aviso; a primeira foto além do pacote mostra o preço uma vez
 *   por visita; sem extras, no limite, a foto não entra (o texto diz o que fazer);
 * - a barra fixa "12 DE 25 INCLUÍDAS" (`aria-live`) com **Enviar minha escolha** → a revisão;
 * - depois da liberação, os downloads (foto a foto e o .zip).
 */
export function GalleryViewer({
  data,
  actions,
}: {
  data: GalleryViewerData;
  actions: GalleryViewerActions;
}) {
  const router = useRouter();
  const decider = data.role === 'decider';
  const canChange = data.selectionGallery && data.mode === 'selecting';
  const toggleKind: 'select' | 'suggest' | null = canChange
    ? decider
      ? 'select'
      : 'suggest'
    : null;

  // Estado local que a tela muda antes do servidor confirmar (e que a releitura substitui).
  const [selected, setSelected] = useState(() => selectionMap(data));
  const [suggested, setSuggested] = useState(
    () => new Set(data.items.filter((item) => item.suggestedByMe).map((item) => item.ulid)),
  );
  const [summary, setSummary] = useState<GallerySelectionSummary>(data.summary);
  const [extraComments, setExtraComments] = useState<Record<string, LightboxItem['comments']>>({});
  const [pendingItems, setPendingItems] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [extraPrompt, setExtraPrompt] = useState<string | null>(null);
  const extraAcknowledged = useRef(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewPending, setReviewPending] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  // Os diálogos abertos por estado devolvem o foco a quem os abriu (o coração, o "Enviar").
  const extraFocus = useReturnFocus();
  const reviewFocus = useReturnFocus();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Logo depois de entrar (cartão de entrada → grade), o foco vai para o título, se ninguém o
  // levou para outro lugar (revisão G13-05).
  useEffect(() => {
    if (!takeViewerHeadingFocus()) {
      return;
    }
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, []);

  // A releitura da página (envio, liberação, outra pessoa mudou algo) traz a verdade do servidor.
  useEffect(() => {
    setSelected(selectionMap(data));
    setSuggested(new Set(data.items.filter((item) => item.suggestedByMe).map((item) => item.ulid)));
    setSummary(data.summary);
    setExtraComments({});
  }, [data]);

  // "Abriu" nas visitas com o cookie (só o link; o GET não conta).
  const openAction = actions.open;
  useEffect(() => {
    if (openAction !== undefined) {
      void callActionSafely(() => openAction(), GALLERY_CONNECTION_MESSAGES);
    }
  }, [openAction]);

  const items: LightboxItem[] = useMemo(
    () =>
      data.items.map((item) => ({
        ...item,
        inSelection: selected.has(item.ulid),
        mySuggestion: suggested.has(item.ulid),
        comments: [...item.comments, ...(extraComments[item.ulid] ?? [])],
      })),
    [data.items, selected, suggested, extraComments],
  );

  const setPending = useCallback((ulid: string, on: boolean) => {
    setPendingItems((current) => {
      const next = new Set(current);
      if (on) next.add(ulid);
      else next.delete(ulid);
      return next;
    });
  }, []);

  const localSummary = useCallback(
    (count: number) =>
      localSelectionSummary(
        {
          selectionVersion: summary.selectionVersion,
          included: data.included,
          locked: summary.locked,
          allowExtras: data.allowExtras,
          extraPriceCents: data.extraPriceCents,
        },
        count,
      ),
    [
      summary.selectionVersion,
      summary.locked,
      data.included,
      data.allowExtras,
      data.extraPriceCents,
    ],
  );

  async function commitSelect(item: LightboxItem, on: boolean) {
    const before = { selected, summary };
    const next = new Map(selected);
    if (on)
      next.set(item.ulid, { number: item.number, filename: item.filename, gridUrl: item.gridUrl });
    else next.delete(item.ulid);
    setSelected(next);
    setSummary(localSummary(summary.selected + (on ? 1 : -1)));
    setPending(item.ulid, true);
    const formData = new FormData();
    formData.set(F.itemUlid, item.ulid);
    formData.set(F.selected, on ? 'true' : 'false');
    const result = await callActionSafely(
      () => actions.select(null, formData),
      GALLERY_CONNECTION_MESSAGES,
    );
    setPending(item.ulid, false);
    if (result.ok) {
      if (result.data !== undefined) setSummary(result.data.summary);
      setNotice(null);
      return;
    }
    setSelected(before.selected);
    setSummary(before.summary);
    setNotice({ type: 'error', text: result.message });
    if (result.status === 409 || result.status === 410 || result.status === 403) {
      router.refresh();
    }
  }

  function onToggle(item: LightboxItem) {
    if (toggleKind === 'suggest') {
      void commitSuggest(item, !item.mySuggestion);
      return;
    }
    if (toggleKind !== 'select') return;
    if (item.inSelection) {
      void commitSelect(item, false);
      return;
    }
    const prompt = nextSelectionPrompt({
      selected: summary.selected,
      included: data.included,
      allowExtras: data.allowExtras,
      extraPriceCents: data.extraPriceCents,
    });
    if (prompt === 'blocked') {
      setNotice({
        type: 'error',
        text: GALLERY_MESSAGES.noExtrasAtLimit(data.included ?? summary.selected),
      });
      return;
    }
    if (prompt === 'first_extra' && !extraAcknowledged.current) {
      extraFocus.capture();
      setExtraPrompt(item.ulid);
      return;
    }
    void commitSelect(item, true);
  }

  async function commitSuggest(item: LightboxItem, on: boolean) {
    const before = suggested;
    const next = new Set(suggested);
    if (on) next.add(item.ulid);
    else next.delete(item.ulid);
    setSuggested(next);
    setPending(item.ulid, true);
    const formData = new FormData();
    formData.set(F.itemUlid, item.ulid);
    formData.set(F.suggested, on ? 'true' : 'false');
    const result = await callActionSafely(
      () => actions.suggest(null, formData),
      GALLERY_CONNECTION_MESSAGES,
    );
    setPending(item.ulid, false);
    if (result.ok) {
      setNotice({ type: 'info', text: result.message ?? GALLERY_MESSAGES.suggestionSaved(on) });
      return;
    }
    setSuggested(before);
    setNotice({ type: 'error', text: result.message });
    if (result.status === 409 || result.status === 410 || result.status === 403) {
      router.refresh();
    }
  }

  async function commitComment(
    item: LightboxItem,
    input: { shortcut: string | null; body: string | null },
  ): Promise<string | null> {
    const formData = new FormData();
    formData.set(F.itemUlid, item.ulid);
    if (input.shortcut !== null) formData.set(F.shortcut, input.shortcut);
    if (input.body !== null) formData.set(F.body, input.body);
    const result = await callActionSafely(
      () => actions.comment(null, formData),
      GALLERY_CONNECTION_MESSAGES,
    );
    if (!result.ok) {
      return result.errors[F.body]?.[0] ?? result.message;
    }
    const text = (result.message ?? '').replace(/^Pedido salvo: /, '').replace(/\.$/, '');
    setExtraComments((current) => ({
      ...current,
      [item.ulid]: [
        ...(current[item.ulid] ?? []),
        { ulid: `novo-${Date.now()}`, author: 'Você', text, fromAgency: false, dateLabel: 'agora' },
      ],
    }));
    setNotice({ type: 'info', text: result.message ?? 'Pedido salvo.' });
    return null;
  }

  async function submit(acknowledgeExtras: boolean) {
    setReviewPending(true);
    setReviewError(null);
    const formData = new FormData();
    formData.set(F.expectedSelectionVersion, String(summary.selectionVersion));
    if (acknowledgeExtras) formData.set(F.acknowledgeExtras, 'on');
    formData.set(F.expectedIncludedCount, data.included === null ? '' : String(data.included));
    formData.set(
      F.expectedExtraPriceCents,
      data.extraPriceCents === null ? '' : String(data.extraPriceCents),
    );
    const result = await callActionSafely(
      () => actions.submit(null, formData),
      GALLERY_SUBMIT_CONNECTION_MESSAGES,
    );
    setReviewPending(false);
    if (result.ok) {
      setReviewOpen(false);
      setNotice({ type: 'info', text: result.message ?? GALLERY_MESSAGES.selectionNotOpen });
      router.refresh();
      return;
    }
    setReviewError(result.errors[F.acknowledgeExtras]?.[0] ?? result.message);
    if (result.status === 409 || result.status === 410) {
      router.refresh();
    }
  }

  const thumbs: ReviewThumb[] = [...selected.entries()]
    .map(([ulid, info]) => ({ ulid, ...info }))
    .sort((a, b) => a.number - b.number);
  const counts = {
    ...data.counts,
    escolhidas: summary.selected,
    'nao-escolhidas': Math.max(0, data.counts.todas - summary.selected),
  };
  const roundComments =
    data.roundComments +
    Object.values(extraComments).reduce((total, list) => total + list.length, 0);
  const showBar = data.selectionGallery && data.mode === 'selecting';
  const extraItem =
    extraPrompt === null ? undefined : items.find((item) => item.ulid === extraPrompt);

  return (
    <div className={cn('space-y-5', showBar && 'pb-36 sm:pb-28')} data-testid="gallery-viewer">
      <header className="space-y-3">
        <p className="eyebrow">{data.eyebrow}</p>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="scroll-mt-20 text-2xl font-semibold tracking-tight outline-none [overflow-wrap:anywhere] sm:text-3xl"
        >
          {data.title}
        </h1>
        {data.message !== null && (
          <p className="whitespace-pre-line text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
            {data.message}
          </p>
        )}
        <ul
          className="space-y-1 text-sm text-slate-800 dark:text-slate-200"
          data-testid="viewer-terms"
        >
          {data.packageBanner !== null ? (
            <li data-testid="viewer-package">{data.packageBanner}</li>
          ) : (
            data.packageIncluded !== null && (
              <li>
                Seu pacote inclui <strong>{data.packageIncluded}</strong>.
                {data.extraPrice !== null && (
                  <>
                    {' '}
                    Cada foto extra custa <strong>{data.extraPrice}</strong>.
                  </>
                )}
              </li>
            )
          )}
          {data.dueText !== null && (
            <li>
              Escolha até <strong>{data.dueText}</strong>
            </li>
          )}
          {data.availableUntil !== null && <li>Disponível até {data.availableUntil}</li>}
        </ul>
      </header>

      {data.notice !== null && (
        <Alert type={data.mode === 'submitted' ? 'success' : 'info'} data-testid="viewer-notice">
          {data.notice}
        </Alert>
      )}
      {data.selectionGallery && !decider && data.mode === 'selecting' && (
        <Alert type="info" live={false} data-testid="viewer-suggester">
          {GALLERY_MESSAGES.suggesterNotice(data.deciderName)}
        </Alert>
      )}

      <DeliveredPanel data={data} zipAction={actions.zip} />

      {data.filters.length > 1 && (
        <nav aria-label="Filtrar fotos" className="-mx-4 overflow-x-auto px-4">
          <ul className="flex w-max gap-2 pb-1">
            {data.filters.map((filter) => {
              const active = filter === data.filter;
              return (
                <li key={filter}>
                  <NextLink
                    href={galleryViewerHref(data.baseHref, { filtro: filter })}
                    scroll={false}
                    prefetch={false}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium whitespace-nowrap ring-1 ring-inset transition',
                      active
                        ? 'bg-slate-950 text-slate-50 ring-slate-950 dark:bg-slate-50 dark:text-slate-950 dark:ring-slate-50'
                        : 'bg-white text-slate-800 ring-slate-300 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800',
                    )}
                  >
                    {GALLERY_VIEWER_FILTER_LABELS[filter]} ({counts[filter]})
                  </NextLink>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      <div aria-live="polite" className="empty:hidden" data-testid="viewer-feedback">
        {notice !== null && (
          <Alert type={notice.type === 'error' ? 'error' : 'info'} live={false}>
            {notice.text}
          </Alert>
        )}
      </div>

      {items.length === 0 ? (
        <p
          className="card p-6 text-center text-sm text-slate-700 dark:text-slate-300"
          data-testid="viewer-empty"
        >
          {data.filter === 'escolhidas'
            ? 'Nenhuma foto na escolha ainda. Toque no coração de uma foto para incluí-la.'
            : data.filter === 'todas'
              ? `As fotos ainda estão sendo preparadas. Volte em alguns minutos ou fale com a ${data.agencyName}.`
              : 'Nenhuma foto neste filtro. Veja todas as fotos.'}
          {data.filter !== 'todas' && (
            <NextLink
              href={galleryViewerHref(data.baseHref, {})}
              className="mt-2 block font-medium underline"
              scroll={false}
              prefetch={false}
            >
              Ver todas as fotos
            </NextLink>
          )}
        </p>
      ) : (
        <ul
          className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4 xl:grid-cols-5"
          aria-label="Fotos da galeria"
          data-testid="viewer-grid"
        >
          {items.map((item, index) => (
            <li key={item.ulid} className="min-w-0">
              <ViewerCard
                item={item}
                toggle={toggleKind}
                pending={pendingItems.has(item.ulid)}
                onOpen={() => setLightbox(index)}
                onToggle={() => onToggle(item)}
              />
            </li>
          ))}
        </ul>
      )}

      {data.totalPages > 1 && (
        <nav
          aria-label="Páginas de fotos"
          className="flex items-center justify-between gap-3 text-sm"
        >
          {data.page > 1 ? (
            <NextLink
              href={galleryViewerHref(data.baseHref, {
                filtro: data.filter,
                pagina: data.page - 1,
              })}
              className="btn-secondary min-h-11"
              prefetch={false}
            >
              Anterior
            </NextLink>
          ) : (
            <span />
          )}
          <span>
            Página {data.page} de {data.totalPages}
          </span>
          {data.page < data.totalPages ? (
            <NextLink
              href={galleryViewerHref(data.baseHref, {
                filtro: data.filter,
                pagina: data.page + 1,
              })}
              className="btn-secondary min-h-11"
              prefetch={false}
            >
              Próxima
            </NextLink>
          ) : (
            <span />
          )}
        </nav>
      )}

      <PhotoLightbox
        items={items}
        index={lightbox}
        total={data.counts.todas}
        toggle={toggleKind}
        canComment={canChange}
        pendingToggle={lightbox !== null && pendingItems.has(items[lightbox]?.ulid ?? '')}
        onIndexChange={setLightbox}
        onClose={() => setLightbox(null)}
        onToggle={onToggle}
        onComment={commitComment}
      />

      <DialogRoot
        open={extraItem !== undefined}
        onOpenChange={(open) => {
          if (!open) setExtraPrompt(null);
        }}
      >
        {extraItem !== undefined && (
          <DialogContent
            title="Foto extra"
            description={GALLERY_MESSAGES.firstExtra(data.included ?? 0, data.extraPriceCents ?? 0)}
            onCloseAutoFocus={extraFocus.onCloseAutoFocus}
          >
            <div
              className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"
              data-testid="viewer-extra"
            >
              <Button
                type="button"
                variant="secondary"
                onClick={() => setExtraPrompt(null)}
                className="min-h-11"
              >
                Agora não
              </Button>
              <Button
                type="button"
                className="min-h-11"
                onClick={() => {
                  extraAcknowledged.current = true;
                  setExtraPrompt(null);
                  void commitSelect(extraItem, true);
                }}
              >
                Incluir como extra
              </Button>
            </div>
          </DialogContent>
        )}
      </DialogRoot>

      {showBar && (
        <div
          className={cn(
            'fixed inset-x-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95',
            data.channel === 'portal'
              ? 'bottom-[calc(var(--spacing-bottomnav)+env(safe-area-inset-bottom))] sm:bottom-0'
              : 'bottom-0 pb-safe',
          )}
          data-gallery-bar=""
          data-testid="viewer-bar"
        >
          <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p
              aria-live="polite"
              className="font-mono text-sm font-semibold tracking-[0.12em] uppercase [overflow-wrap:anywhere]"
              data-testid="viewer-counter"
            >
              {summary.counterText}
            </p>
            {decider ? (
              <Button
                type="button"
                className="min-h-11 w-full sm:w-auto"
                onClick={() => {
                  if (summary.selected === 0) {
                    setNotice({ type: 'error', text: GALLERY_MESSAGES.submitNeedsItems });
                    return;
                  }
                  setReviewError(null);
                  reviewFocus.capture();
                  setReviewOpen(true);
                }}
                data-testid="viewer-send"
              >
                Enviar minha escolha
              </Button>
            ) : (
              <p className="text-sm text-slate-700 dark:text-slate-300">
                Quem envia a escolha é {data.deciderName}.
              </p>
            )}
          </div>
        </div>
      )}

      {decider && (
        <ReviewSheet
          open={reviewOpen}
          onOpenChange={setReviewOpen}
          thumbs={thumbs}
          included={data.included}
          allowExtras={data.allowExtras}
          extraPriceCents={data.extraPriceCents}
          comments={roundComments}
          agencyName={data.agencyName}
          pending={reviewPending}
          error={reviewError}
          onSubmit={(acknowledged) => void submit(acknowledged)}
          onCloseAutoFocus={reviewFocus.onCloseAutoFocus}
        />
      )}
    </div>
  );
}

function selectionMap(
  data: GalleryViewerData,
): Map<string, { number: number; filename: string; gridUrl: string | null }> {
  return new Map(
    data.selectedItems.map((item) => [
      item.ulid,
      { number: item.number, filename: item.filename, gridUrl: item.gridUrl },
    ]),
  );
}
