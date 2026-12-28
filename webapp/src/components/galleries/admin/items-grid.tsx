'use client';

import { Star } from 'lucide-react';
import { useTransition } from 'react';
import { destacarFoto, tirarDaGaleria } from '@/app/_actions/galleries';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Badge } from '@/components/ui/display';
import { useImageFallback } from '@/components/ui/image-fallback';
import {
  GALLERY_ALERT_BADGE,
  GALLERY_NEUTRAL_BADGE,
  GALLERY_ROUTES,
  highlightToggleName,
  highlightToggleText,
} from '@/shared/galleries-view';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';

/** Uma foto da galeria na aba Fotos (sem nada técnico: nem caminho, nem hash). */
export interface AdminItemView {
  ulid: string;
  number: number;
  kind: 'photo' | 'video';
  filename: string;
  highlighted: boolean;
  /** "ready" (há prova/grade no ar), "pending" ou "failed". */
  proofStatus: 'pending' | 'ready' | 'failed';
  /** A prova no ar ainda é de uma marca anterior (está sendo refeita). */
  stale: boolean;
  selected: boolean;
  released: boolean;
  /** O arquivo saiu do servidor (tempo de guarda ou "Apagar fotos agora"): "Arquivo apagado". */
  fileDeleted?: boolean;
}

/**
 * Grade da aba Fotos (F.2.1-B): miniatura da grade (a da agência, sem marca na grade quando a
 * galeria não marca miniaturas), o número e o nome, "Destaque", "Na escolha" e "Liberada", e as
 * ações **☆ Destacar** / **★ Destaque** (o texto segue o estado, com `aria-pressed`) e **Tirar da
 * galeria** ("A foto continua na biblioteca"). Ordem natural do
 * nome do arquivo (vem do servidor). As ações chamam a Server Action direto (com a borda de
 * conexão) e o retorno vai para o aviso do topo; a página é relida pela própria ação.
 */
export function ItemsGrid({
  galleryUlid,
  items,
  canManage,
  canRemove,
}: {
  galleryUlid: string;
  items: readonly AdminItemView[];
  canManage: boolean;
  /** Tirar fotos só no rascunho e com a escolha aberta. */
  canRemove: boolean;
}) {
  return (
    <ul
      className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
      data-testid="gallery-items"
    >
      {items.map((item) => (
        <li key={item.ulid} className="min-w-0">
          <ItemCard
            galleryUlid={galleryUlid}
            item={item}
            canManage={canManage}
            canRemove={canRemove}
          />
        </li>
      ))}
    </ul>
  );
}

function ItemCard({
  galleryUlid,
  item,
  canManage,
  canRemove,
}: {
  galleryUlid: string;
  item: AdminItemView;
  canManage: boolean;
  canRemove: boolean;
}) {
  const show = usePageFeedback();
  const [pending, startTransition] = useTransition();
  const { failed: broken, imgRef, onError } = useImageFallback();
  const label = `Foto ${item.number}, ${item.filename}`;

  return (
    <article
      className="card flex h-full min-w-0 flex-col overflow-hidden"
      aria-label={label}
      data-testid="gallery-item"
    >
      <div className="relative aspect-square bg-slate-100 dark:bg-slate-800">
        {item.fileDeleted ? (
          <p
            className="flex size-full items-center justify-center p-2 text-center text-xs font-medium text-slate-700 dark:text-slate-200"
            data-testid="gallery-item-deleted"
          >
            {GALLERY_MESSAGES.fileDeleted}
          </p>
        ) : item.proofStatus === 'ready' && !broken ? (
          // biome-ignore lint/performance/noImgElement: arquivo privado da galeria, servido pelo route handler com a policy (sem otimização do Next).
          <img
            ref={imgRef}
            src={GALLERY_ROUTES.itemFile(item.ulid, 'grade')}
            alt=""
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
            onError={onError}
          />
        ) : (
          <p className="flex size-full items-center justify-center p-2 text-center text-xs text-slate-600 dark:text-slate-300">
            {item.proofStatus === 'failed'
              ? 'Não foi possível preparar esta foto. Tire-a da galeria e envie de novo.'
              : broken
                ? 'Prévia indisponível. Atualize a página.'
                : 'Preparando a prévia…'}
          </p>
        )}
        {item.highlighted && (
          <span
            className="absolute top-1.5 right-1.5 rounded-full bg-white/95 p-1 text-amber-600 shadow dark:bg-slate-900/95 dark:text-amber-400"
            title="Destaque"
          >
            <Star aria-hidden="true" size={14} strokeWidth={2} fill="currentColor" />
            <span className="sr-only">Destaque</span>
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-2">
        <p className="font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
          {item.number}
          {item.kind === 'video' ? ' · VÍDEO' : ''}
        </p>
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{item.filename}</p>
        <div className="flex flex-wrap gap-1">
          {item.selected && <Badge classes={GALLERY_NEUTRAL_BADGE}>Na escolha</Badge>}
          {item.released && <Badge classes={GALLERY_NEUTRAL_BADGE}>Liberada</Badge>}
          {item.proofStatus === 'failed' && (
            <Badge classes={GALLERY_ALERT_BADGE}>Falhou ao preparar</Badge>
          )}
          {item.stale && item.proofStatus === 'ready' && (
            <Badge classes={GALLERY_NEUTRAL_BADGE}>Refazendo a marca</Badge>
          )}
        </div>
        {canManage && (
          <div className="mt-auto flex flex-wrap gap-1.5 pt-1">
            <Button
              variant="secondary"
              className="px-2.5 py-1.5 text-xs"
              aria-pressed={item.highlighted}
              aria-label={highlightToggleName(item.highlighted, item.filename)}
              pending={pending}
              pendingLabel="Aguarde…"
              onClick={() =>
                startTransition(async () => {
                  show(await callActionSafely(() => destacarFoto(item.ulid, !item.highlighted)));
                })
              }
            >
              {highlightToggleText(item.highlighted)}
            </Button>
            {canRemove && (
              <ConfirmButton
                className="px-2.5 py-1.5 text-xs"
                title={`Tirar ${item.filename} da galeria?`}
                description={GALLERY_MESSAGES.removeHint}
                confirmLabel="Tirar da galeria"
                cancelLabel="Voltar"
                pendingLabel="Tirando…"
                onConfirm={async () => {
                  show(await callActionSafely(() => tirarDaGaleria(galleryUlid, [item.ulid])));
                }}
              >
                Tirar da galeria
              </ConfirmButton>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
