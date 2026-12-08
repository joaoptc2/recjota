'use client';

import { useActionState, useEffect, useRef } from 'react';
import { type ApprovalPanelState, enviarPelaPagina, revogarLink } from '@/app/_actions/approvals';
import { ActionButton } from '@/components/feedback/page-feedback';
import { Alert, Badge } from '@/components/ui/display';
import { isFocusUnclaimed } from '@/components/ui/form-keyboard';
import { SubmitButton } from '@/components/ui/submit-button';
import type { PostApprovalPanel } from '@/shared/approvals-view';
import { APPROVAL_FORM_FIELDS as F } from '@/shared/schemas/approvals';
import { IssuedLinks } from './issued-links';

const OVERDUE_BADGE =
  'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30';

/**
 * Seção "Aprovação" da página do post: o pedido pendente (desde quando, por
 * quem, o prazo e o atraso), a última decisão (quem, quando, por onde, qual
 * versão; APROVACAO-291), o envio que cabe na situação ("Enviar para
 * aprovação", "Enviar para revisão interna", "Enviar ao cliente", "Reenviar
 * link", "Gerar link") e os links emitidos, com "Revogar".
 *
 * O retorno do envio fica junto do botão, com os links recém-emitidos para
 * copiar ou mandar por WhatsApp (o token só existe nesse instante). O foco
 * fica no botão (indisponível por `aria-disabled` durante o envio); se a tela
 * relida tirou o botão (o post foi para uma situação sem envio), o foco vai
 * para o retorno, nunca para o `<body>`.
 */
export function PostApprovalSection({ panel }: { panel: PostApprovalPanel }) {
  const [state, formAction] = useActionState<ApprovalPanelState, FormData>(enviarPelaPagina, null);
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
    <section className="card min-w-0" aria-labelledby="aprovacao" data-testid="approval-panel">
      <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id="aprovacao" className="text-sm font-semibold">
          Aprovação
        </h2>
      </header>
      <div className="space-y-3 p-4 text-sm">
        {panel.pending !== null ? (
          <p data-testid="approval-pending">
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

        {panel.sendLabel !== null && (
          <form action={formAction} noValidate>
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
        </div>

        {panel.canManageLinks && panel.links.length > 0 && (
          <details className="group" data-testid="approval-links">
            <summary className="cursor-pointer text-sm font-medium text-brand-700 dark:text-brand-300">
              Links enviados ({panel.links.length})
            </summary>
            <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
              {panel.links.map((link) => (
                <li
                  key={link.ulid}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="min-w-0">
                    <p className="font-medium [overflow-wrap:anywhere]">{link.recipientLabel}</p>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Emitido em {link.createdAtLabel} · vale até {link.expiresAtLabel} ·{' '}
                      {link.usesLabel}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {link.unavailableReason ?? 'Válido'}
                    </p>
                  </div>
                  {link.canRevoke && (
                    <ActionButton
                      action={revogarLink.bind(null, link.ulid)}
                      confirm={`Revogar o link de ${link.recipientLabel}? Quem tiver este link não consegue mais decidir por ele.`}
                      confirmLabel="Revogar"
                      pendingLabel="Revogando…"
                    >
                      Revogar
                    </ActionButton>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
