'use client';

import { useId, useRef, useState, useTransition } from 'react';
import { desconectarInstagram, historicoPublicacao } from '@/app/_actions/integrations';
import { callActionSafely } from '@/components/feedback/action-connection';
import { ActionButton } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { Alert, Badge, EmptyState } from '@/components/ui/display';
import type { HealthAccountView, PublishLogView } from '@/shared/integrations-view';
import { disconnectConfirmText, PUBLISH_HISTORY_LIMIT } from '@/shared/rules/integrations';
import {
  ERROR_TEXT,
  EXPIRY_TONE_CLASSES,
  HEALTHY_BADGE,
  LIGHT_CLASSES,
  MUTED_TEXT,
  RECONNECT_NEUTRAL,
  RECONNECT_URGENT,
  UNHEALTHY_BADGE,
  WARN_TEXT,
} from './badges';

/** Leitura do histórico sem conexão: só lê, nada a confirmar. */
const HISTORY_CONNECTION_MESSAGES = Object.freeze({
  offline:
    'Sem conexão com o servidor: o histórico não foi carregado. Confira a conexão e abra de novo.',
  badResponse:
    'O servidor não respondeu direito (ele pode estar sendo atualizado). Aguarde alguns instantes e abra o histórico de novo.',
});

type HistoryState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; logs: PublishLogView[] };

/**
 * Lista da "Saúde das integrações" (INSTAGRAM-177 a INSTAGRAM-182, INSTAGRAM-358): um
 * histórico aberto por vez (abrir outra conta fecha a anterior; clicar de novo fecha), lido
 * por Server Action que autoriza de novo a cada abertura — nada do navegador vale como
 * permissão. O botão continua montado (só o texto muda), então o foco fica nele; o painel é
 * uma região ligada por `aria-controls`, com o estado de carregamento anunciado.
 */
