'use client';

import { Download, ImageOff, LoaderCircle, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useId, useMemo, useRef, useState, useTransition } from 'react';
import { excluirMidias, moverMidias } from '@/app/_actions/media';
import { PatientPanel } from '@/components/consents/patient-panel';
import { PATIENT_OVERLAY_CLASSES } from '@/components/consents/status-badge';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button, buttonClasses } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { DialogContent, DialogRoot } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/display';
import { Select } from '@/components/ui/form';
import type {
  LibraryPatientPermissions,
  MediaPatientView,
} from '@/server/modules/consents/library';
import { MEDIA_LIBRARY_CONNECTION_MESSAGES } from '@/shared/rules/media';

/** O que a grade recebe de cada mídia (a `MediaAssetView` do servidor; sem id inteiro nem caminho). */
export interface MediaGridItem {
  ulid: string;
  filename: string;
  isVideo: boolean;
  isImage: boolean;
  sizeLabel: string;
  dimensionsLabel: string;
  durationLabel: string | null;
  processingStatus: 'pending' | 'ready' | 'failed';
  thumbUrl: string | null;
  previewUrl: string | null;
  originalUrl: string | null;
  downloadUrl: string | null;
  createdAtLabel: string;
  folderLabel: string | null;
  /** Marcação de paciente (ESPEC-FASE-5, C.5; trilha C1); ausente fora da Biblioteca. */
  patient?: MediaPatientView;
}

/** Enquanto houver mídia "processando", a tela se atualiza a cada 3 s (até 2 min). */
const REFRESH_EVERY_MS = 3000;
const REFRESH_MAX_TIMES = 40;

/** "Excluir {arquivo}? Isto não pode ser desfeito." (MIDIA-129); em lote, a quantidade. */
export function deleteQuestion(items: ReadonlyArray<Pick<MediaGridItem, 'filename'>>): string {
  const [first] = items;
  return items.length === 1 && first !== undefined
    ? `Excluir ${first.filename}? Isto não pode ser desfeito.`
    : `Excluir ${items.length} mídias? Isto não pode ser desfeito.`;
}

function selectedLabel(count: number): string {
  if (count === 0) {
    return 'Nenhuma selecionada';
  }
  return count === 1 ? '1 selecionada' : `${count} selecionadas`;
}

function formDataFor(ulids: readonly string[], extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const ulid of ulids) {
    data.append('midias', ulid);
  }
  for (const [key, value] of Object.entries(extra)) {
    data.set(key, value);
  }
  return data;
}

/** Quadro da miniatura: a imagem, "Processando…" ou "Sem miniatura". */
function Thumb({ item, large = false }: { item: MediaGridItem; large?: boolean }) {
  const url = large ? (item.previewUrl ?? item.thumbUrl) : item.thumbUrl;
  if (url !== null) {
    return (
      // biome-ignore lint/performance/noImgElement: imagem autenticada (rota com a policy), sem o otimizador do Next
      <img
        src={url}
        alt={item.filename}
        loading="lazy"
        decoding="async"
        className={cn('size-full', large ? 'object-contain' : 'object-cover')}
      />
    );
  }
  const pending = item.processingStatus === 'pending';
  return (
    <div className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-[11px] text-slate-600 dark:text-slate-400">
      {pending ? (
        <LoaderCircle aria-hidden="true" size={20} className="animate-spin" />
      ) : (
        <ImageOff aria-hidden="true" size={20} strokeWidth={1.7} />
      )}
      <span>{pending ? 'Processando…' : 'Sem miniatura'}</span>
    </div>
  );
}

/**
 * Detalhe da mídia (no Laravel, clicar na miniatura não fazia nada,
 * MIDIA-342): preview grande (vídeo no player, pela rota autenticada com
 * `Range`), dados, "Baixar original" e "Excluir" com confirmação.
 *
 * Fechar ("Fechar", Esc ou fora) devolve o foco a quem abriu (`onCloseAutoFocus`):
 * o diálogo é montado sem `DialogTrigger`, e o Radix largava o foco no `<body>`
 * (B-23). Depois de excluir, o item sai da grade: o foco vai para o alerta do
 * topo com o retorno (o resgate do `PageFeedbackProvider`).
 */
