/**
 * Regras puras da conexão do Instagram, da renovação de tokens e da tela "Saúde das
 * integrações" (servidor e navegador; ARQUITETURA, seção 24). Textos do Laravel
 * (`InstagramOAuthController.php`, `SocialAccountAlreadyLinked.php`,
 * `integration-health.blade.php`, `clients/show.blade.php`).
 */

/** Validade abaixo da qual o token ganha destaque (`IntegrationHealth::DIAS_ALERTA`). */
export const TOKEN_WARNING_DAYS = 7;
/** Chamadas no histórico de uma conta (`IntegrationHealth::MAX_LOGS`). */
export const PUBLISH_HISTORY_LIMIT = 20;
/** Uma autorização começada e nunca concluída expira em 15 minutos (INSTAGRAM-029). */
export const OAUTH_STATE_TTL_MINUTES = 15;
/** Tamanho do `state` (`Str::random(40)`). */
export const OAUTH_STATE_LENGTH = 40;
/** Orçamento total das três chamadas do callback (`CALLBACK_BUDGET_SECONDS`, INSTAGRAM-036). */
export const OAUTH_CALLBACK_BUDGET_MS = 8_000;

/** Renovação diária (`tokens:refresh --dias=10 --idade-minima=24`, INSTAGRAM-046). */
export const TOKEN_REFRESH_DEFAULTS = Object.freeze({ days: 10, minAgeHours: 24 });

/** Escopos sem os quais a conta não publica (INSTAGRAM-382). */
export const REQUIRED_INSTAGRAM_SCOPES = Object.freeze([
  'instagram_business_basic',
  'instagram_business_content_publish',
] as const);
export const COMMENTS_SCOPE = 'instagram_business_manage_comments';
/**
 * Escopo dos insights (`GET /{ig-user-id}/insights` e `GET /{ig-media-id}/insights`). Não é
 * obrigatório: sem ele a conta publica, e só os relatórios dela ficam indisponíveis. Para contas
 * de clientes (terceiros), a Meta só o concede com Advanced Access (App Review); sem ele a API
 * responde o código 10 (decisão registrada, ARQUITETURA §24 e §27).
 */
export const INSIGHTS_SCOPE = 'instagram_business_manage_insights';

const SCOPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  instagram_business_basic: 'ver o perfil',
  instagram_business_content_publish: 'publicar conteúdo',
  instagram_business_manage_comments: 'comentar',
  instagram_business_manage_insights: 'ver métricas',
});

/**
 * As permissões gravadas na conexão (`social_accounts.scopes`) dizem, com certeza, que a conta
 * **não** tem `scope`: uma lista sem ele. `null` (ou qualquer coisa que não seja lista: conta
 * gravada sem o registro) é desconhecido — não falta nada, tenta-se normalmente. A conta importada
 * do Laravel traz a lista que ele gravou (as três permissões que ele pedia, sem a de métricas).
 */
export function scopeKnownMissing(scopes: unknown, scope: string): boolean {
  return Array.isArray(scopes) && !scopes.includes(scope);
}

/**
 * A conexão sabidamente não concedeu a permissão de métricas: a coleta não chama os insights (a da
 * conta só confere o token pelo snapshot, ARQUITETURA §27).
 */
export function insightsScopeMissing(scopes: unknown): boolean {
  return scopeKnownMissing(scopes, INSIGHTS_SCOPE);
}

/** A conexão sabidamente não concedeu a permissão de comentários. */
export function commentsScopeMissing(scopes: unknown): boolean {
  return scopeKnownMissing(scopes, COMMENTS_SCOPE);
}

export const INSTAGRAM_CONNECTION_MESSAGES = Object.freeze({
  notConfigured:
    'A integração com o Instagram ainda não foi configurada. Preencha IG_APP_ID, IG_APP_SECRET e IG_REDIRECT_URI no .env e tente de novo.',
  invalidState:
    'A autorização do Instagram não corresponde a um pedido iniciado aqui ou expirou. Volte à página do cliente e clique em "Conectar Instagram" novamente.',
  noCode: 'O Instagram não devolveu o código de autorização. Tente conectar novamente.',
  /** O retorno não pôde ser guardado (Redis fora): a página mostra o texto genérico. */
  connectedGeneric: 'Conta do Instagram conectada. O acesso é renovado automaticamente.',
  failedGeneric:
    'A conexão com o Instagram não foi concluída. Clique em "Conectar Instagram" e tente de novo.',
  clientGone:
    'O cliente desta autorização não existe mais. Abra a lista de clientes e conecte o Instagram pela página do cliente certo.',
});

