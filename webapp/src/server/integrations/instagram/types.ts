import 'server-only';
import type { AccountType } from '@/shared/enums/account-type';

/**
 * Contrato da integração com a Instagram API with Instagram Login (ARQUITETURA, seção 24).
 * Os casos de uso falam só com esta interface; a implementação HTTP é o `InstagramClient`
 * (`client.ts`). O motor de publicação (passo C2) usa `get`/`post` sobre o mesmo cliente.
 */

/** Token devolvido pelos endpoints de OAuth: curto (1 h) ou longo (60 dias). */
export interface InstagramTokens {
  accessToken: string;
  expiresAt: Date;
  /** Só a troca do code informa; sempre texto (o número da Meta passa de 2^53, INSTAGRAM-359). */
  userId: string | null;
  /** Permissões concedidas (só a troca do code informa). */
  permissions: string[];
}

/** `GET /me?fields=id,user_id,username,name,account_type,profile_picture_url` (INSTAGRAM-045). */
export interface InstagramProfile {
  /** ID do usuário no escopo do app. */
  id: string;
  /** ID da conta profissional (`user_id`, senão `id`): é o `external_id` da conta. */
  igUserId: string;
  username: string | null;
  name: string | null;
  accountType: AccountType;
  profilePictureUrl: string | null;
}

export type GraphParams = Record<string, string | number | boolean | null | undefined>;

export interface InstagramApi {
  /** `IG_APP_ID`, `IG_APP_SECRET` e `IG_REDIRECT_URI` preenchidos (INSTAGRAM-028). */
  isConfigured(): boolean;
  /** Escopos pedidos na autorização, na ordem da configuração. */
  scopes(): readonly string[];
  /** URL da tela de autorização do Instagram com o `state` (INSTAGRAM-202). */
  authorizationUrl(state: string): string;
  /**
   * Cópia com um orçamento total de tempo para as próximas chamadas, repartido entre elas
   * (o original continua sem orçamento, INSTAGRAM-201).
   */
  withTimeBudget(ms: number): InstagramApi;
  /** Troca o `code` por um token curto (INSTAGRAM-203). */
  exchangeCode(code: string): Promise<InstagramTokens>;
  /** Token curto → token longo de 60 dias (INSTAGRAM-204). */
  exchangeForLongLived(shortLivedToken: string): Promise<InstagramTokens>;
  /** Renova um token longo com ao menos 24 h de idade (INSTAGRAM-204). */
  refreshLongLived(longLivedToken: string): Promise<InstagramTokens>;
  /** Perfil da conta dona do token (INSTAGRAM-205). */
  me(accessToken: string): Promise<InstagramProfile>;
  /** GET genérico na Graph API com `access_token` na query (INSTAGRAM-206). */
  get(path: string, accessToken: string, query?: GraphParams): Promise<Record<string, unknown>>;
  /** POST genérico, form-urlencoded, com `access_token` no corpo (INSTAGRAM-206). */
  post(path: string, accessToken: string, params?: GraphParams): Promise<Record<string, unknown>>;
  /** Validade padrão de um token longo sem `expires_in`: agora + 60 dias. */
  defaultExpiry(): Date;
}
