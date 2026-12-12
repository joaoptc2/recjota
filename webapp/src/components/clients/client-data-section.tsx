'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { excluirCliente, type FormState } from '@/app/_actions/clients';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { Button } from '@/components/ui/button';
import { DialogClose, DialogContent, DialogRoot } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import { FieldError, fieldA11y, Input, Label } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import {
  CONFIRMATION_MAX,
  deleteConfirmQuestion,
  LGPD_MESSAGES,
  LGPD_TEXTS,
} from '@/shared/rules/lgpd';

/**
 * "Dados do cliente (LGPD)" na página do cliente (o bloco do Blade `agency/clients/show`;
 * ARQUITETURA §30): quem pode editar o cliente (`update`) exporta o .zip; só quem pode excluí-lo
 * (`delete`, o proprietário) vê o aviso em vermelho, o campo da confirmação e "Excluir
 * definitivamente".
 */
export function ClientDataSection({
  clientUlid,
  clientName,
  exportUrl,
  canDelete,
}: {
  clientUlid: string;
  clientName: string;
  /** `CLIENT_ROUTES.exportData(ulid)`. */
  exportUrl: string;
  canDelete: boolean;
}) {
  return (
    <section className="card min-w-0 lg:col-span-3" aria-labelledby="dados-lgpd">
      <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id="dados-lgpd" className="text-sm font-semibold">
          {LGPD_TEXTS.sectionTitle}
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">{LGPD_TEXTS.sectionSubtitle}</p>
      </header>
      <div className="grid min-w-0 gap-6 p-4 lg:grid-cols-2">
        <ClientExport url={exportUrl} />
        {canDelete && <ClientDeleteForm clientUlid={clientUlid} clientName={clientName} />}
      </div>
    </section>
  );
}

type ExportFeedback = { tone: 'success' | 'error'; message: string } | null;

/** Nome do download no `Content-Disposition` (RFC 6266: o `filename*` em UTF-8 primeiro). */
function downloadName(header: string | null): string {
  const extended = /filename\*=UTF-8''([^;]+)/i.exec(header ?? '')?.[1];
  if (extended !== undefined) {
    try {
      return decodeURIComponent(extended);
    } catch {
      // cai no nome simples
    }
  }
  return /filename="([^"]+)"/i.exec(header ?? '')?.[1] ?? 'dados.zip';
}

/** A recusa do servidor em JSON (`{ message }`), ou o texto pelo status. */
async function refusalMessage(response: Response): Promise<string> {
  if (response.headers.get('content-type')?.includes('application/json')) {
    try {
      const body = (await response.json()) as { message?: unknown };
      if (typeof body.message === 'string' && body.message !== '') {
        return body.message;
      }
    } catch {
      // corpo cortado: cai no texto pelo status
    }
  }
  return response.status === 401 ? LGPD_MESSAGES.exportSignedOut : LGPD_MESSAGES.exportUnavailable;
}

/**
 * "Exportar dados (.zip)": com JavaScript, pede o zip com `fetch` e entrega o arquivo ao
 * navegador (o servidor monta em stream; a recusa — limite, permissão, servidor fora — aparece
 * aqui, junto do botão, sem sair da página); sem JavaScript, o formulário vai direto ao route
 * handler e o navegador baixa (como o Blade). O botão continua focável durante a espera.
 */
function ClientExport({ url }: { url: string }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<ExportFeedback>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }
    setPending(true);
    setFeedback(null);
    try {
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { Accept: 'application/zip, application/json' },
          credentials: 'same-origin',
        });
      } catch {
        setFeedback({ tone: 'error', message: LGPD_MESSAGES.exportOffline });
        return;
      }
      if (!response.ok) {
        setFeedback({ tone: 'error', message: await refusalMessage(response) });
        return;
      }
      let blob: Blob;
      try {
        blob = await response.blob();
      } catch {
        setFeedback({ tone: 'error', message: LGPD_MESSAGES.exportInterrupted });
        return;
      }
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = downloadName(response.headers.get('content-disposition'));
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
      setFeedback({ tone: 'success', message: LGPD_TEXTS.exportStarted });
    } finally {
      setPending(false);
    }
  }

  return (
    <form action={url} method="post" onSubmit={submit} className="min-w-0 space-y-3">
      <p className="text-sm">{LGPD_TEXTS.exportDescription}</p>
      <p className="text-xs text-slate-600 dark:text-slate-300">
        {LGPD_TEXTS.exportInternalNotice}
      </p>
      {feedback !== null && (
        <Alert
          type={feedback.tone}
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          data-testid="client-export-feedback"
        >
          {feedback.message}
        </Alert>
      )}
      <Button
        type="submit"
        variant="secondary"
        className="text-xs"
        pending={pending}
        pendingLabel={LGPD_TEXTS.exportPending}
      >
        {LGPD_TEXTS.exportButton}
      </Button>
    </form>
  );
}

