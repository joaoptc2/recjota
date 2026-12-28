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
import { Checkbox, FieldError, fieldA11y, Input, Label } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import {
  COMMERCIAL_LGPD_TEXT,
  SIGNED_CONTRACTS_FIELD,
  signedContractsWarning,
} from '@/shared/rules/commercial/lgpd';
import { FINANCE_LGPD_TEXT } from '@/shared/rules/finance-lgpd';
import {
  CONFIRMATION_MAX,
  deleteConfirmQuestion,
  EXPORT_NONCE_FIELD,
  EXPORT_PRECHECK_HEADER,
  exportStartedCookieName,
  LGPD_MESSAGES,
  LGPD_TEXTS,
} from '@/shared/rules/lgpd';

/**
 * "Dados do cliente (LGPD)" na página do cliente (o bloco do Blade `agency/clients/show`;
 * ARQUITETURA §30): quem pode editar o cliente (`update`) exporta o .zip; só quem pode excluí-lo
 * (`delete`, o proprietário) vê o aviso em vermelho, o campo da confirmação e "Excluir
 * definitivamente". Com contrato assinado (Fase 3, C-D6), o aviso dos contratos e a caixa "Já
 * baixei os PDFs assinados" vêm antes do botão (o servidor também exige a caixa). Com recebimento ou
 * nota fiscal (Fase 4, H.9), o aviso da retenção fiscal: ficam guardados sem o nome.
 */
export function ClientDataSection({
  clientUlid,
  clientName,
  exportUrl,
  canDelete,
  canExport = true,
  signedContracts = 0,
  retainedFinance = false,
}: {
  clientUlid: string;
  clientName: string;
  /** `CLIENT_ROUTES.exportData(ulid)`. */
  exportUrl: string;
  canDelete: boolean;
  /**
   * Todos os módulos do papel (ESPEC-FASE-5, A.4 e X1): sem eles, o botão fica desabilitado com o
   * motivo ao lado (o servidor também recusa com 403).
   */
  canExport?: boolean;
  /** Contratos assinados do cliente (Fase 3): com algum, aviso e caixa obrigatória. */
  signedContracts?: number;
  /** Recebimentos ou notas fiscais que ficam guardados sem o nome (Fase 4): só o aviso. */
  retainedFinance?: boolean;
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
        <ClientExport url={exportUrl} blocked={!canExport} />
        {canDelete && (
          <ClientDeleteForm
            clientUlid={clientUlid}
            clientName={clientName}
            signedContracts={signedContracts}
            retainedFinance={retainedFinance}
          />
        )}
      </div>
    </section>
  );
}

type ExportFeedback = { tone: 'success' | 'error'; message: string } | null;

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

/** Quanto esperar o cookie do download que começou antes de liberar o botão. */
const STARTED_WAIT_MS = 120_000;
const STARTED_POLL_MS = 250;

/** Valor aleatório da página (letras, dígitos, `-` e `_`), devolvido no cookie do download. */
function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

/**
 * O cookie do envio `nonce` chegou (o nome leva o valor da página: cada aba lê só o seu, e duas
 * abas exportando juntas não apagam o aviso uma da outra).
 */
function hasStartedCookie(nonce: string): boolean {
  const prefix = `${exportStartedCookieName(nonce)}=`;
  return document.cookie
    .split(';')
    .map((item) => item.trim())
    .some((item) => item.startsWith(prefix));
}

function clearStartedCookie(nonce: string): void {
  const secure = window.isSecureContext ? '; Secure' : '';
  // biome-ignore lint/suspicious/noDocumentCookie: a Cookie Store API não existe no Safari do iPhone antigo nem no Firefox; o nome é o desta página
  document.cookie = `${exportStartedCookieName(nonce)}=; Max-Age=0; Path=/; SameSite=Lax${secure}`;
}

/**
 * "Exportar dados (.zip)" com **download nativo** (Fase E, ARQUITETURA §30): com JavaScript, o
 * botão pede a pré-checagem (o mesmo POST, `EXPORT_PRECHECK_HEADER`), que não consome nada; a
 * recusa — limite (429), permissão, servidor fora — aparece aqui, junto do botão, sem sair da
 * página. Passou, o formulário é enviado de verdade e o navegador baixa o .zip em stream: nada
 * passa pela memória da página (antes, o `fetch` lia o arquivo inteiro com `response.blob()`).
 * O envio leva um valor aleatório (`EXPORT_NONCE_FIELD`) que a resposta devolve no nome de um
 * cookie curto, um por envio (`exportStartedCookieName`): quando ele chega, o download começou e
 * o botão volta com o aviso; a página apaga só o seu (outra aba exportando junto tem o próprio). Sem JavaScript, o formulário
 * vai direto ao route handler e o navegador baixa (como o Blade). O botão continua focável
 * durante a espera.
 */
