'use client';

import { useId, useState, useTransition } from 'react';
import { marcarItemMaterial } from '@/app/_actions/material-requests';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { UNEXPECTED_CONNECTION_MESSAGE } from '@/components/planning/messages';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/display';
import { Field, fieldA11y, Input, Textarea } from '@/components/ui/form';
import { MaterialItemKind } from '@/shared/enums/material-item-kind';
import {
  MATERIAL_NOTE_MAX,
  MATERIAL_RESPONSE_MAX,
  type MaterialItemView,
} from '@/shared/rules/material-requests';
import { MaterialFileList } from './material-file-list';
import { MaterialUploader } from './material-uploader';

/**
 * Cartão de um item do pedido no portal (ESPEC-FASE-5, FA.5; trilha A2), pensado para o celular:
 * o que mandar, a dica, o recado da agência quando ela pediu de novo, os arquivos já enviados
 * (com "Remover" para quem enviou), "Enviar fotos" (galeria ou câmera do aparelho) no item de foto
 * ou vídeo, o campo da resposta no item de texto e, em coluna no celular, "Marcar como enviado" e
 * "Não tenho isso" (alvos de 44px). O retorno vai para o aviso do topo da página.
 */
export function PortalItemCard({ item }: { item: MaterialItemView }) {
  const show = usePageFeedback();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<'sent' | 'unavailable' | null>(null);
  const [text, setText] = useState(item.responseText ?? '');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ text?: string[]; note?: string[] }>({});
  const textId = useId();
  const noteId = useId();
  const isText = item.kind === MaterialItemKind.Text;

  function mark(outcome: 'sent' | 'unavailable') {
    setBusy(outcome);
    startTransition(async () => {
      const result = await callActionSafely(
        () =>
          marcarItemMaterial(
            item.ulid,
            outcome,
            isText && outcome === 'sent' ? text : null,
            note === '' ? null : note,
          ),
        UNEXPECTED_CONNECTION_MESSAGE,
      );
      setBusy(null);
      if (result.ok) {
        setErrors({});
        setNote('');
      } else if ('errors' in result) {
        setErrors({ text: result.errors.text, note: result.errors.note });
      }
      show(result);
    });
  }

  return (
    <li
      data-material-item={item.ulid}
      className="card min-w-0 p-4"
      aria-labelledby={`${textId}-titulo`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2
          id={`${textId}-titulo`}
          className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]"
        >
          {item.label}
          {!item.required && (
            <span className="ml-1 text-sm font-normal text-slate-600 dark:text-slate-400">
              (opcional)
            </span>
          )}
        </h2>
        <Badge classes={item.statusClasses} className="shrink-0">
          {item.statusLabel}
        </Badge>
      </div>
      {item.hint !== null && (
        <p className="mt-1 text-sm whitespace-pre-line text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
          {item.hint}
        </p>
      )}
      {item.agencyNote !== null && (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 [overflow-wrap:anywhere] dark:bg-amber-500/10 dark:text-amber-100">
          <span className="font-semibold">Recado da agência:</span> {item.agencyNote}
        </p>
      )}
      {item.markedLabel !== null && (
        <p className="mt-2 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
          {item.markedLabel}
        </p>
      )}
      {isText && !item.canMark && item.responseText !== null && (
        <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm whitespace-pre-line [overflow-wrap:anywhere] dark:bg-slate-800/60">
          {item.responseText}
        </p>
      )}
      {item.clientNote !== null && (
        <p className="mt-2 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
          <span className="font-medium">Seu recado:</span> {item.clientNote}
        </p>
      )}

      <MaterialFileList files={item.files} />

      {item.uploadUrl !== null && (
        <div className="mt-3">
          <MaterialUploader
            uploadUrl={item.uploadUrl}
            itemLabel={item.label}
            filesLeft={item.filesLeft}
          />
        </div>
      )}

      {item.canMark && (
        <div className="mt-4 space-y-3 border-t border-slate-200 pt-3 dark:border-slate-700">
          {isText && (
            <Field id={textId} label="Sua resposta" errors={errors.text}>
              <Textarea
                {...fieldA11y(textId, errors.text)}
                rows={4}
                maxLength={MATERIAL_RESPONSE_MAX}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </Field>
          )}
          <Field
            id={noteId}
            label="Recado para a agência (opcional)"
            errors={errors.note}
            hint="Ex.: “mando o resto amanhã” ou “não temos foto da fachada”."
          >
            <Input
              {...fieldA11y(noteId, errors.note)}
              maxLength={MATERIAL_NOTE_MAX}
              autoComplete="off"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              type="button"
              className="min-h-11 w-full sm:w-auto"
              pending={pending && busy === 'sent'}
              pendingLabel="Marcando…"
              disabled={pending && busy !== 'sent'}
              onClick={() => mark('sent')}
            >
              Marcar como enviado
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="min-h-11 w-full sm:w-auto"
              pending={pending && busy === 'unavailable'}
              pendingLabel="Avisando…"
              disabled={pending && busy !== 'unavailable'}
              onClick={() => mark('unavailable')}
            >
              Não tenho isso
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