const FIELD = 'confirmacao';
const FIELD_ID = 'confirmacao';

/**
 * "Excluir definitivamente": o nome digitado (exato, como no Laravel) e a confirmação num diálogo
 * acessível no lugar do `confirm()` do navegador (CLIENTES-096). Enviar (botão ou Enter no campo)
 * abre o diálogo; só o "Excluir definitivamente" dele envia. A recusa volta no campo, que recebe
 * o foco; sem conexão, o aviso junto do botão (tentar de novo é seguro: se a primeira chegou,
 * a página volta à lista com "já tinha sido excluído").
 */
const ClientDeleteForm = withActionConnection(function ClientDeleteForm({
  clientUlid,
  clientName,
  connection,
}: { clientUlid: string; clientName: string } & ConnectionProp) {
  const { state, formAction, onSubmit, draft, lostAlert } = useConnectedActionState<FormState>(
    connection,
    excluirCliente.bind(null, clientUlid),
    null,
    { messages: LGPD_MESSAGES.deleteConnectionLost },
  );
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmed = useRef(false);
  const submitRef = useRef<HTMLButtonElement>(null);
  // Quem tinha o foco ao abrir o diálogo (o botão ou o campo, pelo Enter): sem `DialogTrigger`, o
  // Radix não sabe para onde devolver o foco e ele cairia no `<body>`.
  const returnFocus = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const errors = fieldErrors(state, FIELD);

  // A recusa (nome errado, vazio) leva o foco ao campo: quem usa teclado ou leitor de tela ouve o
  // erro ligado a ele e corrige ali (nunca o `<body>`).
  useEffect(() => {
    if (state !== null && !state.ok && (state.errors[FIELD]?.length ?? 0) > 0) {
      inputRef.current?.focus();
    }
  }, [state]);

  function submit(event: FormEvent<HTMLFormElement>) {
    if (!confirmed.current) {
      event.preventDefault();
      returnFocus.current =
        document.activeElement instanceof HTMLElement && document.activeElement !== document.body
          ? document.activeElement
          : submitRef.current;
      setOpen(true);
      return;
    }
    confirmed.current = false;
    onSubmit(event);
  }

  /**
   * Fecha o diálogo e devolve o foco **na hora**, não depois: o Radix só devolve o foco num
   * `setTimeout` depois de desmontar o diálogo, e nesse intervalo o foco ficava no `<body>`
   * (o elemento focado saiu da página). Com o `flushSync` o diálogo já saiu (e com ele a trava
   * de foco) quando o foco vai para quem abriu — o leitor de tela nunca passa pelo `<body>`. O
   * `onCloseAutoFocus` abaixo continua, para o caso de o Radix fechar por outro caminho.
   */
  function closeDialog() {
    flushSync(() => setOpen(false));
    const target = returnFocus.current?.isConnected ? returnFocus.current : submitRef.current;
    target?.focus();
  }

  function confirmDeletion() {
    confirmed.current = true;
    closeDialog();
    formRef.current?.requestSubmit();
  }

  const typed = fieldValue(state, FIELD) ?? draft?.[FIELD] ?? '';
  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={submit}
      noValidate
      className="min-w-0 space-y-3"
      data-testid="client-delete-form"
    >
      <p className="text-sm text-rose-700 dark:text-rose-300">{LGPD_TEXTS.deleteWarning}</p>
      <FormAlerts state={state} fields={[FIELD]} className="" />
      <div className="min-w-0">
        <Label htmlFor={FIELD_ID}>{LGPD_TEXTS.confirmLabel}</Label>
        <Input
          {...fieldA11y(FIELD_ID, errors)}
          ref={inputRef}
          key={typed}
          name={FIELD}
          type="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={CONFIRMATION_MAX}
          placeholder={clientName}
          defaultValue={typed}
          required
        />
        <FieldError id={FIELD_ID} messages={errors} />
      </div>
      {lostAlert}
      <SubmitButton
        ref={submitRef}
        variant="danger"
        className="text-xs"
        pendingLabel={LGPD_TEXTS.deletePending}
      >
        {LGPD_TEXTS.deleteButton}
      </SubmitButton>
      <DialogRoot open={open} onOpenChange={(next) => (next ? setOpen(true) : closeDialog())}>
        <DialogContent
          title={LGPD_TEXTS.deleteButton}
          description={deleteConfirmQuestion(clientName)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = returnFocus.current?.isConnected
              ? returnFocus.current
              : submitRef.current;
            target?.focus();
          }}
        >
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button variant="secondary">{LGPD_TEXTS.dialogCancel}</Button>
            </DialogClose>
            <Button variant="danger" onClick={confirmDeletion} data-testid="client-delete-confirm">
              {LGPD_TEXTS.deleteButton}
            </Button>
          </div>
        </DialogContent>
      </DialogRoot>
    </form>
  );
});
