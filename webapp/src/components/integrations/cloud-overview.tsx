import NextLink from 'next/link';
import { Badge, EmptyState } from '@/components/ui/display';
import type { CloudOverview } from '@/shared/cloud-view';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { ERROR_TEXT, HEALTHY_BADGE, MUTED_TEXT, UNHEALTHY_BADGE } from './badges';

/**
 * "Arquivos na nuvem" em Integrações com a publicação automática desligada (Fase 1, ARQUITETURA
 * §34): uma linha por conexão do Google Drive ou do OneDrive (provedor e conta, cliente,
 * arquivos importados, situação e o último erro de quem precisa reconectar), com o caminho
 * para a página do cliente, onde se conecta, reconecta e desconecta. Conta, cliente e erro
 * quebram em qualquer ponto (390 px).
 */
export function CloudOverviewList({ overview }: { overview: CloudOverview }) {
  if (overview.connections.length === 0) {
    return (
      <EmptyState
        title="Nenhuma nuvem conectada"
        action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
      >
        {overview.canConnect
          ? 'Conecte o Google Drive ou o OneDrive na página de cada cliente, em "Arquivos na nuvem". As conexões aparecem aqui com a situação de cada uma.'
          : 'Peça a quem gerencia as integrações da agência para conectar o Google Drive ou o OneDrive na página do cliente.'}
      </EmptyState>
    );
  }
  return (
    <ul data-testid="cloud-overview">
      {overview.connections.map((connection) => (
        <li
          key={connection.ulid}
          className="flex flex-col gap-2 border-b border-slate-100 px-4 py-3 last:border-0 sm:flex-row sm:items-start sm:justify-between dark:border-slate-800"
        >
          <div className="min-w-0">
            <p className="text-sm font-medium [overflow-wrap:anywhere]">
              {connection.providerLabel} · {connection.label}
            </p>
            <p className={`text-xs [overflow-wrap:anywhere] ${MUTED_TEXT}`}>
              <NextLink
                href={connection.clientHref}
                prefetch={false}
                className="font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
              >
                {connection.clientName}
              </NextLink>{' '}
              · {connection.assetCount} arquivo(s) importado(s)
            </p>
            {connection.lastError !== null && (
              <p className={`mt-1 text-xs [overflow-wrap:anywhere] ${ERROR_TEXT}`}>
                {connection.lastError}
              </p>
            )}
          </div>
          <Badge
            classes={connection.healthy ? HEALTHY_BADGE : UNHEALTHY_BADGE}
            className="shrink-0 self-start"
          >
            {connection.statusLabel}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
