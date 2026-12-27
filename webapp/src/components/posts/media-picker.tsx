'use client';

import { Check, ImageOff, LoaderCircle, Search } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloudPicker } from '@/components/media/cloud-picker';
import { MediaUploader } from '@/components/media/media-uploader';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Input, Select } from '@/components/ui/form';
import type { CloudPickerData } from '@/shared/cloud-view';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import { type ComposerMedia, type MediaPickerPage, POST_ROUTES } from '@/shared/posts-view';
import { MEDIA_SEARCH_MAX } from '@/shared/rules/media';

/**
 * Biblioteca em modo seleção, dentro do composer (MIDIA-033, MIDIA-038,
 * TELAS-143). Clicar numa mídia (ou Enter/Espaço) a põe no post, na ordem
 * de escolha, ou a tira; a escolhida tem borda, "✓" e a posição. Sem
 * "Excluir" aqui. A busca e o tipo funcionam como na biblioteca. O envio de
 * arquivos fica disponível para quem pode enviar, e o arquivo enviado entra
 * já escolhido (MIDIA-391).
 *
 * Fica dentro do formulário do composer: o Enter na busca só busca (o
 * composer não deixa o Enter de nenhum campo de linha única enviar o
 * formulário, que seria o "Salvar rascunho").
 *
 * Diferença do Laravel (MIDIA-256, POSTS-244, POSTS-338): lá a escolha na
 * biblioteca emitia um evento que ninguém ouvia e nenhum caminho de tela
 * punha mídia no post; aqui a escolha muda as mídias do post na hora.
 */

/**
 * `loading` guarda a página que estava na tela: a grade e as setas de página continuam
 * montadas enquanto a próxima chega (desmontadas, levavam junto o foco de quem passou de
 * página pelo teclado, que caía no <body>).
 */
type LoadState =
  | { kind: 'loading'; previous: MediaPickerPage | null }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; page: MediaPickerPage };

const SEARCH_DELAY_MS = 300;

export const PICKER_MESSAGES = Object.freeze({
  failed:
    'Não foi possível carregar a biblioteca agora. Verifique a conexão e clique em "Tentar de novo".',
  emptyLibrary:
    'Nenhum arquivo na biblioteca deste cliente ainda. Envie imagens e vídeos aqui mesmo, ou pela tela Biblioteca.',
  /**
   * O arquivo entrou na biblioteca (envio ou importação da nuvem), mas a leitura que o põe no
   * post não chegou (sem conexão, B-20).
   */
  storedNotAdded:
    'O arquivo entrou na biblioteca, mas não deu para colocá-lo no post agora. Confira a conexão e escolha o arquivo na lista abaixo.',
  /** O mesmo, com a biblioteca do post fechada (o aviso aparece junto da mídia do post, M19). */
  storedNotAddedClosed:
    'O arquivo entrou na biblioteca, mas não deu para colocá-lo no post agora. Confira a conexão, abra "Escolher da biblioteca" e escolha o arquivo lá.',
});

/**
 * A recusa que a tela mostra como veio: o texto do servidor (`body.message`)
 * ou o padrão. Qualquer outro erro (a rejeição do `fetch` sem rede, que traz o
 * texto técnico do navegador em inglês, "Failed to fetch") vira o texto
 * padrão, em pt-BR (B-20).
 */
class PickerLoadError extends Error {}

async function fetchPicker(query: URLSearchParams, signal: AbortSignal): Promise<MediaPickerPage> {
  let response: Response;
  try {
    response = await fetch(`${POST_ROUTES.picker}?${query.toString()}`, {
      headers: { Accept: 'application/json' },
      signal,
      cache: 'no-store',
    });
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    throw new PickerLoadError(PICKER_MESSAGES.failed);
  }
  const body = (await response.json().catch(() => null)) as {
    ok: boolean;
    message?: string;
    data?: MediaPickerPage;
  } | null;
  if (body?.ok && body.data) {
    return body.data;
  }
  throw new PickerLoadError(body?.message ?? PICKER_MESSAGES.failed);
}

/** O texto da falha para a tela: só o que veio do servidor; o resto, o padrão. */
function pickerFailureMessage(error: unknown): string {
  return error instanceof PickerLoadError ? error.message : PICKER_MESSAGES.failed;
}

function StoredNotice({ message }: { message: string }) {
  return (
    <p
      className="text-sm text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300"
      role="alert"
      data-testid="picker-stored-notice"
    >
      {message}
    </p>
  );
}

