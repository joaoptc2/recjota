'use client';

import { useId, useState, useTransition } from 'react';
import {
  conferirItemMaterial,
  registrarItemEmNomeDoCliente,
} from '@/app/_actions/material-requests';
import { type ConnectionFailure, callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { UNEXPECTED_CONNECTION_MESSAGE } from '@/components/planning/messages';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Badge } from '@/components/ui/display';
import { Field, fieldA11y, Input, Textarea } from '@/components/ui/form';
import type { ActionResult } from '@/server/lib/action-result';
import { MaterialItemKind } from '@/shared/enums/material-item-kind';
import {
  MATERIAL_NOTE_MAX,
  MATERIAL_RESPONSE_MAX,
  type MaterialItemView,
} from '@/shared/rules/material-requests';
import { MaterialFileList } from './material-file-list';
import { MaterialUploader } from './material-uploader';

type Panel = 'redo' | 'onBehalf' | null;
type Busy = 'accept' | 'redo' | 'onBehalf' | null;
type Outcome = ActionResult | ConnectionFailure;

/**
 * Cartão de um item do pedido na agência (ESPEC-FASE-5, FA.5; trilha A2): o que foi pedido, a
 * resposta ou os arquivos do cliente, e os botões da conferência — "Aceitar", "Pedir de novo"
 * (com o recado obrigatório ao cliente) e "Dispensar" (com confirmação). "Registrar em nome do
 * cliente" guarda o que chegou por fora (WhatsApp, e-mail): no item de texto, a resposta; no de
 * foto ou vídeo, os arquivos enviados aqui mesmo por "Enviar arquivos". Os botões ficam em coluna
 * no celular; o retorno vai para o aviso do topo da página.
 */
