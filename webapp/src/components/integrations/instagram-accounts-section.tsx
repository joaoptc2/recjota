import { desconectarInstagram } from '@/app/_actions/integrations';
import { ActionButton } from '@/components/feedback/page-feedback';
import { buttonClasses } from '@/components/ui/button';
import { Badge, EmptyState } from '@/components/ui/display';
import type { ClientAccountsSection } from '@/shared/integrations-view';
import { disconnectConfirmText } from '@/shared/rules/integrations';
import {
  ERROR_TEXT,
  HEALTHY_BADGE,
  MUTED_TEXT,
  RECONNECT_NEUTRAL,
  RECONNECT_URGENT,
  UNHEALTHY_BADGE,
  WARN_TEXT,
} from './badges';

/**
 * Bloco "Contas conectadas" da página do cliente (CLIENTES-140, CLIENTES-141, TELAS-121,
 * INSTAGRAM-174, INSTAGRAM-183): "Conectar Instagram" para quem tem `create`, uma linha por
 * conta com a validade do acesso no fuso do cliente, o último erro e "Reconectar" quando a
 * conta precisa, e "Desconectar" (INSTAGRAM-383) para quem tem `delete`. A conta conectada sem a
 * permissão de métricas (ou de comentários) mostra o aviso em âmbar, que não bloqueia nada, e um
 * "Reconectar" neutro (ARQUITETURA §24). "Conectar" e "Reconectar" são `<a>` comuns (sem
 * prefetch): cada visita cria um pedido de autorização. O @ da conta, o erro e o aviso quebram em
 * qualquer ponto (390 px sem rolagem lateral).
 */
export function InstagramAccountsSection({
  section,
  clientName,
}: {
  section: ClientAccountsSection;
  clientName: string;
}) {
  return (
    <section className="card min-w-0 lg:col-span-2" aria-labelledby="contas-conectadas">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id="contas-conectadas" className="text-sm font-semibold">
          Contas conectadas
        </h2>
        {section.canCreate && (
          <a
            href={section.connectHref}
            className={buttonClasses('primary', { className: 'shrink-0 px-3 py-1.5 text-xs' })}
          >
            Conectar Instagram
          </a>
        )}
      </header>
      {section.accounts.length === 0 ? (
        <EmptyState title="Nenhuma conta conectada">
          {section.canCreate
            ? 'Clique em "Conectar Instagram" e autorize com um perfil que administre a conta profissional do cliente. Sem isso, os posts aprovados não têm para onde ir.'
            : 'Peça a um gestor de contas para conectar o Instagram deste cliente. Até lá, o conteúdo pode ser criado e aprovado normalmente.'}
        </EmptyState>
      ) : (
        <ul data-testid="contas-instagram">
          {section.accounts.map((account) => (
            <li
              key={account.ulid}
              className="flex flex-col gap-2 border-b border-slate-100 px-4 py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium [overflow-wrap:anywhere]">{account.handle}</p>
                <p className={`text-xs ${MUTED_TEXT}`}>
                  {account.platformLabel} · {account.accountTypeLabel}
                  {account.validUntil !== null && <> · acesso válido até {account.validUntil}</>}
                </p>
                {account.lastError !== null && (
                  <p className={`mt-1 text-xs [overflow-wrap:anywhere] ${ERROR_TEXT}`}>
                    {account.lastError}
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
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Badge classes={account.healthy ? HEALTHY_BADGE : UNHEALTHY_BADGE}>
                  {account.statusLabel}
                </Badge>
                {account.reconnectHref !== null && (
                  <a
                    href={account.reconnectHref}
                    className={`inline-flex items-center rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                      account.healthy ? RECONNECT_NEUTRAL : RECONNECT_URGENT
                    }`}
                  >
                    Reconectar
                  </a>
                )}
                {account.canDisconnect && (
                  <ActionButton
                    action={desconectarInstagram.bind(null, account.ulid)}
                    confirm={disconnectConfirmText(account.handle, clientName)}
                    confirmLabel="Desconectar"
                    pendingLabel="Desconectando…"
                  >
                    Desconectar
                  </ActionButton>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
