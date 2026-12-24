'use client';

import { useEffect, useRef, useState } from 'react';
import {
  type ApprovalPanelState,
  enviarPelaPagina,
  reemitirLink,
  revogarLink,
} from '@/app/_actions/approvals';
import {
  type ConnectionProp,
  callActionSafely,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { ActionButton } from '@/components/feedback/page-feedback';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Alert, Badge } from '@/components/ui/display';
import { isFocusUnclaimed } from '@/components/ui/form-keyboard';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ApprovalLinkRowView, PostApprovalPanel } from '@/shared/approvals-view';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { APPROVAL_FORM_FIELDS as F } from '@/shared/schemas/approvals';
import { IssuedLinks } from './issued-links';

const OVERDUE_BADGE =
  'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30';

/**
 * Seção "Aprovação" da página do post: o pedido pendente (desde quando, por
 * quem, o prazo e o atraso), a última decisão (quem, quando, por onde, qual
 * versão; APROVACAO-291), o envio que cabe na situação ("Enviar para
 * aprovação", "Enviar para revisão interna", "Enviar ao cliente", "Reenviar
 * link", "Gerar link") e os links emitidos, com "Revogar" e "Reemitir".
 * Texto com dado do usuário (quem pediu, quem decidiu, a nota, o
 * destinatário) quebra em qualquer ponto: a 390 px a página não alarga.
 *
 * O retorno do envio fica junto do botão, com os links recém-emitidos para
 * copiar ou mandar por WhatsApp (o token só existe nesse instante). O foco
 * fica no botão (indisponível por `aria-disabled` durante o envio); se a tela
 * relida tirou o botão (o post foi para uma situação sem envio), o foco vai
 * para o retorno, nunca para o `<body>`. Sem conexão (o `fetch` da Server
 * Action rejeita) ou com a resposta inesperada do servidor (o 502 do proxy no
 * deploy), só o envio é montado de novo, com o aviso no lugar do retorno, que
 * recebe o foco (`withActionConnection`; antes a página inteira virava o
 * "Erro 500"). "Revogar" sem conexão diz o mesmo no topo da página.
 */
export function PostApprovalSection({ panel }: { panel: PostApprovalPanel }) {
  return (
    <section className="card min-w-0" aria-labelledby="aprovacao" data-testid="approval-panel">
      <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id="aprovacao" className="text-sm font-semibold">
          Aprovação
        </h2>
      </header>
      <div className="space-y-3 p-4 text-sm">
        {panel.pending !== null ? (
          <p className="min-w-0 [overflow-wrap:anywhere]" data-testid="approval-pending">
            Aguardando o cliente desde {panel.pending.requestedAtLabel}
            {panel.pending.requestedBy !== null && ` (enviado por ${panel.pending.requestedBy})`}.
            {panel.pending.dueAtLabel !== null && <> Prazo: {panel.pending.dueAtLabel}.</>}{' '}
            {panel.pending.overdue && <Badge classes={OVERDUE_BADGE}>prazo vencido</Badge>}
          </p>
        ) : (
          <p className="text-slate-600 dark:text-slate-300">
            Nenhum pedido aguardando o cliente nesta versão.
          </p>
        )}
        {panel.lastDecision !== null && (
          <div
            className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60"
            data-testid="approval-last-decision"
          >
            <p className="[overflow-wrap:anywhere]">{panel.lastDecision.label}</p>
            {panel.lastDecision.note !== null && (
              <p className="mt-1 whitespace-pre-line text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                “{panel.lastDecision.note}”
              </p>
            )}
          </div>
        )}
        {panel.internalReviewRequired && (
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Este cliente pede revisão interna: o post passa pela equipe antes de ir ao cliente.
          </p>
        )}

        {/* Sem conexão, só o envio é montado de novo (com o aviso): os links reemitidos nas
            linhas abaixo continuam na tela. */}
        <SendForApproval panel={panel} />

        {panel.canManageLinks && <ApprovalLinksDetails links={panel.links} />}
      </div>
    </section>
  );
}

