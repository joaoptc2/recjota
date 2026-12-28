'use client';

import { CircleAlert, CircleCheck, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { buttonClasses, unavailableProps } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { MEDIA_ROUTES, UPLOAD_FILENAME_HEADER } from '@/shared/media-routes';
import {
  checkMediaFileBeforeUpload,
  humanSize,
  MEDIA_ACCEPT_ATTRIBUTE,
  MEDIA_MAX_UPLOAD_BYTES,
  MEDIA_UPLOAD_MESSAGES,
} from '@/shared/rules/media';

type UploadState = 'waiting' | 'uploading' | 'done' | 'duplicate' | 'error';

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
  duplicate?: boolean;
  /** ULID da mídia guardada (nova ou a duplicata que já existia). */
  ulid?: string;
}

/** Arquivos enviados ao mesmo tempo (os demais esperam na fila). */
const PARALLEL_UPLOADS = 2;

/**
 * Envia um arquivo ao route handler (corpo = o arquivo, nome no cabeçalho)
 * com XMLHttpRequest, que informa o progresso do envio (o `fetch` não).
 * Resposta que não é JSON (ex.: 413 de um proxy na frente) e falha de rede
 * viram mensagem que diz o que fazer.
 */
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
    request.onerror = () => resolve({ ok: false, message: MEDIA_UPLOAD_MESSAGES.network });
    request.onabort = () => resolve({ ok: false, message: MEDIA_UPLOAD_MESSAGES.network });
    request.onload = () => {
      try {
        const body = JSON.parse(request.responseText) as {
          ok: boolean;
          message: string;
          data?: { duplicate?: boolean; ulid?: string };
        };
        resolve({
          ok: body.ok,
          message: body.message,
          duplicate: body.data?.duplicate,
          ulid: body.data?.ulid,
        });
        return;
      } catch {
        // Corpo que não é JSON: cai na mensagem pelo status.
      }
      if (request.status === 413) {
        resolve({ ok: false, message: MEDIA_UPLOAD_MESSAGES.tooLarge });
      } else if (request.status === 401) {
        resolve({ ok: false, message: MEDIA_UPLOAD_MESSAGES.sessionExpired });
      } else {
        resolve({ ok: false, message: MEDIA_UPLOAD_MESSAGES.unexpected });
      }
    };
    request.send(file);
  });
}

/**
 * "Enviar arquivos" (MIDIA-032, MIDIA-190, MIDIA-191, MIDIA-375): escolher os
 * arquivos já envia. Cada arquivo vai numa requisição própria, com barra de
 * progresso e o resultado ao lado do nome — enviado, "já estava na
 * biblioteca" (duplicata, que no Laravel era silenciosa, MIDIA-242) ou o
 * erro com o que fazer —, e um arquivo recusado não impede os outros. No
 * Laravel só aparecia "Enviando e gerando miniaturas…" e a primeira
 * mensagem de erro (MIDIA-192), que ficava na tela até recarregar
 * (MIDIA-394): aqui cada envio substitui o resultado anterior. Antes de
 * enviar, o navegador confere o tamanho (até 100 MB) e o tipo informado; o
 * servidor confere tudo de novo, o tipo pela assinatura do arquivo.
 *
 * Dentro do composer (biblioteca em modo seleção), `onStored` recebe os
 * ULIDs guardados — inclusive o da duplicata que já existia — e a mídia
 * entra já escolhida no post (MIDIA-391; no Laravel o arquivo enviado
 * entrava na grade sem ser marcado); a tela não é recarregada.
 *
 * Com a biblioteca do post fechada (montada, escondida com `hidden`), o andamento e o resultado
 * do envio vão para `resultsOutlet`, o mesmo lugar das importações da nuvem, junto da mídia do
 * post (Fase E, ARQUITETURA §26 "Importação"): lá dentro, a recusa de um envio que terminava
 * com a biblioteca fechada ficava escondida e não era anunciada. A região viva vai junto (um
 * lugar só por vez); o foco fica onde a pessoa está (o botão da biblioteca), nada o move. Na
 * tela Biblioteca, sem `resultsOutlet`, tudo fica junto do botão "Enviar arquivos".
 */
