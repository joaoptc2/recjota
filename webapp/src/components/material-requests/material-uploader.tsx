'use client';

import { CircleAlert, CircleCheck, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { buttonClasses, unavailableProps } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { UPLOAD_FILENAME_HEADER } from '@/shared/media-routes';
import { MATERIAL_MESSAGES } from '@/shared/rules/material-requests';
import {
  checkMediaFileBeforeUpload,
  humanSize,
  MEDIA_ACCEPT_ATTRIBUTE,
  MEDIA_MAX_UPLOAD_BYTES,
  MEDIA_UPLOAD_MESSAGES,
} from '@/shared/rules/media';

type UploadState = 'waiting' | 'uploading' | 'done' | 'error' | 'skipped';

interface UploadItem {
  key: string;
  name: string;
  size: number;
  progress: number;
  state: UploadState;
  message?: string;
}

interface UploadOutcome {
  ok: boolean;
  message: string;
  /** Falha de rede (o sinal caiu): os seguintes nem são tentados. */
  network?: boolean;
  status: number;
}

/** O envio parou de vez para os seguintes (limite do item, do pedido ou da hora; sessão). */
const STOP_STATUSES = new Set([401, 403, 409, 413, 429]);

function sendFile(url: string, file: File, onProgress: (ratio: number) => void) {
  return new Promise<UploadOutcome>((resolve) => {
    const request = new XMLHttpRequest();
    request.open('POST', url);
    request.setRequestHeader('Accept', 'application/json');
    request.setRequestHeader(UPLOAD_FILENAME_HEADER, encodeURIComponent(file.name));
    request.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(event.loaded / event.total);
      }
    };
    const dropped = () =>
      resolve({
        ok: false,
        message: MATERIAL_MESSAGES.connectionDropped,
        network: true,
        status: 0,
      });
    request.onerror = dropped;
    request.onabort = dropped;
    request.ontimeout = dropped;
    request.onload = () => {
      try {
        const body = JSON.parse(request.responseText) as { ok: boolean; message: string };
        resolve({ ok: body.ok, message: body.message, status: request.status });
        return;
      } catch {
        // Corpo que não é JSON (proxy na frente): mensagem pelo status.
      }
      if (request.status === 413) {
        resolve({ ok: false, message: MEDIA_UPLOAD_MESSAGES.tooLarge, status: 413 });
      } else if (request.status === 401) {
        resolve({ ok: false, message: MEDIA_UPLOAD_MESSAGES.sessionExpired, status: 401 });
      } else if (request.status === 0) {
        dropped();
      } else if (request.status >= 500) {
        // 502/503 do proxy na frente (deploy, servidor fora): para os seguintes também.
        resolve({
          ok: false,
          message: MEDIA_UPLOAD_MESSAGES.unexpected,
          network: true,
          status: request.status,
        });
      } else {
        resolve({ ok: false, message: MEDIA_UPLOAD_MESSAGES.unexpected, status: request.status });
      }
    };
    request.send(file);
  });
}

/**
 * "Enviar fotos" do item de um pedido de material (ESPEC-FASE-5, FA.5; trilha A2): escolher os
 * arquivos (no celular, a galeria ou a câmera do aparelho) já envia, um de cada vez, ao route
 * handler da mídia com `?pedido=` (`uploadUrl`). O andamento fica no próprio cartão do item, com
 * a barra de cada arquivo e o resultado ao lado do nome. Se o sinal cair no meio, o envio para e
 * diz o que fazer ("O envio parou por falta de conexão. Os arquivos que já subiram estão
 * salvos. Toque em Enviar fotos para mandar o resto."); limite atingido (do item, do pedido ou da
 * hora) também para os seguintes, com a mensagem do servidor. Com algum arquivo guardado, a
 * página é relida (a lista de arquivos do item aparece).
 */
