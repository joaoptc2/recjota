/**
 * Link público por token (ESPEC-FASES-2-4, A.4): as peças puras que as páginas abertas sem conta
 * compartilham. A Fase 2 cria com `/galeria/`; as Fases 3 e 4 acrescentam `/orcamento/`,
 * `/contrato/`, `/verificar/` e `/pagar/`. O servidor (`src/server/modules/public-links`, G5)
 * emite e confere os tokens; o proxy aplica `publicTokenHeaders()` nestes prefixos.
 */

/**
 * Prefixos das páginas de token (cabeçalhos `no-referrer`/`noindex`/`DENY` no proxy): galeria
 * (Fase 2); orçamento, contrato e verificação do documento assinado (Fase 3, passo C2); cobrança
 * (Fase 4, passo F4-6).
 */
export const PUBLIC_TOKEN_PREFIXES = Object.freeze([
  '/galeria/',
  // Fase 3 (comercial, C2)
  '/orcamento/',
  '/contrato/',
  '/verificar/',
  // Fase 4 (cobrança, F4-6)
  '/pagar/',
] as const);

/** O caminho é de uma página de token? */
export function isPublicTokenPath(pathname: string): boolean {
  return PUBLIC_TOKEN_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** Por que um link público não abre (a página mostra o estado; só `not_found` é 404). */
export type PublicLinkUnavailable =
  | 'not_found'
  | 'client_archived'
  | 'superseded'
  | 'revoked'
  | 'expired'
  | 'closed'
  | 'locked';

/** As conferências de um link; as ausentes contam como "não". */
export interface PublicLinkChecks {
  exists: boolean;
  /** Cliente ativo (não arquivado nem excluído). */
  clientActive?: boolean;
  superseded?: boolean;
  revoked?: boolean;
  expired?: boolean;
  closed?: boolean;
  locked?: boolean;
}

/**
 * O primeiro motivo de indisponibilidade, sempre nesta ordem: inexistente → cliente arquivado ou
 * excluído → substituído → revogado → vencido → encerrado → travado. `null` = o link abre.
 */
export function firstUnavailableReason(checks: PublicLinkChecks): PublicLinkUnavailable | null {
  if (!checks.exists) {
    return 'not_found';
  }
  if (checks.clientActive === false) {
    return 'client_archived';
  }
  if (checks.superseded) {
    return 'superseded';
  }
  if (checks.revoked) {
    return 'revoked';
  }
  if (checks.expired) {
    return 'expired';
  }
  if (checks.closed) {
    return 'closed';
  }
  if (checks.locked) {
    return 'locked';
  }
  return null;
}

/**
 * Robôs que abrem o link para montar a prévia (WhatsApp, redes, buscadores): a abertura deles
 * não conta como "abriu". A comparação ignora caixa.
 */
const PREVIEW_BOT_MARKERS = Object.freeze([
  'whatsapp/',
  'facebookexternalhit',
  'facebot',
  'twitterbot',
  'telegrambot',
  'slackbot',
  'discordbot',
  'linkedinbot',
  'skypeuripreview',
  'googlebot',
]);

/** O navegador é um robô de prévia de link? Sem `User-Agent`, não. */
export function isLinkPreviewBot(userAgent: string | null | undefined): boolean {
  const ua = (userAgent ?? '').toLowerCase();
  return ua !== '' && PREVIEW_BOT_MARKERS.some((marker) => ua.includes(marker));
}