export function MediaUploader({
  clientUlid,
  folderUlid,
  folderName,
  firstPageHref,
  onFirstPage,
  onStored,
  resultsOutlet = null,
  uploadUrl,
  buttonLabel = 'Enviar arquivos',
}: {
  clientUlid: string;
  folderUlid: string | null;
  folderName: string | null;
  /**
   * Onde mostrar o andamento e o resultado do envio enquanto o uploader está escondido (a
   * biblioteca do post fechada no composer). Nulo: junto do botão, como sempre.
   */
  resultsOutlet?: HTMLElement | null;
  /** Endereço da página 1 com os filtros atuais (o envio aparece no início). */
  firstPageHref?: string;
  onFirstPage?: boolean;
  onStored?: (ulids: string[]) => void;
  /**
   * Endereço do envio (padrão: o da biblioteca). A galeria manda o mesmo route handler com
   * `?galeria=` (e `papel=final` nas editadas): o servidor põe cada arquivo na galeria assim que
   * ele é guardado (ESPEC-FASES-2-4, F.9).
   */
  uploadUrl?: string;
  /** Texto do botão ("Enviar fotos", "Enviar fotos editadas"). */
  buttonLabel?: string;
}) {
  const router = useRouter();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [busy, setBusy] = useState(false);

  function update(key: string, patch: Partial<UploadItem>) {
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }

  async function start(files: File[]) {
    // Durante um envio o campo fica indisponível (o clique não abre o seletor).
    if (files.length === 0 || busy) {
      return;
    }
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
    const url = uploadUrl ?? MEDIA_ROUTES.upload(clientUlid, folderUlid);
    let stored = 0;
    const storedUlids: string[] = [];
    const worker = async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        const { file, item } = next;
        update(item.key, { state: 'uploading' });
        const outcome = await sendFile(url, file, (ratio) => update(item.key, { progress: ratio }));
        if (outcome.ok) {
          stored++;
          if (outcome.ulid !== undefined) {
            storedUlids.push(outcome.ulid);
          }
        }
        update(item.key, {
          progress: 1,
          state: outcome.ok ? (outcome.duplicate ? 'duplicate' : 'done') : 'error',
          message: outcome.message,
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_UPLOADS, queue.length) }, worker));
    setBusy(false);
    if (input.current) {
      input.current.value = '';
    }
    if (stored > 0) {
      if (onStored !== undefined) {
        onStored(storedUlids);
      } else if (onFirstPage || firstPageHref === undefined) {
        router.refresh();
      } else {
        router.replace(firstPageHref, { scroll: false });
      }
    }
  }

  // Junto do botão ou, com a biblioteca do post fechada, em `resultsOutlet` (um lugar só).
  const results = (
    <div aria-live="polite" className="min-w-0" data-testid="upload-area">
      {busy && (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400" role="status">
          Enviando e gerando miniaturas…
        </p>
      )}
      {items.length > 0 && (
        <ul className="mt-3 space-y-2" aria-label="Resultado do envio" data-testid="upload-results">
          {items.map((item) => (
            <li
              key={item.key}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate font-medium" title={item.name}>
                  {item.name}
                </span>
                <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">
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
                    item.state === 'error'
                      ? 'text-rose-700 dark:text-rose-300'
                      : 'text-emerald-700 dark:text-emerald-300',
                  )}
                  data-testid={item.state === 'error' ? 'upload-error' : 'upload-ok'}
                >
                  {item.state === 'error' ? (
                    <CircleAlert aria-hidden="true" size={14} className="mt-px shrink-0" />
                  ) : (
                    <CircleCheck aria-hidden="true" size={14} className="mt-px shrink-0" />
                  )}
                  {/*
                    O texto num elemento próprio que pode encolher e quebrar em qualquer
                    ponto: solto no flex, ele vira item anônimo com min-width:auto e um
                    nome longo sem espaço (o da duplicata) alargava a página a 390 px.
                  */}
                  <span className="min-w-0 [overflow-wrap:anywhere]">{item.message}</span>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={input}
          id={inputId}
          type="file"
          multiple
          accept={MEDIA_ACCEPT_ATTRIBUTE}
          // Durante o envio, indisponível sem largar o foco (o `disabled` o jogava no <body>
          // de quem escolheu os arquivos pelo teclado): o clique não abre o seletor.
          {...unavailableProps<HTMLInputElement>(busy)}
          className="peer sr-only"
          onChange={(event) => void start(Array.from(event.target.files ?? []))}
        />
        <label
          htmlFor={inputId}
          className={cn(
            buttonClasses('primary'),
            'cursor-pointer gap-2 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-600',
            busy && 'pointer-events-none opacity-60',
          )}
        >
          <Upload aria-hidden="true" size={16} strokeWidth={1.7} />
          {buttonLabel}
        </label>
        <p className="min-w-0 text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
          JPEG, PNG, WebP, GIF, MP4 ou MOV, até {MEDIA_MAX_UPLOAD_BYTES / (1024 * 1024)} MB cada
          {folderName === null ? '.' : `, na pasta "${folderName}".`}
        </p>
      </div>
      <noscript>
        <p className="mt-2 text-sm text-rose-700 dark:text-rose-300">
          Para enviar arquivos, ative o JavaScript do navegador e recarregue a página.
        </p>
      </noscript>
      {resultsOutlet === null ? results : createPortal(results, resultsOutlet)}
    </div>
  );
}