/** INSTAGRAM-133: cancelado no Instagram (`error_description`, senão `error`). */
export function oauthCancelledMessage(reason: string): string {
  return `A autorização não foi concluída no Instagram (${reason}). Clique em "Conectar Instagram" e aceite todas as permissões.`;
}

/** INSTAGRAM-135: sem revelar o nome do outro cliente. */
export function accountAlreadyLinkedMessage(handle: string): string {
  return `A conta ${handle} já está conectada a outro cliente da agência. Peça a um administrador para desconectá-la lá antes de conectar aqui.`;
}

/** INSTAGRAM-136. */
export function accountConnectedMessage(
  handle: string,
  clientName: string,
  validUntil: string,
): string {
  return `Conta ${handle} conectada ao cliente ${clientName}. O acesso é renovado automaticamente; validade atual até ${validUntil}.`;
}

/** Escopos obrigatórios que faltaram, pelo rótulo ("publicar conteúdo"). */
export function missingRequiredScopes(granted: readonly string[]): string[] {
  return REQUIRED_INSTAGRAM_SCOPES.filter((scope) => !granted.includes(scope)).map(
    (scope) => SCOPE_LABELS[scope] ?? scope,
  );
}

/** Autorização sem um escopo obrigatório: nada é gravado (divergência registrada, INSTAGRAM-382). */
export function missingScopesMessage(missing: readonly string[]): string {
  return `O Instagram não concedeu todas as permissões pedidas (faltou: ${missing.join(', ')}). Sem elas a conta não publica. Clique em "Conectar Instagram" de novo e aceite todas as permissões.`;
}

/** Conectada sem a permissão de comentários: avisa junto do sucesso. */
export const COMMENTS_SCOPE_WARNING =
  ' Sem a permissão de comentários, o primeiro comentário dos posts não será publicado; reconecte e aceite todas as permissões para ativá-lo.';

/**
 * Conectada sem a permissão de métricas: avisa junto do sucesso (pode vir com o de comentários).
 * A conta publica normalmente; só os relatórios dela ficam indisponíveis.
 */
export const INSIGHTS_SCOPE_WARNING =
  ' Sem a permissão de métricas, os relatórios desta conta ficam indisponíveis (a publicação não é afetada); reconecte e aceite todas as permissões para ativá-los.';

/**
 * Avisos das telas de integrações (seção "Contas conectadas" do cliente e Saúde das integrações)
 * para a conta saudável cujas permissões gravadas não têm a de métricas ou a de comentários. Não
 * bloqueiam nada: a conta continua "Conectada" e publicando.
 */
export const SCOPE_NOTICES = Object.freeze({
  insights: 'Métricas indisponíveis: reconecte e aceite a permissão de métricas.',
  comments:
    'Primeiro comentário dos posts não será publicado: reconecte e aceite a permissão de comentários.',
});

/** Os avisos de permissão de uma conta, na ordem em que aparecem (métricas, depois comentários). */
export function scopeNotices(scopes: unknown): string[] {
  const notices: string[] = [];
  if (insightsScopeMissing(scopes)) notices.push(SCOPE_NOTICES.insights);
  if (commentsScopeMissing(scopes)) notices.push(SCOPE_NOTICES.comments);
  return notices;
}

/**
 * Log da coleta de métricas quando falta a permissão de métricas (escopo não concedido na
 * conexão, ou o Instagram negou com o código 10): a conta **não** muda e a publicação segue.
 */
export const INSIGHTS_PERMISSION_MISSING_LOG =
  'Métricas indisponíveis para a conta: falta a permissão de métricas; reconecte aceitando todas as permissões.';

/**
 * Aviso depois do "Desconectar" (INSTAGRAM-383). O motor não pausa: o post da conta que vence
 * com ela desconectada falha de vez (`accountRemovedMessage`) e só volta à fila por "Publicar de
 * novo" depois da reconexão (revisão E3: o texto antigo prometia que eles só "deixavam de ser
 * publicados até alguém conectar a conta de novo").
 */
export function accountDisconnectedMessage(handle: string, clientName: string): string {
  return `Conta ${handle} desconectada de ${clientName}. Os posts agendados para ela que vencerem antes de alguém conectá-la de novo falham; depois de reconectar, use "Publicar de novo" em cada um.`;
}