export function MaterialUploader({
  uploadUrl,
  itemLabel,
  filesLeft,
  buttonLabel = 'Enviar fotos',
}: {
  uploadUrl: string;
  itemLabel: string;
  filesLeft: number;
  buttonLabel?: string;
}) {
  const router = useRouter();
  const inputId = useId();
  const hintId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  function update(key: string, patch: Partial<UploadItem>) {
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }

  async function start(files: File[]) {
    if (files.length === 0 || busy) {
      return;
    }
    setNotice(null);
    const batch = files.map((file, index) => {
      const problem = checkMediaFileBeforeUpload(file);
      const item: UploadItem = {
        key: `${Date.now()}-${index}`,
        name: file.name,
        size: file.size,
        progress: 0,
        state: problem === null ? 'waiting' : 'error',
        message: problem ?? undefined,
      };
      return { file, item };
    });
    setItems(batch.map((entry) => entry.item));
    const queue = batch.filter((entry) => entry.item.state === 'waiting');
    if (queue.length === 0) {
      return;
    }
    setBusy(true);
    let stored = 0;
    let stop: string | null = null;
    for (const { file, item } of queue) {
      if (stop !== null) {
        update(item.key, { state: 'skipped', message: 'Não enviado.' });
        continue;
      }
      update(item.key, { state: 'uploading' });
      const outcome = await sendFile(uploadUrl, file, (ratio) =>
        update(item.key, { progress: ratio }),
      );
      if (outcome.ok) {
        stored++;
      }
      update(item.key, {
        progress: 1,
        state: outcome.ok ? 'done' : 'error',
        message: outcome.message,
      });
      if (!outcome.ok && (outcome.network === true || STOP_STATUSES.has(outcome.status))) {
        stop = outcome.message;
      }
    }
    setBusy(false);
    setNotice(stop);
    if (input.current) {
      input.current.value = '';
    }
    if (stored > 0) {
      router.refresh();
    }
  }

  return (
    <div className="min-w-0">
      <input
        ref={input}
        id={inputId}
        type="file"
        multiple
        accept={MEDIA_ACCEPT_ATTRIBUTE}
        aria-describedby={hintId}
        {...unavailableProps<HTMLInputElement>(busy)}
        className="peer sr-only"
        onChange={(event) => void start(Array.from(event.target.files ?? []))}
      />
      <label
        htmlFor={inputId}
        aria-label={`${buttonLabel}: ${itemLabel}`}
        className={cn(
          buttonClasses('primary'),
          'min-h-11 w-full cursor-pointer gap-2 sm:w-auto peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-600',
          busy && 'pointer-events-none opacity-60',
        )}
      >
        <Upload aria-hidden="true" size={16} strokeWidth={1.7} />
        {busy ? 'Enviando…' : buttonLabel}
      </label>
      <p
        id={hintId}
        className="mt-1.5 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400"
      >
        Fotos ou vídeos (JPEG, PNG, WebP, GIF, MP4 ou MOV), até{' '}
        {MEDIA_MAX_UPLOAD_BYTES / (1024 * 1024)} MB cada. Cabem mais {filesLeft}{' '}
        {filesLeft === 1 ? 'arquivo' : 'arquivos'} neste item.
      </p>
      <noscript>
        <p className="mt-2 text-sm text-rose-700 dark:text-rose-300">
          Para enviar arquivos, ative o JavaScript do navegador e recarregue a página.
        </p>
      </noscript>
      <div aria-live="polite" className="min-w-0" data-testid="material-upload-area">
        {notice !== null && (
          <p
            className="mt-3 flex items-start gap-1.5 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:bg-rose-500/10 dark:text-rose-200"
            data-testid="material-upload-stopped"
          >
            <CircleAlert aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{notice}</span>
          </p>
        )}
        {items.length > 0 && (
          <ul className="mt-3 space-y-2" aria-label="Resultado do envio">
            {items.map((item) => (
              <li
                key={item.key}
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-medium" title={item.name}>
                    {item.name}
                  </span>
                  <span className="shrink-0 text-xs text-slate-600 dark:text-slate-400">
                    {humanSize(item.size)}
                  </span>
                </div>
                {(item.state === 'uploading' || item.state === 'waiting') && (
                  <progress
                    className="mt-1.5 h-1.5 w-full overflow-hidden rounded accent-brand-600"
                    max={1}
                    value={item.progress}
                    aria-label={`Envio de ${item.name}`}
                  >
                    {Math.round(item.progress * 100)}%
                  </progress>
                )}
                {item.message !== undefined && item.state !== 'uploading' && (
                  <p
                    className={cn(
                      'mt-1 flex items-start gap-1.5 text-xs',
                      item.state === 'done'
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : 'text-rose-700 dark:text-rose-300',
                    )}
                    data-testid={
                      item.state === 'done' ? 'material-upload-ok' : 'material-upload-error'
                    }
                  >
                    {item.state === 'done' ? (
                      <CircleCheck aria-hidden="true" size={14} className="mt-px shrink-0" />
                    ) : (
                      <CircleAlert aria-hidden="true" size={14} className="mt-px shrink-0" />
                    )}
                    <span className="min-w-0 [overflow-wrap:anywhere]">{item.message}</span>
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