function MediaDetails({
  item,
  canDelete,
  patientPermissions,
  onClose,
  onDelete,
  onCloseAutoFocus,
}: {
  item: MediaGridItem;
  canDelete: boolean;
  patientPermissions: LibraryPatientPermissions | null;
  onClose: () => void;
  onDelete: (item: MediaGridItem) => Promise<boolean>;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const failed = item.processingStatus === 'failed';

  return (
    <DialogRoot open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        title={item.filename}
        className="sm:max-w-2xl"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className="mt-4 aspect-video overflow-hidden rounded-lg bg-slate-100 dark:bg-slate-800">
          {item.isVideo && item.originalUrl !== null ? (
            // biome-ignore lint/a11y/useMediaCaption: vídeo do cliente, sem legenda disponível
            <video
              controls
              preload="metadata"
              poster={item.previewUrl ?? undefined}
              src={item.originalUrl}
              className="size-full bg-black object-contain"
            />
          ) : (
            <Thumb item={item} large />
          )}
        </div>
        {item.processingStatus === 'pending' && (
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            A miniatura está sendo gerada e aparece em instantes.
          </p>
        )}
        {failed && (
          <p className="mt-2 text-xs text-rose-700 dark:text-rose-300">
            Não foi possível gerar a miniatura: o arquivo pode estar corrompido. Exporte o arquivo
            de novo, exclua este e envie o novo.
          </p>
        )}
        <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm [overflow-wrap:anywhere]">
          <dt className="text-slate-500 dark:text-slate-400">Tipo</dt>
          <dd>{item.isVideo ? 'Vídeo' : 'Imagem'}</dd>
          <dt className="text-slate-500 dark:text-slate-400">Dimensões</dt>
          <dd>{item.dimensionsLabel}</dd>
          <dt className="text-slate-500 dark:text-slate-400">Tamanho</dt>
          <dd>{item.sizeLabel}</dd>
          {item.isVideo && (
            <>
              <dt className="text-slate-500 dark:text-slate-400">Duração</dt>
              <dd>{item.durationLabel ?? 'indisponível'}</dd>
            </>
          )}
          <dt className="text-slate-500 dark:text-slate-400">Pasta</dt>
          <dd>{item.folderLabel ?? 'Sem pasta'}</dd>
          <dt className="text-slate-500 dark:text-slate-400">Enviado em</dt>
          <dd>{item.createdAtLabel}</dd>
        </dl>

        {confirming ? (
          <div
            className="mt-5 rounded-lg border border-rose-200 bg-rose-50 p-3 dark:border-rose-900 dark:bg-rose-950"
            role="alertdialog"
            aria-label="Confirmar exclusão"
          >
            <p className="text-sm text-rose-800 [overflow-wrap:anywhere] dark:text-rose-200">
              {deleteQuestion([item])}
            </p>
            <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" disabled={pending} onClick={() => setConfirming(false)}>
                Voltar
              </Button>
              <Button
                variant="danger"
                pending={pending}
                pendingLabel="Excluindo…"
                onClick={() =>
                  startTransition(async () => {
                    const removed = await onDelete(item);
                    if (removed) {
                      onClose();
                    } else {
                      setConfirming(false);
                    }
                  })
                }
              >
                Excluir
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {canDelete && (
              <Button
                variant="ghost"
                className="gap-1.5 text-rose-700 dark:text-rose-300"
                onClick={() => setConfirming(true)}
              >
                <Trash2 aria-hidden="true" size={16} strokeWidth={1.7} />
                Excluir
              </Button>
            )}
            {item.downloadUrl !== null && (
              <a
                href={item.downloadUrl}
                download
                className={buttonClasses('secondary', { className: 'gap-1.5' })}
              >
                <Download aria-hidden="true" size={16} strokeWidth={1.7} />
                Baixar original
              </a>
            )}
          </div>
        )}
        {/* Depois das ações da mídia: "Excluir" e "Baixar original" ficam onde sempre estiveram. */}
        {item.patient !== undefined && patientPermissions !== null && (
          <PatientPanel
            mediaUlid={item.ulid}
            patient={item.patient}
            permissions={patientPermissions}
          />
        )}
      </DialogContent>
    </DialogRoot>
  );
}

/**
 * Grade da biblioteca (MIDIA-194, MIDIA-195, TELAS-141): 3 colunas no
 * celular, 4 a partir de 640 px e 6 a partir de 1024 px; miniatura quadrada
 * com `alt` = nome e carregamento preguiçoso, selo "vídeo" (com a duração),
 * nome truncado com dica e "{dimensões} · {tamanho}". Mídia "processando"
 * mostra o estado e a tela se atualiza sozinha até a miniatura chegar.
 *
 * Diferenças do Laravel: seleção múltipla com caixas sempre visíveis (no
 * Laravel o "excluir" só aparecia ao passar o mouse e sumia no toque,
 * TELAS-237) e ações em lote "Mover para" e "Excluir", que aparecem só para
 * quem pode (no Laravel o "excluir" aparecia para todos e dava 403 ao
 * criador, MIDIA-254); clicar na miniatura abre o detalhe.
 */
export function MediaGrid({
  clientUlid,
  items,
  folderOptions,
  currentFolderUlid,
  canDelete,
  canMove,
  patientPermissions = null,
}: {
  clientUlid: string;
  items: MediaGridItem[];
  folderOptions: ReadonlyArray<{ ulid: string; label: string }>;
  currentFolderUlid: string | null;
  canDelete: boolean;
  canMove: boolean;
  /** O que se pode fazer com a marcação de paciente (Biblioteca; trilha C1). */
  patientPermissions?: LibraryPatientPermissions | null;
}) {
  const router = useRouter();
  const show = usePageFeedback();
  const moveSelectId = useId();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [openUlid, setOpenUlid] = useState<string | null>(null);
  /** O botão "Ver detalhes" que abriu o detalhe (o foco volta para ele ao fechar). */
  const opener = useRef<HTMLElement | null>(null);
  /** A mídia do detalhe foi excluída: o botão que o abriu sai da grade junto. */
  const openedRemoved = useRef(false);
  const [moving, startMove] = useTransition();
  const selectable = canDelete || canMove;

  // Seleção só do que está na tela (depois de excluir, mover ou trocar de página).
  const visible = useMemo(() => new Set(items.map((item) => item.ulid)), [items]);
  const chosen = items.filter((item) => selected.has(item.ulid));
  const allChosen = items.length > 0 && chosen.length === items.length;
  const openItem = items.find((item) => item.ulid === openUlid) ?? null;
  const hasPending = items.some((item) => item.processingStatus === 'pending');

  useEffect(() => {
    setSelected((current) => {
      const kept = [...current].filter((ulid) => visible.has(ulid));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [visible]);

  useEffect(() => {
    if (!hasPending) {
      return;
    }
    let times = 0;
    const timer = setInterval(() => {
      times++;
      if (times >= REFRESH_MAX_TIMES) {
        clearInterval(timer);
      }
      router.refresh();
    }, REFRESH_EVERY_MS);
    return () => clearInterval(timer);
  }, [hasPending, router]);

  function toggle(ulid: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(ulid)) {
        next.delete(ulid);
      } else {
        next.add(ulid);
      }
      return next;
    });
  }

  async function remove(targets: readonly MediaGridItem[]): Promise<boolean> {
    // Sem conexão (ou com a resposta inesperada do servidor): o aviso no topo, como qualquer
    // recusa, sem afirmar que nada mudou (antes a página inteira virava o "Erro 500").
    const result = await callActionSafely(
      () => excluirMidias(clientUlid, formDataFor(targets.map((item) => item.ulid))),
      MEDIA_LIBRARY_CONNECTION_MESSAGES.delete,
    );
    show(result);
    const removed = result.ok ? targets.map((item) => item.ulid) : [];
    if (removed.length > 0) {
      setSelected((current) => new Set([...current].filter((ulid) => !removed.includes(ulid))));
    }
    return result.ok;
  }

  function move(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const folder = String(new FormData(event.currentTarget).get('pasta') ?? '');
    const ulids = chosen.map((item) => item.ulid);
    startMove(async () => {
      const result = await callActionSafely(
        () => moverMidias(clientUlid, formDataFor(ulids, { pasta: folder })),
        MEDIA_LIBRARY_CONNECTION_MESSAGES.move,
      );
      show(result);
      if (result.ok) {
        setSelected(new Set());
      }
    });
  }

  return (
    <div>
      {selectable && (
        <div
          role="toolbar"
          aria-label="Ações com as mídias selecionadas"
          className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900"
        >
          <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              className="size-4 rounded border-slate-300 accent-brand-600"
              checked={allChosen}
              onChange={() =>
                setSelected(allChosen ? new Set() : new Set(items.map((item) => item.ulid)))
              }
            />
            Selecionar todas desta página
          </label>
          <span className="text-sm text-slate-500 dark:text-slate-400" aria-live="polite">
            {selectedLabel(chosen.length)}
          </span>
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            {canMove && (
              <form onSubmit={move} className="flex items-center gap-2">
                <label
                  htmlFor={moveSelectId}
                  className="text-sm text-slate-600 dark:text-slate-300"
                >
                  Mover para
                </label>
                <Select
                  id={moveSelectId}
                  name="pasta"
                  defaultValue=""
                  className="w-auto max-w-48 py-1.5 text-sm"
                >
                  <option value="">Sem pasta</option>
                  {folderOptions.map((folder) => (
                    <option key={folder.ulid} value={folder.ulid}>
                      {folder.label}
                      {folder.ulid === currentFolderUlid ? ' (esta pasta)' : ''}
                    </option>
                  ))}
                </Select>
                <Button
                  type="submit"
                  variant="secondary"
                  className="px-3 py-1.5 text-sm"
                  disabled={chosen.length === 0}
                  focusableWhenDisabled
                  pending={moving}
                  pendingLabel="Movendo…"
                >
                  Mover
                </Button>
              </form>
            )}
            {canDelete && (
              <ConfirmButton
                title={deleteQuestion(chosen)}
                confirmLabel="Excluir"
                cancelLabel="Voltar"
                pendingLabel="Excluindo…"
                variant="ghost"
                className="gap-1.5 px-3 py-1.5 text-sm text-rose-700 dark:text-rose-300"
                disabled={chosen.length === 0}
                onConfirm={() => remove(chosen)}
              >
                <Trash2 aria-hidden="true" size={15} strokeWidth={1.7} />
                Excluir
              </ConfirmButton>
            )}
          </div>
        </div>
      )}

      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6" aria-label="Mídias">
        {items.map((item) => {
          const isSelected = selected.has(item.ulid);
          return (
            <li key={item.ulid} className="relative min-w-0" data-testid="media-item">
              <button
                type="button"
                className="group block w-full min-w-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  openedRemoved.current = false;
                  setOpenUlid(item.ulid);
                }}
                aria-label={`Ver detalhes de ${item.filename}${item.patient?.badge == null ? '' : ` (${item.patient.badge})`}`}
              >
                <div
                  className={cn(
                    'relative aspect-square overflow-hidden rounded-lg bg-slate-100 ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700',
                    isSelected && 'ring-2 ring-brand-600 dark:ring-brand-400',
                  )}
                >
                  <Thumb item={item} />
                  {item.patient?.badge != null && (
                    <Badge
                      classes={
                        PATIENT_OVERLAY_CLASSES[
                          item.patient.badge === 'Paciente' ? 'patient' : 'unknown'
                        ]
                      }
                      className="absolute right-1 top-1"
                      data-testid="patient-badge"
                    >
                      {item.patient.badge}
                    </Badge>
                  )}
                  {item.isVideo && (
                    <Badge className="absolute right-1 bottom-1 bg-slate-900/80 text-white ring-0 dark:bg-slate-900/80 dark:text-white">
                      vídeo{item.durationLabel === null ? '' : ` · ${item.durationLabel}`}
                    </Badge>
                  )}
                </div>
                <p className="mt-1 truncate text-xs font-medium" title={item.filename}>
                  {item.filename}
                </p>
                <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                  {item.dimensionsLabel} · {item.sizeLabel}
                </p>
              </button>
              {selectable && (
                <label className="absolute top-1 left-1 flex size-8 cursor-pointer items-center justify-center rounded-md bg-white/90 shadow-xs dark:bg-slate-900/90">
                  <input
                    type="checkbox"
                    className="size-5 cursor-pointer rounded border-slate-400 accent-brand-600 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600"
                    checked={isSelected}
                    onChange={() => toggle(item.ulid)}
                    aria-label={`Selecionar ${item.filename}`}
                  />
                </label>
              )}
            </li>
          );
        })}
      </ul>

      {openItem !== null && (
        <MediaDetails
          key={openItem.ulid}
          item={openItem}
          canDelete={canDelete}
          patientPermissions={patientPermissions}
          onClose={() => setOpenUlid(null)}
          onDelete={async (item) => {
            const removed = await remove([item]);
            openedRemoved.current = removed;
            return removed;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = opener.current;
            opener.current = null;
            // Excluída, a mídia sai da grade: o resgate do alerta do topo leva o foco ao retorno.
            if (!openedRemoved.current && target?.isConnected) {
              target.focus({ preventScroll: true });
            }
          }}
        />
      )}
    </div>
  );
}