export function AgencyItemCard({ item }: { item: MaterialItemView }) {
  const show = usePageFeedback();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<Busy>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [note, setNote] = useState('');
  const [text, setText] = useState(item.responseText ?? '');
  const [errors, setErrors] = useState<Record<string, string[] | undefined>>({});
  const baseId = useId();
  const noteId = `${baseId}-recado`;
  const textId = `${baseId}-resposta`;
  const isText = item.kind === MaterialItemKind.Text;

  /** `call` já passa pela borda de conexão (`callActionSafely`). */
  function run(kind: Exclude<Busy, null>, call: () => Promise<Outcome>) {
    setBusy(kind);
    startTransition(async () => {
      const result = await call();
      setBusy(null);
      if (result.ok) {
        setErrors({});
        setNote('');
        setPanel(null);
      } else if ('errors' in result) {
        setErrors(result.errors);
      }
      show(result);
    });
  }

  const anyReview = item.review.accept || item.review.redo || item.review.dismiss;

  return (
    <li data-material-item={item.ulid} className="card min-w-0 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">
            {item.label}
            {!item.required && (
              <span className="ml-1 font-normal text-slate-600 dark:text-slate-400">
                (opcional)
              </span>
            )}
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-400">{item.kindLabel}</p>
        </div>
        <Badge classes={item.statusClasses} className="shrink-0">
          {item.statusLabel}
        </Badge>
      </div>
      {item.hint !== null && (
        <p className="mt-1 text-sm whitespace-pre-line text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
          {item.hint}
        </p>
      )}
      {item.markedLabel !== null && (
        <p className="mt-2 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
          {item.markedLabel}
        </p>
      )}
      {isText && item.responseText !== null && (
        <div className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm whitespace-pre-line [overflow-wrap:anywhere] dark:bg-slate-800/60">
          <span className="sr-only">Resposta do cliente: </span>
          {item.responseText}
        </div>
      )}
      {item.clientNote !== null && (
        <p className="mt-2 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
          <span className="font-medium">Recado do cliente:</span> {item.clientNote}
        </p>
      )}
      {item.agencyNote !== null && (
        <p className="mt-2 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300">
          <span className="font-medium">Recado da agência:</span> {item.agencyNote}
        </p>
      )}

      <MaterialFileList files={item.files} />

      {item.uploadUrl !== null && (
        <div className="mt-3">
          <MaterialUploader
            uploadUrl={item.uploadUrl}
            itemLabel={item.label}
            filesLeft={item.filesLeft}
            buttonLabel="Enviar arquivos"
          />
        </div>
      )}

      {(anyReview || item.canRegisterOnBehalf) && (
        <div className="mt-4 flex flex-col gap-2 border-t border-slate-200 pt-3 sm:flex-row sm:flex-wrap dark:border-slate-700">
          {item.review.accept && (
            <Button
              type="button"
              className="min-h-11 w-full sm:w-auto"
              pending={pending && busy === 'accept'}
              pendingLabel="Aceitando…"
              disabled={pending && busy !== 'accept'}
              onClick={() =>
                run('accept', () =>
                  callActionSafely(
                    () => conferirItemMaterial(item.ulid, 'accept', null),
                    UNEXPECTED_CONNECTION_MESSAGE,
                  ),
                )
              }
            >
              Aceitar
            </Button>
          )}
          {item.review.redo && (
            <Button
              type="button"
              variant="secondary"
              className="min-h-11 w-full sm:w-auto"
              aria-expanded={panel === 'redo'}
              aria-controls={`${baseId}-painel`}
              onClick={() => {
                setErrors({});
                setPanel(panel === 'redo' ? null : 'redo');
              }}
            >
              Pedir de novo
            </Button>
          )}
          {item.canRegisterOnBehalf && (
            <Button
              type="button"
              variant="secondary"
              className="min-h-11 w-full sm:w-auto"
              aria-expanded={panel === 'onBehalf'}
              aria-controls={`${baseId}-painel`}
              onClick={() => {
                setErrors({});
                setPanel(panel === 'onBehalf' ? null : 'onBehalf');
              }}
            >
              Registrar em nome do cliente
            </Button>
          )}
          {item.review.dismiss && (
            <ConfirmButton
              title={`Dispensar "${item.label}"?`}
              description="O cliente não precisa mais mandar este item. Ele deixa de contar como faltando."
              confirmLabel="Dispensar"
              pendingLabel="Dispensando…"
              variant="ghost"
              className="min-h-11 w-full sm:w-auto"
              onConfirm={async () => {
                show(
                  await callActionSafely(
                    () => conferirItemMaterial(item.ulid, 'dismiss', null),
                    UNEXPECTED_CONNECTION_MESSAGE,
                  ),
                );
              }}
            >
              Dispensar
            </ConfirmButton>
          )}
        </div>
      )}

      <div id={`${baseId}-painel`}>
        {panel === 'redo' && (
          <form
            className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60"
            onSubmit={(event) => {
              event.preventDefault();
              run('redo', () =>
                callActionSafely(
                  () => conferirItemMaterial(item.ulid, 'redo', note),
                  UNEXPECTED_CONNECTION_MESSAGE,
                ),
              );
            }}
            noValidate
          >
            <Field
              id={noteId}
              label="O que o cliente precisa mandar de novo"
              errors={errors.note}
              hint="Ex.: “a foto ficou escura, mande outra com luz do dia”."
            >
              <Input
                {...fieldA11y(noteId, errors.note)}
                maxLength={MATERIAL_NOTE_MAX}
                autoComplete="off"
                aria-required="true"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                type="submit"
                className="min-h-11 w-full sm:w-auto"
                pending={pending && busy === 'redo'}
                pendingLabel="Enviando…"
              >
                Pedir de novo ao cliente
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 w-full sm:w-auto"
                onClick={() => setPanel(null)}
              >
                Voltar
              </Button>
            </div>
          </form>
        )}
        {panel === 'onBehalf' && (
          <form
            className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60"
            onSubmit={(event) => {
              event.preventDefault();
              run('onBehalf', () =>
                callActionSafely(
                  () =>
                    registrarItemEmNomeDoCliente(
                      item.ulid,
                      isText ? text : null,
                      note === '' ? null : note,
                    ),
                  UNEXPECTED_CONNECTION_MESSAGE,
                ),
              );
            }}
            noValidate
          >
            {isText ? (
              <Field id={textId} label="Resposta que o cliente mandou" errors={errors.text}>
                <Textarea
                  {...fieldA11y(textId, errors.text)}
                  rows={4}
                  maxLength={MATERIAL_RESPONSE_MAX}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              </Field>
            ) : (
              <p className="text-sm text-slate-700 dark:text-slate-300">
                Envie os arquivos que o cliente mandou por fora em “Enviar arquivos”, acima, e
                registre aqui.
              </p>
            )}
            <Field id={noteId} label="Observação (opcional)" errors={errors.note}>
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
                type="submit"
                className="min-h-11 w-full sm:w-auto"
                pending={pending && busy === 'onBehalf'}
                pendingLabel="Registrando…"
              >
                Registrar
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 w-full sm:w-auto"
                onClick={() => setPanel(null)}
              >
                Voltar
              </Button>
            </div>
          </form>
        )}
      </div>
    </li>
  );
}
