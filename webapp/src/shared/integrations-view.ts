/**
 * O que as telas de integrações recebem do servidor (sem token, sem id inteiro): a seção
 * "Contas conectadas" da página do cliente e a "Saúde das integrações" (ARQUITETURA, seção 24).
 */
import type { TokenExpiryTone } from './rules/integrations';

export const INTEGRATION_ROUTES = Object.freeze({
  health: '/painel/integracoes',
  /** "Conectar Instagram" (com `?conta=` para reconectar), INSTAGRAM-025. */
  connect: (clientUlid: string, accountUlid?: string) =>
    `/painel/integracoes/instagram/conectar/${clientUlid}${accountUlid === undefined ? '' : `?conta=${accountUlid}`}`,
  callback: '/api/oauth/instagram/callback',
  webhook: '/api/webhooks/instagram',
});

/** Linha de conta na página do cliente (CLIENTES-140, TELAS-121). */
export interface ClientAccountView {
  ulid: string;
  handle: string;
  platformLabel: string;
  accountTypeLabel: string;
  /** "acesso válido até dd/mm/aaaa" no fuso do cliente; `null` sem validade. */
  validUntil: string | null;
  statusLabel: string;
  healthy: boolean;
  /** Último erro, só quando a conta precisa reconectar. */
  lastError: string | null;
  /**
   * Avisos que não bloqueiam nada: permissões gravadas sem a de métricas ou a de comentários
   * (`scopeNotices`). A conta continua "Conectada" e publicando.
   */
  scopeNotices: string[];
  /** "Reconectar": quando a conta precisa, ou quando há aviso de permissão (estilo neutro). */
  reconnectHref: string | null;
  canDisconnect: boolean;
}

export interface ClientAccountsSection {
  canCreate: boolean;
  connectHref: string;
  accounts: ClientAccountView[];
}

export type TrafficLightTone = 'green' | 'amber' | 'red';

/** Linha da Saúde das integrações (INSTAGRAM-177 a INSTAGRAM-180). */
export interface HealthAccountView {
  ulid: string;
  handle: string;
  /** Nome do cliente ou "cliente removido". */
  clientLabel: string;
  light: TrafficLightTone;
  statusLabel: string;
  platformLabel: string;
  accountTypeLabel: string;
  lastError: string | null;
  needsReconnection: boolean;
  /** Avisos de permissão que não bloqueiam nada (métricas, comentários). */
  scopeNotices: string[];
  tokenExpiry: { text: string; tone: TokenExpiryTone };
  /** "{usados}/{total}" da janela das últimas 24 h, ou `null` ("indisponível"). */
  quota: { used: number; total: number; since: string; exhausted: boolean } | null;
  reconnectHref: string | null;
  canViewLogs: boolean;
  canDisconnect: boolean;
}

export interface IntegrationHealthView {
  stats: { total: number; healthy: number; needReconnect: number; expiringSoon: number };
  accounts: HealthAccountView[];
}

/** Uma chamada do motor no histórico da conta (INSTAGRAM-181). */
export interface PublishLogView {
  succeeded: boolean;
  stageLabel: string;
  attempt: number;
  createdAt: string;
  postHref: string | null;
  error: string | null;
}