export function IntegrationHealthList({ accounts }: { accounts: HealthAccountView[] }) {
  const [open, setOpen] = useState<string | null>(null);
  // A resposta que chega depois de fechar (ou de abrir outra conta) é descartada.
  const openRef = useRef<string | null>(null);
  const [history, setHistory] = useState<HistoryState>({ status: 'loading' });
  const [, startTransition] = useTransition();
  const baseId = useId();

  function toggle(ulid: string) {
    if (open === ulid) {
      openRef.current = null;
      setOpen(null);
      return;
    }
    openRef.current = ulid;
    setOpen(ulid);
    setHistory({ status: 'loading' });
    startTransition(async () => {
      const result = await callActionSafely(
        () => historicoPublicacao(ulid),
        HISTORY_CONNECTION_MESSAGES,
      );
      if (openRef.current !== ulid) {
        return;
      }
      setHistory(
        result.ok
          ? { status: 'ready', logs: result.data?.logs ?? [] }
          : { status: 'error', message: result.message },
      );
    });
  }

  if (accounts.length === 0) {
    return (
      <EmptyState
        title="Nenhuma conta conectada"
        action={{ label: 'Ver clientes', href: '/painel/clientes' }}
      >
        Abra a página de um cliente e clique em &quot;Conectar Instagram&quot;. Autorize com um
        perfil que administre a conta profissional do cliente; a conta aparece aqui com o semáforo,
        a validade do token e a cota de publicação.
      </EmptyState>
    );
  }

  return (
    <ul data-testid="saude-contas">
      {accounts.map((account) => {
        const isOpen = open === account.ulid;
        const panelId = `${baseId}-historico-${account.ulid}`;
        return (
          <li
            key={account.ulid}
            className="border-b border-slate-100 last:border-0 dark:border-slate-800"
          >
            <div className="flex flex-col gap-3 px-4 py-3 lg:flex-row lg:items-center">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span
                  className={`mt-1.5 size-3 shrink-0 rounded-full ${LIGHT_CLASSES[account.light]}`}
                  title={account.statusLabel}
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-sm font-medium [overflow-wrap:anywhere]">
                    <span className="sr-only">Status: {account.statusLabel}. </span>
                    {account.handle}{' '}
                    <span className={`font-normal ${MUTED_TEXT}`}>· {account.clientLabel}</span>
                  </p>
                  <p className={`text-xs ${MUTED_TEXT}`}>
                    {account.platformLabel} · {account.accountTypeLabel} · {account.statusLabel}
                  </p>
                  {account.lastError !== null && account.lastError !== '' && (
                    <p
                      className={`mt-1 text-xs [overflow-wrap:anywhere] ${account.needsReconnection ? ERROR_TEXT : MUTED_TEXT}`}
                    >
                      Último erro: {account.lastError}
                    </p>
                  )}
                  {account.scopeNotices.map((notice) => (
                    <p
                      key={notice}
                      data-testid="aviso-permissao"
                      className={`mt-1 text-xs [overflow-wrap:anywhere] ${WARN_TEXT}`}
                    >
                      {notice}
                    </p>
                  ))}
                </div>
              </div>

              <dl className="grid shrink-0 grid-cols-2 gap-x-6 gap-y-1 text-xs lg:w-72">
                <dt className={MUTED_TEXT}>Token vence em</dt>
                <dd className={`font-medium ${EXPIRY_TONE_CLASSES[account.tokenExpiry.tone]}`}>
                  {account.tokenExpiry.text}
                </dd>
                <dt className={MUTED_TEXT}>Cota (24h)</dt>
                <dd className={`font-medium ${account.quota?.exhausted ? ERROR_TEXT : ''}`}>
                  {account.quota === null ? (
                    'indisponível'
                  ) : (
                    <>
                      {account.quota.used}/{account.quota.total}{' '}
                      <span className={`font-normal ${MUTED_TEXT}`}>
                        desde {account.quota.since}
                      </span>
                    </>
                  )}
                </dd>
              </dl>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {account.canViewLogs && (
                  <Button
                    variant="secondary"
                    className="px-3 py-1.5 text-xs"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggle(account.ulid)}
                  >
                    {isOpen ? 'Fechar histórico' : 'Histórico de publicação'}
                  </Button>
                )}
                {account.reconnectHref !== null && (
                  <a
                    href={account.reconnectHref}
                    className={`inline-flex items-center rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                      account.needsReconnection ? RECONNECT_URGENT : RECONNECT_NEUTRAL
                    }`}
                  >
                    Reconectar
                  </a>
                )}
                {account.canDisconnect && (
                  <ActionButton
                    action={desconectarInstagram.bind(null, account.ulid)}
                    confirm={disconnectConfirmText(account.handle, account.clientLabel)}
                    confirmLabel="Desconectar"
                    pendingLabel="Desconectando…"
                  >
                    Desconectar
                  </ActionButton>
                )}
              </div>
            </div>

            {isOpen && (
              <section
                id={panelId}
                aria-label={`Histórico de publicação de ${account.handle}`}
                aria-busy={history.status === 'loading'}
                className="border-t border-slate-100 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-900/60"
              >
                <h3 className={`text-xs font-semibold uppercase tracking-wide ${MUTED_TEXT}`}>
                  Últimas {PUBLISH_HISTORY_LIMIT} chamadas do motor de publicação
                </h3>
                <div aria-live="polite">
                  {history.status === 'loading' && (
                    <p className={`mt-2 text-sm ${MUTED_TEXT}`}>Carregando o histórico…</p>
                  )}
                  {history.status === 'error' && (
                    <Alert type="error" className="mt-2">
                      {history.message}
                    </Alert>
                  )}
                  {history.status === 'ready' && history.logs.length === 0 && (
                    <p className={`mt-2 text-sm ${MUTED_TEXT}`}>
                      Nenhuma chamada registrada para esta conta ainda. O histórico começa no
                      primeiro post agendado.
                    </p>
                  )}
                  {history.status === 'ready' && history.logs.length > 0 && (
                    <ol className="mt-2 space-y-2">
                      {history.logs.map((log, index) => (
                        <li
                          // biome-ignore lint/suspicious/noArrayIndexKey: a lista é só leitura e não muda de ordem.
                          key={index}
                          className="rounded-lg bg-white p-3 text-xs dark:bg-slate-900"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge classes={log.succeeded ? HEALTHY_BADGE : UNHEALTHY_BADGE}>
                              {log.succeeded ? 'ok' : 'falha'}
                            </Badge>
                            <span className="font-medium">{log.stageLabel}</span>
                            <span className={MUTED_TEXT}>tentativa {log.attempt}</span>
                            <span className={MUTED_TEXT}>{log.createdAt}</span>
                            {log.postHref !== null && (
                              <a
                                href={log.postHref}
                                className="ml-auto text-brand-600 hover:underline dark:text-brand-400"
                              >
                                ver post
                              </a>
                            )}
                          </div>
                          {log.error !== null && (
                            <p className={`mt-1 [overflow-wrap:anywhere] ${ERROR_TEXT}`}>
                              {log.error}
                            </p>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </section>
            )}
          </li>
        );
      })}
    </ul>
  );
}
