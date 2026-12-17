'use client';

import { File, Film, Folder, Image as ImageIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { importarDaNuvem, listarPastaDaNuvem, situacaoDaImportacao } from '@/app/_actions/cloud';
import { callActionSafely } from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import type {
  CloudImportStatus,
  CloudItemView,
  CloudListing,
  CloudPickerData,
  CloudPickerProvider,
} from '@/shared/cloud-view';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import { CLOUD_CONNECTION_MESSAGES, CLOUD_MESSAGES, CLOUD_ROUTES } from '@/shared/rules/cloud';

/**
 * Seletor de nuvem dentro da biblioteca (`CloudPicker` do Laravel, MIDIA-090 a MIDIA-097,
 * MIDIA-196 a MIDIA-204, MIDIA-350, MIDIA-395, MIDIA-396; ARQUITETURA, seção 26).
 *
 * - Um botão por provedor: "Escolher do {provedor}" (vira "Fechar {provedor}", com
 *   `aria-expanded`) quando há conexão, ou "Conectar {provedor}" para quem pode conectar.
 * - Aberto: a conta (seletor com " (reconectar)" quando há mais de uma), a trilha de pastas e
 *   a lista, sempre pela Server Action que autoriza de novo; o erro da listagem aparece junto
 *   da lista (MIDIA-395). Google: "Abrir o Google Drive" busca o token na hora, **da conta
 *   escolhida naquele momento** (MIDIA-396), e o Picker importa todos os escolhidos de uma vez.
 * - Importar enfileira um job por arquivo e mostra o resultado de cada um (MIDIA-350): a tela
 *   consulta a situação até terminar e então relê a grade (no Google, também a lista "o que já
 *   foi escolhido"). Sem resposta em ~4 min, o arquivo sai de "Importando…" com o que fazer.
 *   A lista das importações e a consulta ficam no `CloudPicker`, não no painel do provedor:
 *   fechar o painel (ou abrir o do outro provedor) com importação pendente não perde o
 *   resultado — a mídia ainda entra no post (composer) ou na grade (biblioteca), e a lista
 *   continua visível abaixo dos botões. Com o seletor escondido (a biblioteca do post fechada
 *   no composer), a lista e o aviso "sem conexão" vão para `importsOutlet`, fora do contêiner
 *   escondido: a falha continua visível e anunciada, e há sempre um lugar só com a lista.
 * - Renovação recusada (na lista ou no token do Picker): a conexão vira "precisa ser refeita"
 *   na hora, com "Reconectar" (MIDIA-395), sem esperar a página recarregar.
 * - Toda chamada passa pela borda de conexão (queda de rede vira aviso, não "Erro 500"),
 *   inclusive a consulta da situação; o foco nunca cai no `<body>` (os botões continuam
 *   montados; entrar numa pasta ou voltar pela trilha leva o foco ao nível atual; a caixa de
 *   reconexão recebe o foco quando o controle focado some).
 */

const POLL_MS = 1500;
/** Sem resposta do worker depois disso, o arquivo deixa de aparecer como "Importando…". */
const POLL_LIMIT_MS = 4 * 60_000;
const GOOGLE_API_JS = 'https://apis.google.com/js/api.js';

interface GooglePickerApi {
  picker: {
    DocsView: new (
      viewId: unknown,
    ) => {
      setIncludeFolders(value: boolean): unknown;
      setSelectFolderEnabled(value: boolean): unknown;
    };
    ViewId: { DOCS_IMAGES_AND_VIDEOS: unknown };
    PickerBuilder: new () => PickerBuilder;
    Feature: { MULTISELECT_ENABLED: unknown };
    Action: { PICKED: string };
  };
}
interface PickerBuilder {
  setOAuthToken(token: string): PickerBuilder;
  setLocale(locale: string): PickerBuilder;
  addView(view: unknown): PickerBuilder;
  enableFeature(feature: unknown): PickerBuilder;
  setCallback(
    callback: (data: { action: string; docs?: Array<{ id: string; name?: string }> }) => void,
  ): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  build(): { setVisible(visible: boolean): void };
}
type WindowWithGoogle = Window & {
  gapi?: { load(name: string, options: { callback: () => void; onerror: () => void }): void };
  google?: GooglePickerApi;
};

let googleScript: Promise<void> | null = null;

function loadGoogleApi(): Promise<void> {
  const win = window as WindowWithGoogle;
  if (win.gapi !== undefined) {
    return Promise.resolve();
  }
  googleScript ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GOOGLE_API_JS;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      googleScript = null;
      script.remove();
      reject(new Error(CLOUD_MESSAGES.pickerScriptFailed));
    };
    document.head.appendChild(script);
  });
  return googleScript;
}