/**
 * Confirmação do "Desconectar": o que acontece com os posts agendados (falham e precisam de
 * "Publicar de novo") e com as métricas já coletadas se a conta for conectada a outro cliente
 * (vão junto: o histórico diário é da conta, ARQUITETURA §27).
 */
export function disconnectConfirmText(handle: string, clientName: string): string {
  return `Desconectar ${handle} de ${clientName}? O acesso guardado é apagado. Os posts agendados para esta conta que vencerem enquanto ela estiver desconectada falham, e depois de reconectá-la é preciso usar "Publicar de novo" em cada um. A conta fica livre para ser conectada a outro cliente; se isso acontecer, as métricas já coletadas dela vão junto para esse cliente e deixam de aparecer neste.`;
}

/**
 * Reconexão de uma conta desconectada: quantos posts dela, neste cliente, falharam enquanto ela
 * estava fora (`accountRemovedMessage`) e onde estão (revisão E3). Vazio sem nenhum.
 */
export function failedWhileDisconnectedNotice(count: number): string {
  if (count <= 0) {
    return '';
  }
  return count === 1
    ? ' 1 post desta conta falhou enquanto ela estava desconectada: ele está em "Publicações com falha", no Painel; abra o post e use "Publicar de novo".'
    : ` ${count} posts desta conta falharam enquanto ela estava desconectada: eles estão em "Publicações com falha", no Painel; abra cada um e use "Publicar de novo".`;
}

/**
 * Dias até a validade do token com sinal, arredondados como o `round` do PHP (meio para longe
 * do zero) — `Math.round(-0.5)` daria −0 e `Math.round(-1.5)`, −1 (INSTAGRAM-360,
 * INSTAGRAM-392). `null` sem validade.
 */
export function daysUntilTokenExpires(expiresAt: Date | null, now: Date): number | null {
  if (expiresAt === null) {
    return null;
  }
  const days = (expiresAt.getTime() - now.getTime()) / 86_400_000;
  const rounded = Math.sign(days) * Math.round(Math.abs(days));
  return rounded === 0 ? 0 : rounded;
}

export type TokenExpiryTone = 'normal' | 'warn' | 'expired';

/** "Token vence em" (INSTAGRAM-178): texto e tom (vermelho vencido, âmbar abaixo de 7). */
export function tokenExpiryText(days: number | null): { text: string; tone: TokenExpiryTone } {
  if (days === null) {
    return { text: 'indisponível', tone: 'normal' };
  }
  if (days < 0) {
    return { text: `vencido há ${Math.abs(days)} dia(s)`, tone: 'expired' };
  }
  return { text: `${days} dia(s)`, tone: days < TOKEN_WARNING_DAYS ? 'warn' : 'normal' };
}

/** Entra em "Token vence em < 7 dias": validade conhecida e menos de 7 dias, inclusive vencidos. */
export function isTokenExpiringSoon(days: number | null): boolean {
  return days !== null && days < TOKEN_WARNING_DAYS;
}

/** O que a renovação diária olha numa conta (INSTAGRAM-047). */
export interface TokenRefreshCandidate {
  platform: string;
  connectionStatus: string;
  tokenExpiresAt: Date | null;
  tokenRefreshedAt: Date | null;
  updatedAt: Date;
  deletedAt: Date | null;
}

/**
 * Elegível para a renovação: Instagram, conectada, não excluída, vence em até `days` dias
 * (inclui as já vencidas) e o token tem ao menos `minAgeHours` (`token_refreshed_at`, ou
 * `updated_at` nas contas antigas sem ele, INSTAGRAM-010, INSTAGRAM-280).
 */
export function isTokenRefreshEligible(
  account: TokenRefreshCandidate,
  now: Date,
  options: { days: number; minAgeHours: number } = TOKEN_REFRESH_DEFAULTS,
): boolean {
  if (account.platform !== 'instagram' || account.connectionStatus !== 'connected') {
    return false;
  }
  if (account.deletedAt !== null || account.tokenExpiresAt === null) {
    return false;
  }
  const days = Math.max(1, Math.trunc(options.days));
  const minAgeHours = Math.max(1, Math.trunc(options.minAgeHours));
  if (account.tokenExpiresAt.getTime() > now.getTime() + days * 86_400_000) {
    return false;
  }
  const ageLimit = now.getTime() - minAgeHours * 3_600_000;
  const issuedAt = account.tokenRefreshedAt ?? account.updatedAt;
  return issuedAt.getTime() <= ageLimit;
}
