'use client';

import { Download } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import {
  GALLERY_CONNECTION_MESSAGES,
  GALLERY_MESSAGES,
  type GalleryViewerData,
} from '@/shared/galleries-view';
import type { GalleryViewerActions } from './viewer-actions';

/** Releituras da página enquanto o .zip é montado (a cada 15 s, por até 10 min). */
const ZIP_POLL_MS = 15_000;
const ZIP_POLL_MAX = 40;

/**
 * Downloads liberados (F.2.3, item 9): "Suas fotos estão liberadas." (galeria entregue), **Baixar
 * todas (.zip, cerca de 410 MB)**, a situação do arquivo (em preparo, pronto, falhou, com o que
 * fazer) e a dica do celular. Enquanto o .zip é montado, a página é relida de tempos em tempos
 * até ele ficar pronto (o link aparece sozinho). O download por foto fica em cada foto.
 */
export function DeliveredPanel({
  data,
  zipAction,
}: {
  data: GalleryViewerData;
  zipAction: GalleryViewerActions['zip'];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const delivery = data.delivery;
  const zip = delivery?.zip ?? null;

  // A situação nova do .zip (pronto, falhou) substitui o aviso do pedido.
  const zipStatus = zip?.status ?? null;
  useEffect(() => {
    if (zipStatus !== null) {
      setMessage(null);
    }
  }, [zipStatus]);

  useEffect(() => {
    if (zip?.status !== 'pending') return;
    let polls = 0;
    const timer = window.setInterval(() => {
      polls++;
      if (polls > ZIP_POLL_MAX) {
        window.clearInterval(timer);
        return;
      }
      router.refresh();
    }, ZIP_POLL_MS);
    return () => window.clearInterval(timer);
  }, [zip?.status, router]);

  if (delivery === null) {
    return null;
  }

  function requestZip() {
    startTransition(async () => {
      const result = await callActionSafely(() => zipAction(), GALLERY_CONNECTION_MESSAGES);
      setMessage(
        result.ok
          ? { type: 'info', text: result.message ?? GALLERY_MESSAGES.zipPreparingNoEmail }
          : { type: 'error', text: result.message },
      );
      if (result.ok) {
        router.refresh();
      }
    });
  }

  const label = `Baixar todas (.zip${delivery.sizeLabel === null ? '' : `, ${delivery.sizeLabel}`})`;
  // Só vídeos pelo link do master liberados: não há o que juntar no .zip (cada um baixa no botão).
  const zippable = delivery.releasedCount > delivery.linkOnlyCount;
  return (
    <section
      className="card space-y-3 p-4"
      aria-labelledby="entrega-titulo"
      data-testid="viewer-delivery"
    >
      <h2 id="entrega-titulo" className="text-lg font-semibold tracking-tight">
        {data.mode === 'delivered'
          ? GALLERY_MESSAGES.deliveredTitle
          : delivery.releasedCount === 1
            ? '1 foto liberada para baixar'
            : `${delivery.releasedCount} fotos liberadas para baixar`}
      </h2>
      <p className="text-sm text-slate-700 dark:text-slate-300">
        {GALLERY_MESSAGES.mobileDownloadTip}
      </p>
      {delivery.linkOnlyCount > 0 && (
        <p
          className="text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300"
          data-testid="viewer-zip-links"
        >
          {GALLERY_MESSAGES.zipLinksNotice(delivery.linkOnlyCount)}
        </p>
      )}
      {!zippable ? null : zip?.status === 'ready' && zip.url !== null ? (
        <a
          href={zip.url}
          download
          className="btn-primary min-h-11 w-full sm:w-auto"
          data-testid="viewer-zip-ready"
        >
          <Download aria-hidden="true" size={18} strokeWidth={1.8} />
          Baixar o arquivo .zip
        </a>
      ) : zip?.status === 'pending' ? null : (
        <Button
          type="button"
          variant={zip?.status === 'failed' ? 'secondary' : 'primary'}
          pending={pending}
          pendingLabel="Pedindo o arquivo…"
          onClick={requestZip}
          className="min-h-11 w-full sm:w-auto"
          data-testid="viewer-zip"
        >
          {zip?.status === 'failed' ? 'Tentar de novo' : label}
        </Button>
      )}
      <div aria-live="polite" className="empty:hidden">
        {zip !== null && zip.status !== 'ready' && message === null && (
          <Alert
            type={zip.status === 'failed' ? 'error' : 'info'}
            live={false}
            data-testid="viewer-zip-status"
          >
            {zip.message}
          </Alert>
        )}
        {message !== null && (
          <Alert type={message.type} live={false} data-testid="viewer-zip-status">
            {message.text}
          </Alert>
        )}
      </div>
    </section>
  );
}
