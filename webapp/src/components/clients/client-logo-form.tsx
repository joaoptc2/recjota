'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useState, useTransition } from 'react';
import { FormAlerts, fieldErrors } from '@/components/auth/form-state';
import { ActionButton } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { Field, fieldA11y } from '@/components/ui/form';
import type { ActionResult } from '@/server/lib/action-result';
import {
  checkLogoFile,
  LOGO_ACCEPTED_MIME,
  LOGO_FIELD,
  LOGO_MAX_BYTES,
  LOGO_MESSAGES,
} from '@/shared/schemas/clients';

type State = ActionResult | null;

function refused(message: string, status: number): ActionResult {
  return { ok: false, message, errors: { [LOGO_FIELD]: [message] }, status };
}

/**
 * Envia a logo ao route handler (`POST /api/clientes/<ulid>/logo`) e lê o
 * `ActionResult` em JSON. Resposta que não é JSON (ex.: 413 de um proxy na
 * frente do servidor) ou falha de rede viram mensagem que diz o que fazer.
 */
async function sendLogo(url: string, body: FormData): Promise<ActionResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      body,
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
  } catch {
    return { ok: false, message: LOGO_MESSAGES.network, errors: {}, status: 0 };
  }
  if (response.headers.get('content-type')?.includes('application/json')) {
    try {
      return (await response.json()) as ActionResult;
    } catch {
      // Corpo cortado: cai na mensagem pelo status.
    }
  }
  if (response.status === 413) {
    return refused(LOGO_MESSAGES.tooLarge, 413);
  }
  return { ok: false, message: LOGO_MESSAGES.unexpected, errors: {}, status: response.status };
}

/**
 * Envio e remoção da logo do cliente. Antes de enviar, confere no navegador
 * o tamanho (até 2 MB) e o tipo que o navegador informa: um arquivo grande
 * nem sai do aparelho e o erro aparece no campo. O servidor confere tudo de
 * novo (o tipo pela assinatura do arquivo) e grava em WebP. Sem JavaScript o
 * formulário vai direto ao route handler, que volta para esta tela com o
 * aviso no topo.
 */
export function ClientLogoForm({
  clientName,
  logoUrl,
  initial,
  uploadUrl,
  remove,
}: {
  clientName: string;
  logoUrl: string | null;
  initial: string;
  /** `CLIENT_ROUTES.logo(ulid)`. */
  uploadUrl: string;
  remove: () => Promise<ActionResult>;
}) {
  const router = useRouter();
  const [state, setState] = useState<State>(null);
  const [pending, startTransition] = useTransition();
  const errors = fieldErrors(state, LOGO_FIELD);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.namedItem(LOGO_FIELD);
    const file = input instanceof HTMLInputElement ? input.files?.[0] : undefined;
    const problem = checkLogoFile(file);
    if (problem !== null) {
      setState(refused(problem, 422));
      return;
    }
    const body = new FormData(form);
    startTransition(async () => {
      const outcome = await sendLogo(uploadUrl, body);
      setState(outcome);
      if (outcome.ok) {
        form.reset();
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        {logoUrl === null ? (
          <span
            aria-hidden="true"
            className="flex size-16 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xl font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-300"
          >
            {initial}
          </span>
        ) : (
          // biome-ignore lint/performance/noImgElement: imagem privada servida pela rota com a policy
          <img
            src={logoUrl}
            alt={`Logo de ${clientName}`}
            className="size-16 shrink-0 rounded-lg border border-slate-200 bg-white object-contain dark:border-slate-700"
          />
        )}
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {logoUrl === null
            ? 'Sem logo: o portal mostra a inicial do cliente na cor dele.'
            : 'Esta logo aparece no cabeçalho do portal do cliente.'}
        </p>
      </div>
      <FormAlerts state={state} fields={[LOGO_FIELD]} />
      <form
        action={uploadUrl}
        method="post"
        encType="multipart/form-data"
        onSubmit={submit}
        noValidate
        className="space-y-3"
      >
        <Field
          id="logo"
          label="Arquivo da logo"
          errors={errors}
          hint={`PNG, JPEG ou WebP de até ${LOGO_MAX_BYTES / (1024 * 1024)} MB. O sistema guarda uma cópia de até 512 px.`}
        >
          <input
            {...fieldA11y('logo', errors)}
            name={LOGO_FIELD}
            type="file"
            accept={LOGO_ACCEPTED_MIME.join(',')}
            required
            onChange={() => setState(null)}
            className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-medium dark:text-slate-300 dark:file:bg-slate-800"
          />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          {logoUrl !== null && (
            <ActionButton
              action={remove}
              confirm={`Remover a logo de ${clientName}? O portal volta a mostrar a inicial.`}
              confirmLabel="Remover logo"
              className=""
            >
              Remover logo
            </ActionButton>
          )}
          <Button type="submit" pending={pending} pendingLabel="Enviando…">
            Enviar logo
          </Button>
        </div>
      </form>
    </div>
  );
}
