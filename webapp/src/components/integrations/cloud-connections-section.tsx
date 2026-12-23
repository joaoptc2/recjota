import { desconectarNuvem } from '@/app/_actions/cloud';
import { ActionButton } from '@/components/feedback/page-feedback';
import { Badge, EmptyState } from '@/components/ui/display';
import type { ClientCloudSection } from '@/shared/cloud-view';
import { CLOUD_MESSAGES } from '@/shared/rules/cloud';
import { ERROR_TEXT, HEALTHY_BADGE, MUTED_TEXT, UNHEALTHY_BADGE } from './badges';

/**
 * Bloco "Arquivos na nuvem" da página do cliente (MIDIA-205 a MIDIA-208, MIDIA-366,
 * CLIENTES-142, CLIENTES-144; ARQUITETURA, seção 26): "Conectar Google Drive" e "Conectar
 * OneDrive" para quem pode criar conexão (sempre, mesmo com conexão do provedor: outra conta
 * cria outro registro), uma linha por conexão com os arquivos importados, a data do
 * consentimento, o último erro e "Reconectar" ou "Desconectar" (com confirmação). O retorno do
 * OAuth e da desconexão aparece uma vez só, no alerta do topo (no Laravel o erro aparecia
 * também numa faixa da seção, MIDIA-367). Conta e erro quebram em qualquer ponto (390 px).
 */
export function CloudConnectionsSection({
  section,
  wide = false,
  automaticPublishing = true,
}: {
  section: ClientCloudSection;
  /** Linha inteira da grade (sem a seção do Instagram ao lado: publicação automática desligada). */
  wide?: boolean;
  /**
   * Publicação automática ligada (`INSTAGRAM_ENABLED`)? Desligada, a confirmação de "Desconectar"
   * não fala de publicar nem de "Publicar de novo" (ARQUITETURA §34).
   */
  automaticPublishing?: boolean;
}) {
  return (
    <section
      className={`card min-w-0 ${wide ? 'lg:col-span-3' : 'lg:col-span-1'}`}
      aria-labelledby="arquivos-na-nuvem"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id="arquivos-na-nuvem" className="text-sm font-semibold">
          Arquivos na nuvem
        </h2>
        {section.canConnect && (
          <div className="flex flex-wrap gap-2">
            {section.connectLinks.map((link) => (
              <a
                key={link.provider}
                href={link.href}
                className="inline-flex items-center rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Conectar {link.label}
              </a>
            ))}
          </div>
        )}
      </header>
      {section.connections.length === 0 ? (
        <EmptyState title="Nenhuma nuvem conectada">
          {section.canConnect ? CLOUD_MESSAGES.emptyCanConnect : CLOUD_MESSAGES.emptyCannotConnect}
        </EmptyState>
      ) : (
        <ul data-testid="conexoes-nuvem">
          {section.connections.map((connection) => (
            <li
              key={connection.ulid}
              className="flex flex-col gap-2 border-b border-slate-100 px-4 py-3 last:border-0 dark:border-slate-800"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium [overflow-wrap:anywhere]">
                  {connection.providerLabel} · {connection.label}
                </p>
                <p className={`text-xs ${MUTED_TEXT}`}>
                  {connection.assetCount} arquivo(s) importado(s)
                  {connection.authorizedOn !== null && (
                    <> · autorizado em {connection.authorizedOn}</>
                  )}
                </p>
                {connection.lastError !== null && (
                  <p className={`mt-1 text-xs [overflow-wrap:anywhere] ${ERROR_TEXT}`}>
                    {connection.lastError}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge classes={connection.healthy ? HEALTHY_BADGE : UNHEALTHY_BADGE}>
                  {connection.statusLabel}
                </Badge>
                {connection.reconnectHref !== null && (
                  <a
                    href={connection.reconnectHref}
                    className="inline-flex items-center rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-700 dark:text-rose-300 dark:hover:bg-rose-950"
                  >
                    Reconectar
                  </a>
                )}
                {connection.canDisconnect && (
                  <ActionButton
                    action={desconectarNuvem.bind(null, connection.ulid)}
                    confirm={CLOUD_MESSAGES.disconnectConfirm(
                      connection.provider,
                      connection.label,
                      automaticPublishing,
                    )}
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