export function MediaPicker({
  clientUlid,
  selected,
  onToggle,
  canUpload,
  cloud = null,
  cloudImportsOutlet = null,
}: {
  clientUlid: string;
  /** ULIDs escolhidos, na ordem do post. */
  selected: readonly string[];
  onToggle: (media: ComposerMedia) => void;
  canUpload: boolean;
  /** Seletor da nuvem do cliente (o que entra vai direto para o post, como o envio). */
  cloud?: CloudPickerData | null;
  /**
   * Com a biblioteca do post fechada (montada, escondida): onde o seletor da nuvem mostra as
   * importações e o aviso "sem conexão", fora do contêiner escondido (`CloudPicker`), onde o
   * envio de arquivos mostra o andamento e as recusas (`MediaUploader`, Fase E) e onde aparece
   * o aviso de que o arquivo que entrou na biblioteca não foi para o post (M19).
   */
  cloudImportsOutlet?: HTMLElement | null;
}) {
  const searchId = useId();
  const typeId = useId();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [type, setType] = useState('todos');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [state, setState] = useState<LoadState>({ kind: 'loading', previous: null });
  /** O arquivo enviado aqui que não entrou no post (a leitura dele falhou). */
  const [storedNotice, setStoredNotice] = useState<string | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const queryRef = useRef(query);
  queryRef.current = query;

  // A busca vai ao servidor 300 ms depois de parar de digitar (como na biblioteca). Só a
  // busca que mudou volta à página 1: na abertura (e depois do Enter, que já buscou) o
  // temporizador não tem o que aplicar, e a "Próxima" usada nesses 300 ms era desfeita (a
  // página voltava sozinha para a 1).
  useEffect(() => {
    const next = search.trim();
    const timer = setTimeout(() => {
      if (next !== queryRef.current) {
        setQuery(next);
        setPage(1);
      }
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reload` refaz a busca de propósito ("Tentar de novo", arquivo enviado)
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ cliente: clientUlid, pagina: String(page) });
    if (query !== '') params.set('busca', query);
    if (type !== 'todos') params.set('tipo', type);
    setState((current) => ({
      kind: 'loading',
      previous:
        current.kind === 'ready'
          ? current.page
          : current.kind === 'loading'
            ? current.previous
            : null,
    }));
    fetchPicker(params, controller.signal)
      .then((data) => setState({ kind: 'ready', page: data }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'error', message: pickerFailureMessage(error) });
        }
      });
    return () => controller.abort();
  }, [clientUlid, query, type, page, reload]);

  // Arquivo enviado aqui: recarrega a página 1 e põe no post o que ainda não está.
  const onStored = useCallback(
    (ulids: string[]) => {
      setPage(1);
      setReload((value) => value + 1);
      setStoredNotice(null);
      const missing = ulids.filter((ulid) => !selectedRef.current.includes(ulid));
      if (missing.length === 0) {
        return;
      }
      const params = new URLSearchParams({ cliente: clientUlid });
      params.set('ids', missing.join(','));
      fetchPicker(params, new AbortController().signal)
        .then((data) => {
          for (const item of data.items) {
            if (!selectedRef.current.includes(item.ulid)) {
              onToggle(item);
            }
          }
        })
        // Antes a falha era engolida: o arquivo enviado não entrava no post e nada avisava.
        .catch(() => setStoredNotice(PICKER_MESSAGES.storedNotAdded));
    },
    [clientUlid, onToggle],
  );

  const loading = state.kind === 'loading';
  const shown =
    state.kind === 'ready' ? state.page : state.kind === 'loading' ? state.previous : null;

  return (
    <div className="space-y-3" data-testid="media-picker">
      {canUpload && (
        <MediaUploader
          clientUlid={clientUlid}
          folderUlid={null}
          folderName={null}
          // Envio pelo composer: área Calendário e posts (ESPEC-FASE-5, P-D6, `?origem=post`).
          uploadUrl={MEDIA_ROUTES.upload(clientUlid, null, 'post')}
          onStored={onStored}
          resultsOutlet={cloudImportsOutlet}
        />
      )}
      {cloud !== null && (
        <CloudPicker data={cloud} onImported={onStored} importsOutlet={cloudImportsOutlet} />
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <div className="relative">
          <label htmlFor={searchId} className="sr-only">
            Buscar na biblioteca
          </label>
          <Search
            aria-hidden="true"
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
          />
          <Input
            id={searchId}
            type="search"
            value={search}
            maxLength={MEDIA_SEARCH_MAX}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              // A biblioteca fica dentro do <form> do composer: o Enter, gesto natural
              // de buscar, busca na hora (sem esperar a pausa). O envio implícito do
              // formulário ("Salvar rascunho") ele já não faz: o composer o bloqueia em
              // todo campo de linha única (preventImplicitSubmit).
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                setQuery(search.trim());
                setPage(1);
              }
            }}
            enterKeyHint="search"
            placeholder="nome do arquivo"
            className="pl-9"
          />
        </div>
        <div>
          <label htmlFor={typeId} className="sr-only">
            Tipo de arquivo
          </label>
          <Select
            id={typeId}
            value={type}
            onChange={(event) => {
              setType(event.target.value);
              setPage(1);
            }}
          >
            <option value="todos">Todos</option>
            <option value="imagem">Imagens</option>
            <option value="video">Vídeos</option>
          </Select>
        </div>
      </div>

      {storedNotice !== null &&
        // Com a biblioteca fechada, junto da mídia do post (o mesmo lugar das importações da
        // nuvem): lá dentro, escondido, a importação que terminou com a biblioteca fechada
        // mostrava fora só "entrou na biblioteca", e nada dizia que não foi para o post (M19).
        // Um lugar ou outro, nunca os dois.
        (cloudImportsOutlet === null ? (
          <StoredNotice message={storedNotice} />
        ) : (
          createPortal(
            <StoredNotice message={PICKER_MESSAGES.storedNotAddedClosed} />,
            cloudImportsOutlet,
          )
        ))}
      <div aria-live="polite" aria-busy={state.kind === 'loading' || undefined}>
        {state.kind === 'loading' && (
          <p
            className="flex items-center gap-2 py-4 text-sm text-slate-500 dark:text-slate-400"
            role="status"
          >
            <LoaderCircle aria-hidden="true" size={16} className="animate-spin" />
            Carregando a biblioteca…
          </p>
        )}
        {state.kind === 'error' && (
          <div className="space-y-2 py-2 text-sm text-rose-700 dark:text-rose-300" role="alert">
            <p className="[overflow-wrap:anywhere]">{state.message}</p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setReload((value) => value + 1)}
            >
              Tentar de novo
            </Button>
          </div>
        )}
        {state.kind === 'ready' && state.page.items.length === 0 && (
          <p className="py-4 text-sm text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
            {query !== '' || type !== 'todos'
              ? `Nenhum arquivo encontrado${query !== '' ? ` com "${query}" no nome` : ''}. Mude a busca ou o tipo.`
              : PICKER_MESSAGES.emptyLibrary}
          </p>
        )}
        {shown !== null && shown.items.length > 0 && (
          <>
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Mídias da biblioteca">
              {shown.items.map((item) => {
                const position = selected.indexOf(item.ulid);
                const chosen = position >= 0;
                return (
                  <li key={item.ulid} className="min-w-0">
                    <button
                      type="button"
                      aria-pressed={chosen}
                      onClick={() => onToggle(item)}
                      title={item.filename}
                      data-testid="picker-item"
                      className={cn(
                        'relative block aspect-square w-full overflow-hidden rounded-lg border-2 bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:bg-slate-800',
                        chosen ? 'border-brand-600' : 'border-transparent',
                      )}
                    >
                      {item.thumbUrl !== null ? (
                        // biome-ignore lint/performance/noImgElement: miniatura autenticada (rota com a policy)
                        <img
                          src={item.thumbUrl}
                          alt=""
                          loading="lazy"
                          className="size-full object-cover"
                        />
                      ) : (
                        <span className="flex size-full flex-col items-center justify-center gap-1 p-1 text-[11px] text-slate-600 dark:text-slate-400">
                          {item.processingStatus === 'pending' ? (
                            <LoaderCircle aria-hidden="true" size={18} className="animate-spin" />
                          ) : (
                            <ImageOff aria-hidden="true" size={18} />
                          )}
                          {item.processingStatus === 'pending' ? 'Processando…' : 'Sem miniatura'}
                        </span>
                      )}
                      <span className="sr-only">
                        {item.filename}
                        {chosen ? ` (escolhida, posição ${position + 1})` : ''}
                      </span>
                      {chosen && (
                        <span className="absolute right-1 top-1 flex items-center gap-0.5 rounded-full bg-brand-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          <Check aria-hidden="true" size={12} />
                          {position + 1}
                        </span>
                      )}
                    </button>
                    <p
                      className="mt-1 truncate text-[11px] text-slate-500 dark:text-slate-400"
                      title={item.filename}
                    >
                      {item.filename}
                    </p>
                  </li>
                );
              })}
            </ul>
            {shown.totalPages > 1 && (
              // Na primeira ou na última página (e enquanto a próxima carrega), a seta fica
              // indisponível sem sair do foco: quem chega à última pelo teclado continua nela.
              <div className="mt-3 flex items-center justify-between gap-2 text-sm">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={loading || shown.page <= 1}
                  focusableWhenDisabled
                  onClick={() => setPage(shown.page - 1)}
                >
                  Anterior
                </Button>
                <span className="text-slate-500 dark:text-slate-400" data-testid="picker-page">
                  Página {shown.page} de {shown.totalPages}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={loading || shown.page >= shown.totalPages}
                  focusableWhenDisabled
                  onClick={() => setPage(shown.page + 1)}
                >
                  Próxima
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