function ItemIcon({ kind }: { kind: CloudItemView['kind'] }) {
  const props = {
    size: 16,
    strokeWidth: 1.7,
    'aria-hidden': true,
    className: 'shrink-0 text-slate-500 dark:text-slate-400',
  } as const;
  if (kind === 'folder') return <Folder {...props} />;
  if (kind === 'video') return <Film {...props} />;
  if (kind === 'image') return <ImageIcon {...props} />;
  return <File {...props} />;
}

interface Crumb {
  id: string | null;
  name: string;
}

/** ULIDs das mídias prontas (importadas agora ou que já estavam na biblioteca). */
function readyAssets(statuses: readonly CloudImportStatus[]): string[] {
  return statuses.flatMap((status) =>
    status.state === 'imported' || status.state === 'already' ? [status.assetUlid] : [],
  );
}

interface TrackedImport {
  id: string;
  provider: CloudProvider;
  /** Nome conhecido na tela (lista ou Picker), até o servidor informar o dele. */
  hint: string | null;
  status: CloudImportStatus;
  /** `Date.now()` do pedido: passado o limite, a tela para de esperar por ele. */
  startedAt: number;
}

function ProviderPanel({
  provider,
  folderUlid,
  onTrack,
  pending,
  readyTick,
}: {
  provider: CloudPickerProvider;
  folderUlid: string | null;
  /** Entrega ao `CloudPicker` as importações pedidas (ele consulta e mostra o resultado). */
  onTrack: (statuses: CloudImportStatus[], hints: Array<string | null>) => void;
  /** Há importação deste provedor esperando o worker (o vazio da lista fica escondido). */
  pending: boolean;
  /** Muda quando importações deste provedor terminam com mídia pronta. */
  readyTick: number;
}) {
  const accountId = useId();
  // Conexões que perderam o acesso nesta tela (renovação recusada na lista ou no token do
  // Picker): passam a "precisa ser refeita" na hora, com o motivo, sem recarregar a página.
  const [lostAccess, setLostAccess] = useState<Record<string, string>>({});
  const connections = useMemo(
    () =>
      provider.connections.map((c) => {
        const lost = lostAccess[c.ulid];
        return lost === undefined ? c : { ...c, needsReconnection: true, lastError: lost };
      }),
    [provider.connections, lostAccess],
  );
  const firstHealthy = connections.find((c) => !c.needsReconnection) ?? connections[0];
  const [connectionUlid, setConnectionUlid] = useState(firstHealthy?.ulid ?? '');
  const connection = connections.find((c) => c.ulid === connectionUlid) ?? firstHealthy;
  const activeUlid = connection?.ulid ?? null;
  const activeBroken = connection?.needsReconnection ?? true;
  const [crumbs, setCrumbs] = useState<Crumb[]>([{ id: null, name: 'Início' }]);
  const [listing, setListing] = useState<CloudListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const currentRef = useRef<HTMLSpanElement>(null);
  const brokenRef = useRef<HTMLDivElement>(null);
  const focusCurrent = useRef(false);
  const isGoogle = provider.provider === CloudProvider.GoogleDrive;
  const folderId = crumbs[crumbs.length - 1]?.id ?? null;

  const markLost = useCallback((ulid: string, message: string) => {
    setLostAccess((current) => ({ ...current, [ulid]: message }));
  }, []);

  const load = useCallback(async () => {
    if (activeUlid === null || activeBroken) {
      setListing(null);
      return;
    }
    setLoading(true);
    setError(null);
    const result = await callActionSafely(
      () => listarPastaDaNuvem(activeUlid, folderId),
      CLOUD_CONNECTION_MESSAGES,
    );
    setLoading(false);
    if (!result.ok) {
      setListing(null);
      setError(result.message ?? CLOUD_MESSAGES.unexpected);
      return;
    }
    const next = result.data?.listing ?? null;
    if (next?.kind === 'broken') {
      // A renovação foi recusada agora (ou a conexão já estava a refazer): caixa "Reconectar".
      setListing(null);
      markLost(activeUlid, next.message);
      return;
    }
    setListing(next);
  }, [activeUlid, activeBroken, folderId, markLost]);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (focusCurrent.current && !loading) {
      focusCurrent.current = false;
      currentRef.current?.focus();
    }
  }, [loading]);

  // O controle focado (pasta, "Abrir o Google Drive") some quando a conexão vira "precisa ser
  // refeita": o foco vai para a caixa com o motivo e "Reconectar", nunca para o <body>.
  useEffect(() => {
    if (!activeBroken) {
      return;
    }
    const focused = document.activeElement;
    if (focused === null || focused === document.body || focusCurrent.current) {
      focusCurrent.current = false;
      brokenRef.current?.focus();
    }
  }, [activeBroken]);

  // No Google a lista é "o que já foi escolhido": o que acabou de entrar passa a aparecer
  // (MIDIA-377). O valor da montagem não conta: a lista já é pedida ao abrir o painel.
  const seenTick = useRef(readyTick);
  useEffect(() => {
    if (readyTick === seenTick.current) {
      return;
    }
    seenTick.current = readyTick;
    if (isGoogle) {
      void loadRef.current();
    }
  }, [readyTick, isGoogle]);

  async function startImport(fileIds: string[], hints: Map<string, string | null>) {
    if (connection === undefined) {
      setError(CLOUD_MESSAGES.noConnection);
      return;
    }
    setError(null);
    const result = await callActionSafely(
      () => importarDaNuvem(connection.ulid, folderUlid, fileIds),
      CLOUD_CONNECTION_MESSAGES,
    );
    if (!result.ok || result.data === undefined) {
      setError(
        result.ok
          ? CLOUD_MESSAGES.unexpected
          : (result.errors?.cloud?.[0] ?? result.message ?? CLOUD_MESSAGES.unexpected),
      );
      return;
    }
    onTrack(
      result.data.statuses,
      fileIds.map((fileId) => hints.get(fileId) ?? null),
    );
  }

  async function importItem(item: CloudItemView) {
    setBusyItem(item.id);
    await startImport([item.id], new Map([[item.id, item.name]]));
    setBusyItem(null);
  }

  async function openGooglePicker() {
    if (connection === undefined) {
      return;
    }
    setPickerBusy(true);
    setError(null);
    let data: {
      access_token?: string;
      api_key?: string | null;
      app_id?: string | null;
      erro?: string;
      reconectar?: boolean;
    };
    const pickerUlid = connection.ulid;
    try {
      const response = await fetch(CLOUD_ROUTES.pickerToken(connection.ulid), {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      try {
        data = (await response.json()) as typeof data;
      } catch {
        throw new Error(CLOUD_MESSAGES.pickerBadResponse);
      }
      if (!response.ok || typeof data.access_token !== 'string') {
        if (data.reconectar === true && typeof data.erro === 'string') {
          // Acesso perdido: a caixa "precisa ser refeita" com "Reconectar" toma o lugar do botão.
          setPickerBusy(false);
          markLost(pickerUlid, data.erro);
          return;
        }
        throw new Error(
          data.erro ??
            (response.status === 401
              ? CLOUD_MESSAGES.pickerSession
              : response.status === 403
                ? CLOUD_MESSAGES.pickerForbidden
                : CLOUD_MESSAGES.pickerNoAccess),
        );
      }
      await loadGoogleApi();
    } catch (caught) {
      setPickerBusy(false);
      setError(
        caught instanceof TypeError
          ? CLOUD_MESSAGES.pickerOffline
          : caught instanceof Error
            ? caught.message
            : CLOUD_MESSAGES.pickerNoAccess,
      );
      return;
    }
    const win = window as WindowWithGoogle;
    const token = data.access_token as string;
    win.gapi?.load('picker', {
      callback: () => {
        setPickerBusy(false);
        const google = win.google;
        if (google === undefined) {
          setError(CLOUD_MESSAGES.pickerLoadFailed);
          return;
        }
        const view = new google.picker.DocsView(google.picker.ViewId.DOCS_IMAGES_AND_VIDEOS);
        view.setIncludeFolders(true);
        view.setSelectFolderEnabled(false);
        let builder = new google.picker.PickerBuilder()
          .setOAuthToken(token)
          .setLocale('pt-BR')
          .addView(view)
          .enableFeature(google.picker.Feature.MULTISELECT_ENABLED)
          .setCallback((picked) => {
            if (picked.action !== google.picker.Action.PICKED) {
              return;
            }
            const docs = picked.docs ?? [];
            if (docs.length > 0) {
              void startImport(
                docs.map((doc) => doc.id),
                new Map(docs.map((doc) => [doc.id, doc.name ?? null])),
              );
            }
          });
        if (data.api_key) builder = builder.setDeveloperKey(data.api_key);
        if (data.app_id) builder = builder.setAppId(data.app_id);
        builder.build().setVisible(true);
      },
      onerror: () => {
        setPickerBusy(false);
        setError(CLOUD_MESSAGES.pickerLoadFailed);
      },
    });
  }

  function browse(item: CloudItemView) {
    focusCurrent.current = true;
    setCrumbs((current) => [...current, { id: item.id, name: item.name }]);
  }

  function up(index: number) {
    focusCurrent.current = true;
    setCrumbs((current) => current.slice(0, index + 1));
  }

  const items = listing?.kind === 'items' ? listing.items : [];
  const shownError =
    error ?? (listing !== null && listing.kind === 'error' ? listing.message : null);

  return (
    <div
      id={`nuvem-${provider.provider}`}
      className="mt-3 min-w-0 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
      data-testid={`painel-nuvem-${provider.provider}`}
    >
      <div className="flex flex-wrap items-end gap-3">
        {connections.length > 1 ? (
          <div className="min-w-0">
            <label htmlFor={accountId} className="label">
              Conta
            </label>
            <select
              id={accountId}
              className="input w-auto max-w-full"
              value={connection?.ulid ?? ''}
              onChange={(event) => {
                setConnectionUlid(event.target.value);
                setCrumbs([{ id: null, name: 'Início' }]);
                setError(null);
              }}
            >
              {connections.map((option) => (
                <option key={option.ulid} value={option.ulid}>
                  {option.label}
                  {option.needsReconnection ? ' (reconectar)' : ''}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className="min-w-0 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
            Conta:{' '}
            <span className="font-medium text-slate-800 dark:text-slate-100">
              {connection?.label}
            </span>
          </p>
        )}
        {isGoogle && connection !== undefined && !connection.needsReconnection && (
          <Button
            type="button"
            className="px-3 py-1.5 text-xs"
            pending={pickerBusy}
            pendingLabel="Abrindo…"
            onClick={openGooglePicker}
          >
            Abrir o Google Drive
          </Button>
        )}
      </div>

      {connection?.needsReconnection ? (
        <div
          ref={brokenRef}
          tabIndex={-1}
          data-testid="nuvem-reconectar"
          className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-700 [overflow-wrap:anywhere] dark:bg-rose-500/10 dark:text-rose-300"
        >
          <p>{connection.lastError ?? CLOUD_MESSAGES.brokenDefault}</p>
          {provider.connectHref !== null && (
            <a href={provider.connectHref} className="mt-1 inline-block font-semibold underline">
              Reconectar {provider.label}
            </a>
          )}
        </div>
      ) : (
        <>
          {isGoogle && (
            <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">
              {CLOUD_MESSAGES.googleNotice}
            </p>
          )}
          <nav
            className="mt-3 flex min-w-0 flex-wrap items-center gap-1 text-xs"
            aria-label="Pastas"
          >
            {crumbs.map((crumb, index) => (
              <span
                key={crumbs
                  .slice(0, index + 1)
                  .map((c) => c.id ?? 'raiz')
                  .join('/')}
                className="flex min-w-0 items-center gap-1"
              >
                {index > 0 && (
                  <span className="text-slate-500" aria-hidden="true">
                    /
                  </span>
                )}
                {index === crumbs.length - 1 ? (
                  <span
                    ref={currentRef}
                    tabIndex={-1}
                    aria-current="location"
                    className="min-w-0 font-medium [overflow-wrap:anywhere]"
                  >
                    {crumb.name}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => up(index)}
                    className="min-w-0 text-left text-brand-700 [overflow-wrap:anywhere] hover:underline dark:text-brand-300"
                  >
                    {crumb.name}
                  </button>
                )}
              </span>
            ))}
          </nav>
          <div role="status" aria-live="polite" className="mt-2 min-w-0 text-sm">
            {shownError !== null && (
              <p className="text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300">
                {shownError}
              </p>
            )}
            {loading && <p className="text-xs text-slate-600 dark:text-slate-300">Carregando…</p>}
          </div>
          {!loading &&
            !pending &&
            listing?.kind === 'items' &&
            items.length === 0 &&
            shownError === null && (
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
                {isGoogle ? CLOUD_MESSAGES.emptyGoogle : CLOUD_MESSAGES.emptyOneDrive}
              </p>
            )}
          {items.length > 0 && (
            <ul
              className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-100 dark:divide-slate-800 dark:border-slate-800"
              data-testid="itens-nuvem"
            >
              {items.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <ItemIcon kind={item.kind} />
                    {item.kind === 'folder' ? (
                      <button
                        type="button"
                        onClick={() => browse(item)}
                        className="min-w-0 text-left font-medium [overflow-wrap:anywhere] hover:underline"
                      >
                        {item.name}
                      </button>
                    ) : (
                      <span
                        className={`min-w-0 [overflow-wrap:anywhere] ${item.isMedia ? '' : 'text-slate-500 dark:text-slate-400'}`}
                      >
                        {item.name}
                        {item.sizeLabel !== null && (
                          <span className="ml-2 whitespace-nowrap text-xs text-slate-600 dark:text-slate-300">
                            {item.sizeLabel}
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                  {item.kind !== 'folder' &&
                    (item.isMedia ? (
                      <Button
                        type="button"
                        variant="secondary"
                        className="shrink-0 px-2.5 py-1 text-xs"
                        pending={busyItem === item.id}
                        pendingLabel="Importando…"
                        focusableWhenDisabled
                        onClick={() => importItem(item)}
                        aria-label={`Importar ${item.name}`}
                      >
                        Importar
                      </Button>
                    ) : (
                      <span className="shrink-0 text-xs text-slate-600 dark:text-slate-300">
                        não é mídia
                      </span>
                    ))}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export function CloudPicker({
  data,
  onImported,
  importsOutlet = null,
}: {
  data: CloudPickerData;
  /**
   * Quem usa o seletor decide o que fazer com as mídias que entraram: o composer põe no post
   * (MIDIA-034). Sem isto (biblioteca), a grade recarrega e volta para a página 1.
   */
  onImported?: (assetUlids: string[]) => void;
  /**
   * Onde mostrar a lista das importações e o aviso "sem conexão" enquanto o seletor está
   * escondido (a biblioteca do post fechada no composer continua montada com `hidden`): lá
   * dentro, a falha de uma importação que termina depois de fechar não aparecia nem era
   * anunciada. Nulo: junto dos botões, como sempre. É um lugar ou outro, nunca os dois — reabrir
   * não repete a mensagem.
   */
  importsOutlet?: HTMLElement | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<CloudProvider | null>(null);
  const reloadGrid = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('pagina')) {
      params.delete('pagina');
      const query = params.toString();
      router.replace(`${window.location.pathname}${query === '' ? '' : `?${query}`}`, {
        scroll: false,
      });
      return;
    }
    router.refresh();
  }, [router]);
  const refresh = onImported ?? reloadGrid;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  // Importações e consulta da situação aqui, fora do painel do provedor: o painel desmonta ao
  // fechar (e volta à raiz ao abrir, MIDIA-092), mas o resultado não se perde (MIDIA-350,
  // MIDIA-034).
  const [imports, setImports] = useState<TrackedImport[]>([]);
  const [pollError, setPollError] = useState<string | null>(null);
  const [readyTicks, setReadyTicks] = useState<Partial<Record<CloudProvider, number>>>({});
  const importsRef = useRef(imports);
  importsRef.current = imports;
  const pending = imports.some((item) => item.status.state === 'pending');

  const announceReady = useCallback((providers: Iterable<CloudProvider>) => {
    const unique = new Set(providers);
    if (unique.size === 0) {
      return;
    }
    setReadyTicks((current) => {
      const next = { ...current };
      for (const provider of unique) {
        next[provider] = (next[provider] ?? 0) + 1;
      }
      return next;
    });
  }, []);

  const track = useCallback(
    (provider: CloudProvider, statuses: CloudImportStatus[], hints: Array<string | null>) => {
      const startedAt = Date.now();
      const tracked = statuses.map((status, index) => ({
        id: status.id,
        provider,
        hint: hints[index] ?? null,
        status,
        startedAt,
      }));
      setImports((current) => [...tracked, ...current].slice(0, 30));
      const ready = readyAssets(statuses);
      if (ready.length > 0) {
        refreshRef.current(ready);
      }
    },
    [],
  );

  useEffect(() => {
    if (!pending) {
      return;
    }
    let inFlight = false;
    const timer = window.setInterval(async () => {
      const now = Date.now();
      const waiting = importsRef.current.filter((item) => item.status.state === 'pending');
      // Sem resposta do worker por ~4 min (parado, fila cheia): a tela para de esperar e diz o
      // que fazer, em vez de "Importando…" para sempre.
      const late = new Set(
        waiting.filter((item) => now - item.startedAt > POLL_LIMIT_MS).map((item) => item.id),
      );
      if (late.size > 0) {
        setImports((current) =>
          current.map((item) =>
            late.has(item.id) && item.status.state === 'pending'
              ? {
                  ...item,
                  status: {
                    id: item.id,
                    state: 'failed',
                    name: item.status.name,
                    message: CLOUD_MESSAGES.importSlow(item.status.name ?? item.hint ?? 'arquivo'),
                  },
                }
              : item,
          ),
        );
      }
      const ids = waiting.filter((item) => !late.has(item.id)).map((item) => item.id);
      if (ids.length === 0 || inFlight) {
        return;
      }
      inFlight = true;
      const result = await callActionSafely(
        () => situacaoDaImportacao(ids),
        CLOUD_CONNECTION_MESSAGES,
      );
      inFlight = false;
      if (!result.ok || result.data === undefined) {
        // Sem conexão (ou resposta estranha): avisa e continua tentando até o limite.
        setPollError(result.ok ? CLOUD_MESSAGES.unexpected : result.message);
        return;
      }
      setPollError(null);
      const done = result.data.statuses.filter((status) => status.state !== 'pending');
      if (done.length === 0) {
        return;
      }
      const byId = new Map(done.map((status) => [status.id, status]));
      setImports((current) =>
        current.map((item) => {
          const next = byId.get(item.id);
          return next === undefined ? item : { ...item, status: next };
        }),
      );
      const ready = readyAssets(done);
      if (ready.length > 0) {
        refreshRef.current(ready);
        const readyIds = new Set(
          done
            .filter((status) => status.state === 'imported' || status.state === 'already')
            .map((status) => status.id),
        );
        announceReady(
          importsRef.current.filter((item) => readyIds.has(item.id)).map((item) => item.provider),
        );
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [pending, announceReady]);

  // Junto dos botões ou, com o seletor escondido, em `importsOutlet` (um lugar só por vez).
  const importsView = (
    <>
      {pollError !== null && pending && (
        <p
          role="status"
          className="mt-3 min-w-0 text-sm text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300"
          data-testid="importacoes-aviso"
        >
          {pollError}
        </p>
      )}
      {imports.length > 0 && (
        <ul
          className="mt-3 min-w-0 space-y-1 text-sm"
          aria-live="polite"
          aria-label="Importações da nuvem"
          data-testid="importacoes-nuvem"
        >
          {imports.map((item) => {
            const name = item.status.name ?? item.hint;
            const text =
              item.status.state === 'pending'
                ? CLOUD_MESSAGES.importing(name ?? 'arquivo')
                : item.status.message;
            const tone =
              item.status.state === 'failed'
                ? 'text-rose-700 dark:text-rose-300'
                : item.status.state === 'pending'
                  ? 'text-slate-600 dark:text-slate-300'
                  : 'text-emerald-700 dark:text-emerald-300';
            return (
              <li key={item.id} className={`min-w-0 [overflow-wrap:anywhere] ${tone}`}>
                {text}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );

  const visible = data.providers.filter((p) => p.connections.length > 0 || p.connectHref !== null);
  if (visible.length === 0) {
    return null;
  }
  return (
    <div className="min-w-0" data-testid="seletor-nuvem">
      <div className="flex flex-wrap items-center gap-2">
        {visible.map((provider) =>
          provider.connections.length > 0 ? (
            <button
              key={provider.provider}
              type="button"
              aria-expanded={open === provider.provider}
              aria-controls={`nuvem-${provider.provider}`}
              onClick={() =>
                setOpen((current) => (current === provider.provider ? null : provider.provider))
              }
              className={`btn-secondary px-3 py-1.5 text-xs ${open === provider.provider ? 'ring-2 ring-brand-500' : ''}`}
            >
              {open === provider.provider
                ? `Fechar ${provider.label}`
                : `Escolher do ${provider.label}`}
            </button>
          ) : (
            <a
              key={provider.provider}
              href={provider.connectHref ?? '#'}
              className="inline-flex items-center rounded-lg border border-dashed border-slate-400 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-500 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Conectar {provider.label}
            </a>
          ),
        )}
      </div>
      {visible.map((provider) =>
        open === provider.provider ? (
          <ProviderPanel
            key={provider.provider}
            provider={provider}
            folderUlid={data.folderUlid}
            onTrack={(statuses, hints) => track(provider.provider, statuses, hints)}
            pending={imports.some(
              (item) => item.provider === provider.provider && item.status.state === 'pending',
            )}
            readyTick={readyTicks[provider.provider] ?? 0}
          />
        ) : null,
      )}
      {importsOutlet === null ? importsView : createPortal(importsView, importsOutlet)}
    </div>
  );
}