/** O envio que cabe na situação e o retorno dele, com os links recém-emitidos. */
const SendForApproval = withActionConnection(function SendForApproval({
  panel,
  connection,
}: { panel: PostApprovalPanel } & ConnectionProp) {
  const { state, formAction, onSubmit, lostAlert } = useConnectedActionState<ApprovalPanelState>(
    connection,
    enviarPelaPagina,
    null,
    { messages: APPROVAL_MESSAGES.sendConnectionLost },
  );
  const feedbackRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (state === null) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const region = feedbackRef.current;
      if (
        region !== null &&
        isFocusUnclaimed<Node>(document.activeElement, document.body, [region])
      ) {
        region.focus({ preventScroll: true });
        region.scrollIntoView({ block: 'nearest' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [state]);

  const blockers = state !== null && !state.ok ? (state.errors.blockers ?? []) : [];

  return (
    <>
      {panel.sendLabel !== null && (
        <form action={formAction} onSubmit={onSubmit} noValidate>
          <input type="hidden" name={F.postUlid} value={panel.postUlid} />
          <input type="hidden" name={F.expectedVersion} value={panel.version} />
          <input type="hidden" name={F.expectedStatus} value={panel.status} />
          <SubmitButton ref={buttonRef} pendingLabel="Enviando…" data-testid="approval-send">
            {panel.sendLabel}
          </SubmitButton>
        </form>
      )}
      {panel.sendNote !== null && (
        <p className="text-xs text-slate-600 dark:text-slate-400">{panel.sendNote}</p>
      )}

      <div
        ref={feedbackRef}
        tabIndex={-1}
        aria-live="polite"
        className="min-w-0 space-y-3 rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-brand-600"
        data-testid="approval-feedback"
      >
        {state !== null && (
          <Alert type={state.ok ? 'success' : 'error'} live={false}>
            {state.message}
            {blockers.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {blockers.map((blocker) => (
                  <li key={blocker}>{blocker}</li>
                ))}
              </ul>
            )}
          </Alert>
        )}
        {state?.ok && state.data && <IssuedLinks links={state.data.links} />}
        {lostAlert}
      </div>
    </>
  );
});

/**
 * "Links enviados ({n})": a lista dos links emitidos para o post, com
 * "Revogar" e "Reemitir" em cada um (página do post e painel da fila da
 * agência). Sem links, nada.
 */
export function ApprovalLinksDetails({ links }: { links: ApprovalLinkRowView[] }) {
  if (links.length === 0) {
    return null;
  }
  return (
    <details className="group" data-testid="approval-links">
      <summary className="cursor-pointer text-sm font-medium text-brand-700 dark:text-brand-300">
        Links enviados ({links.length})
      </summary>
      <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
        {links.map((link) => (
          <LinkRow key={link.ulid} link={link} />
        ))}
      </ul>
    </details>
  );
}

/**
 * Um link emitido, com "Revogar" e "Reemitir" (no Laravel não havia nenhum
 * dos dois, APROVACAO-034). Revogar confirma num diálogo e mostra o retorno
 * no topo da página (o botão some com o link revogado; o foco vai para o
 * retorno). Reemitir confirma, revoga o link e os outros que ainda valem
 * para a mesma pessoa (inclusive o que saiu de uma reemissão anterior, se a
 * agência reemitir pela linha antiga) e emite outro para o mesmo
 * destinatário (por e-mail, quando o link tem e-mail): o link novo aparece
 * **nesta linha**, para copiar ou mandar por WhatsApp (o token em claro só
 * existe agora), e o foco volta ao botão, que continua na tela (fica também
 * no link revogado). O retorno é estado desta linha (a `key` é o ULID): a
 * tela relida (`refresh()`) acrescenta o link novo à lista sem apagá-lo.
 * Na linha de quem não é mais aprovador do cliente não há "Reemitir": um
 * texto curto diz por quê (VS-02; o servidor também recusaria).
 */
function LinkRow({ link }: { link: ApprovalLinkRowView }) {
  const [reissued, setReissued] = useState<ApprovalPanelState>(null);
  return (
    <li className="min-w-0 py-2" data-testid="approval-link" data-link={link.ulid}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium [overflow-wrap:anywhere]">{link.recipientLabel}</p>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Emitido em {link.createdAtLabel} · vale até {link.expiresAtLabel} · {link.usesLabel}
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {link.unavailableReason ?? 'Válido'}
          </p>
        </div>
        {(link.canReissue || link.canRevoke || link.notApproverNote !== null) && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {link.notApproverNote !== null && (
              <p
                className="min-w-0 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400"
                data-testid="link-not-approver"
              >
                {link.notApproverNote}
              </p>
            )}
            {link.canReissue && (
              <ConfirmButton
                title={
                  link.hasRecipient
                    ? `Reemitir o link de ${link.recipientLabel}?`
                    : 'Reemitir este link avulso?'
                }
                description={
                  !link.hasRecipient
                    ? APPROVAL_MESSAGES.linkReissueConfirmAvulso
                    : link.reissueEmails
                      ? APPROVAL_MESSAGES.linkReissueConfirm
                      : APPROVAL_MESSAGES.linkReissueConfirmNoEmail
                }
                confirmLabel="Reemitir"
                cancelLabel="Voltar"
                pendingLabel="Reemitindo…"
                confirmVariant="primary"
                className="px-3 py-1.5 text-xs"
                onConfirm={async () => {
                  // Sem rede (ou com a resposta inesperada do servidor): aviso na linha, sem
                  // afirmar que nada mudou (não dá para saber se o pedido chegou ao servidor).
                  setReissued(
                    await callActionSafely(
                      () => reemitirLink(link.ulid),
                      APPROVAL_MESSAGES.linkReissueConnectionLost,
                    ),
                  );
                }}
              >
                Reemitir
              </ConfirmButton>
            )}
            {link.canRevoke && (
              <ActionButton
                action={revogarLink.bind(null, link.ulid)}
                connectionLostMessage={APPROVAL_MESSAGES.linkRevokeConnectionLost}
                confirm={`Revogar o link de ${link.recipientLabel}? Quem tiver este link não consegue mais decidir por ele.`}
                confirmLabel="Revogar"
                pendingLabel="Revogando…"
              >
                Revogar
              </ActionButton>
            )}
          </div>
        )}
      </div>
      <div aria-live="polite" className="min-w-0" data-testid="reissue-feedback">
        {reissued !== null && (
          <div className="mt-2 space-y-2">
            <Alert type={reissued.ok ? 'success' : 'error'} live={false}>
              {reissued.message}
            </Alert>
            {reissued.ok && reissued.data && <IssuedLinks links={reissued.data.links} />}
          </div>
        )}
      </div>
    </li>
  );
}