function ClientExport({ url, blocked }: { url: string; blocked: boolean }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<ExportFeedback>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const nonceRef = useRef<HTMLInputElement>(null);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearInterval(timer.current);
      }
    },
    [],
  );

  /** Espera o cookie do download com o valor desta página (ou desiste depois do prazo). */
  function waitForDownload(nonce: string) {
    const deadline = Date.now() + STARTED_WAIT_MS;
    timer.current = window.setInterval(() => {
      const started = hasStartedCookie(nonce);
      if (!started && Date.now() < deadline) {
        return;
      }
      if (timer.current !== null) {
        window.clearInterval(timer.current);
        timer.current = null;
      }
      if (started) {
        clearStartedCookie(nonce);
        setFeedback({ tone: 'success', message: LGPD_TEXTS.exportStarted });
      }
      setPending(false);
    }, STARTED_POLL_MS);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || blocked) {
      return;
    }
    setPending(true);
    setFeedback(null);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { Accept: 'application/json', [EXPORT_PRECHECK_HEADER]: '1' },
        credentials: 'same-origin',
      });
    } catch {
      setFeedback({ tone: 'error', message: LGPD_MESSAGES.exportOffline });
      setPending(false);
      return;
    }
    if (!response.ok) {
      setFeedback({ tone: 'error', message: await refusalMessage(response) });
      setPending(false);
      return;
    }
    const form = formRef.current;
    const nonceInput = nonceRef.current;
    if (form === null || nonceInput === null) {
      setPending(false);
      return;
    }
    const nonce = newNonce();
    nonceInput.value = nonce;
    // O envio nativo (não passa pelo `onSubmit`): a resposta com `attachment` vira download e a
    // página continua onde está.
    form.submit();
    waitForDownload(nonce);
  }

  return (
    <form ref={formRef} action={url} method="post" onSubmit={submit} className="min-w-0 space-y-3">
      <input ref={nonceRef} type="hidden" name={EXPORT_NONCE_FIELD} defaultValue="" />
      <p className="text-sm">{LGPD_TEXTS.exportDescription}</p>
      <p className="text-xs text-slate-600 dark:text-slate-300">
        {LGPD_TEXTS.exportInternalNotice}
      </p>
      {blocked && (
        <p
          id="exportar-bloqueado"
          className="text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200"
          data-testid="client-export-blocked"
        >
          {LGPD_MESSAGES.exportNeedsAllModules}
        </p>
      )}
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
        disabled={blocked}
        aria-describedby={blocked ? 'exportar-bloqueado' : undefined}
      >
        {LGPD_TEXTS.exportButton}
      </Button>
    </form>
  );
}

const FIELD = 'confirmacao';
const FIELD_ID = 'confirmacao';
const CONTRACTS_ID = 'contratos-baixados';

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
  signedContracts,
  retainedFinance,
  connection,
}: {
  clientUlid: string;
  clientName: string;
  signedContracts: number;
  retainedFinance: boolean;
} & ConnectionProp) {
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
  const contractErrors = fieldErrors(state, SIGNED_CONTRACTS_FIELD);
  const contractsRef = useRef<HTMLInputElement>(null);

  // A recusa (nome errado, vazio) leva o foco ao campo: quem usa teclado ou leitor de tela ouve o
  // erro ligado a ele e corrige ali (nunca o `<body>`).
  useEffect(() => {
    if (state !== null && !state.ok && (state.errors[FIELD]?.length ?? 0) > 0) {
      inputRef.current?.focus();
    } else if (
      state !== null &&
      !state.ok &&
      (state.errors[SIGNED_CONTRACTS_FIELD]?.length ?? 0) > 0
    ) {
      contractsRef.current?.focus();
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
   * `onCloseAutoFocus` abaixo continua, para o caso de o Radix fechar por outro caminho (e só age
   * se o foco se perdeu).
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
      {signedContracts > 0 && (
        <p
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 [overflow-wrap:anywhere] dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100"
          data-testid="client-delete-signed-contracts"
        >
          {signedContractsWarning(signedContracts)}
        </p>
      )}
      {retainedFinance && (
        <p
          className="rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm text-slate-800 [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          data-testid="client-delete-retained-finance"
        >
          {FINANCE_LGPD_TEXT.eraseNotice}
        </p>
      )}
      <FormAlerts state={state} fields={[FIELD, SIGNED_CONTRACTS_FIELD]} className="" />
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
      {signedContracts > 0 && (
        <div className="min-w-0">
          <Checkbox
            {...fieldA11y(CONTRACTS_ID, contractErrors)}
            ref={contractsRef}
            name={SIGNED_CONTRACTS_FIELD}
            value="1"
            className="items-start [overflow-wrap:anywhere]"
            label={COMMERCIAL_LGPD_TEXT.checkboxLabel}
          />
          <FieldError id={CONTRACTS_ID} messages={contractErrors} />
        </div>
      )}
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
            // O Radix chama isto depois de fechar, num `setTimeout`; o `closeDialog` já devolveu o
            // foco. Só devolve de novo se ele se perdeu (no `<body>`): nunca tira o foco de onde a
            // pessoa já o pôs nesse intervalo (o campo, o botão "Excluindo…").
            const active = document.activeElement;
            if (active !== null && active !== document.body) {
              return;
            }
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
