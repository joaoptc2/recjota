import 'server-only';
import { ContainerStatusCode } from '@/shared/enums/container-status-code';
import {
  containerParams,
  type MediaContainerData,
  type PublishingLimit,
  publishingLimitFromApi,
} from '@/shared/rules/publishing';
import { InstagramApiError } from './errors';
import type { InstagramApi } from './types';

/**
 * Publicação em rede social atrás de interface (`SocialPublisherInterface` →
 * `InstagramPublisher`, INSTAGRAM-023, INSTAGRAM-024, INSTAGRAM-210 a INSTAGRAM-216). O motor
 * de publicação (`src/server/modules/publishing`) conversa só com `SocialPublisher`; a
 * implementação do Instagram fica por cima do `get`/`post` do `InstagramApi` (cliente HTTP do
 * passo C1, com o prazo de 8 s por chamada, sem seguir redirecionamento e com os segredos
 * mascarados nos erros).
 *
 * O publisher não guarda estado: o `external_id` e o token vêm da conta em cada chamada. Token
 * ausente (ou com a cifra ilegível) falha **antes** do HTTP com o código 190 e "A conta
 * {@handle} não tem token de acesso: reconecte-a." (INSTAGRAM-146, INSTAGRAM-216). Toda falha
 * é `InstagramApiError` com `isPermanent()`. Ids da Meta sempre como texto (INSTAGRAM-359).
 *
 * Fluxo: `publishingLimit` (antes do container) → `createContainer` → `containerStatus` até
 * FINISHED (o motor faz a reconsulta com intervalo, nunca em laço) → `publish` → `permalink`
 * → `createComment` (opcional).
 */

/** O que o publisher precisa da conta (o token já decifrado só existe na memória do worker). */
export interface PublisherAccount {
  /** `social_accounts.external_id` (o ig-user-id). */
  externalId: string;
  /** Token em claro, ou `null` sem token / cifra ilegível. */
  accessToken: string | null;
  /** "@usuário" (para a mensagem de conta sem token). */
  handle: string;
}

export interface ContainerStatusResult {
  containerId: string;
  code: ContainerStatusCode;
  /** `status` da API (texto livre: o motivo do ERROR). */
  message: string | null;
}

export interface SocialPublisher {
  /** `POST /{ig-user-id}/media` → id do container. */
  createContainer(account: PublisherAccount, data: MediaContainerData): Promise<string>;
  /** `GET /{container}?fields=status_code,status`. */
  containerStatus(account: PublisherAccount, containerId: string): Promise<ContainerStatusResult>;
  /** `POST /{ig-user-id}/media_publish` (`creation_id`) → id da mídia publicada. */
  publish(account: PublisherAccount, containerId: string): Promise<string>;
  /** `GET /{mídia}?fields=permalink` → link, ou `null` (nunca um link inventado). */
  permalink(account: PublisherAccount, mediaId: string): Promise<string | null>;
  /** `POST /{mídia}/comments` (`message`) → id do comentário. */
  createComment(account: PublisherAccount, mediaId: string, message: string): Promise<string>;
  /** `GET /{ig-user-id}/content_publishing_limit?fields=quota_usage,config`. */
  publishingLimit(account: PublisherAccount): Promise<PublishingLimit>;
}

/**
 * Id devolvido pela Meta, como texto (INSTAGRAM-359). Só letras, dígitos, "_" e "-": o id do
 * container e o da mídia entram no caminho das chamadas seguintes (`/{container}`,
 * `/{mídia}/comments`) e numa coluna `text` — um valor fora disso (um "../me", um NUL) é
 * resposta malformada, não um id.
 */
function idText(value: unknown): string | null {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' && Number.isSafeInteger(value) && value > 0
        ? String(value)
        : null;
  return text !== null && /^[A-Za-z0-9_-]{1,128}$/.test(text) ? text : null;
}

export class InstagramPublisher implements SocialPublisher {
  constructor(private readonly api: InstagramApi) {}

  async createContainer(account: PublisherAccount, data: MediaContainerData): Promise<string> {
    const token = this.token(account);
    const payload = await this.api.post(
      `/${account.externalId}/media`,
      token,
      containerParams(data),
    );
    return this.requireId(payload, 'container', token);
  }

  async containerStatus(
    account: PublisherAccount,
    containerId: string,
  ): Promise<ContainerStatusResult> {
    const token = this.token(account);
    const payload = await this.api.get(`/${containerId}`, token, {
      fields: 'status_code,status',
    });
    const raw = typeof payload.status_code === 'string' ? payload.status_code.toUpperCase() : '';
    const code = ContainerStatusCode.tryFrom(raw);
    if (code === null) {
      throw InstagramApiError.malformed(
        `status_code desconhecido para o container ${containerId}`,
        [token],
      );
    }
    const status = payload.status;
    return {
      containerId,
      code,
      message:
        status === undefined || status === null
          ? null
          : typeof status === 'string'
            ? status
            : String(status),
    };
  }

  async publish(account: PublisherAccount, containerId: string): Promise<string> {
    const token = this.token(account);
    const payload = await this.api.post(`/${account.externalId}/media_publish`, token, {
      creation_id: containerId,
    });
    return this.requireId(payload, 'mídia publicada', token);
  }

  async permalink(account: PublisherAccount, mediaId: string): Promise<string | null> {
    const token = this.token(account);
    const payload = await this.api.get(`/${mediaId}`, token, { fields: 'permalink' });
    const link = payload.permalink;
    return typeof link === 'string' && link !== '' ? link : null;
  }

  async createComment(
    account: PublisherAccount,
    mediaId: string,
    message: string,
  ): Promise<string> {
    const token = this.token(account);
    const payload = await this.api.post(`/${mediaId}/comments`, token, { message });
    return this.requireId(payload, 'comentário', token);
  }

  async publishingLimit(account: PublisherAccount): Promise<PublishingLimit> {
    const token = this.token(account);
    const payload = await this.api.get(`/${account.externalId}/content_publishing_limit`, token, {
      fields: 'quota_usage,config',
    });
    return publishingLimitFromApi(payload);
  }

  private token(account: PublisherAccount): string {
    if (account.accessToken === null || account.accessToken === '') {
      throw new InstagramApiError(
        `A conta ${account.handle} não tem token de acesso: reconecte-a.`,
        { apiCode: 190 },
      );
    }
    return account.accessToken;
  }

  private requireId(payload: Record<string, unknown>, what: string, token: string): string {
    const id = idText(payload.id);
    if (id === null) {
      throw InstagramApiError.malformed(`resposta sem id de ${what}`, [token]);
    }
    return id;
  }
}
