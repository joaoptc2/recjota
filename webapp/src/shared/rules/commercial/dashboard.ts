/**
 * Bloco "Comercial" do painel inicial (ESPEC-FASES-2-4, A.18 e G.9; passo C12): o que pede ação no
 * comercial, na ordem da ESPEC — aguardando aceite, vencem em 3 dias, aguardando assinatura, falta
 * a sua assinatura e aceitos sem contrato. Grupo sem itens não aparece; o bloco inteiro some quando
 * nada pede ação (sem estado vazio: só o bloco das galerias tem). Código puro.
 */

export const COMMERCIAL_DASHBOARD_GROUPS = Object.freeze([
  'awaitingAcceptance',
  'expiringSoon',
  'awaitingSignatures',
  'mineToSign',
  'acceptedWithoutContract',
] as const);
export type CommercialDashboardGroupKey = (typeof COMMERCIAL_DASHBOARD_GROUPS)[number];

/** Quantos itens cada grupo mostra (o resto fica no "Ver todos"). */
export const COMMERCIAL_DASHBOARD_LIMIT = 5;

export const COMMERCIAL_DASHBOARD_TEXT = Object.freeze({
  title: 'Comercial',
  subtitle: 'Orçamentos esperando o cliente, prazos perto do fim e contratos para assinar',
  groups: Object.freeze({
    awaitingAcceptance: 'Aguardando aceite',
    expiringSoon: 'Vencem em 3 dias',
    awaitingSignatures: 'Aguardando assinatura',
    mineToSign: 'Falta a sua assinatura',
    acceptedWithoutContract: 'Aceitos sem contrato',
  } satisfies Record<CommercialDashboardGroupKey, string>),
  expiresOn: (day: string) => `Vence em ${day}`,
  sent: 'Enviado, esperando o cliente',
  awaitingClient: 'Esperando a assinatura do cliente',
  awaitingAgency: 'Esperando a assinatura da RecJota',
  mineToSign: 'Assine pela RecJota',
  createContract: 'Gere o contrato',
  convertFirst: 'Cadastre o cliente e gere o contrato',
  seeAll: (count: number) => `Ver todos (${count})`,
});

/** "Aguardando aceite · 3" (o título do grupo com a contagem, para leitores de tela também). */
export function dashboardGroupHeading(key: CommercialDashboardGroupKey, total: number): string {
  return `${COMMERCIAL_DASHBOARD_TEXT.groups[key]} · ${total}`;
}
