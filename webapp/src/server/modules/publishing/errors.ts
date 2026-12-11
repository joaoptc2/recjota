import 'server-only';
import { InstagramApiError } from '@/server/integrations/instagram/errors';
import { MediaBridgeError } from '@/server/modules/media/public-url';
import {
  containerRejectedMessage,
  containerTimedOutMessage,
  PUBLISHING_MESSAGES,
  permissionDeniedMessage,
  tokenRevokedMessage,
  unexpectedStateMessage,
} from '@/shared/rules/publishing';

/**
 * Falha do motor que não vem da API (`PublishingFailed.php`): container recusado
 * (ERROR/EXPIRED), processamento que estourou o prazo, conta inválida, carrossel fora do
 * limite, post sem mídia. Carrega a classificação permanente/transitória que o tratador usa, e
 * a mensagem já é a que o gestor lê (INSTAGRAM-147 a INSTAGRAM-151).
 */
export class PublishingFailedError extends Error {
  readonly permanent: boolean;

  constructor(message: string, permanent: boolean) {
    super(message);
    this.name = 'PublishingFailedError';
    this.permanent = permanent;
  }

  static containerRejected(reason: string | null): PublishingFailedError {
    return new PublishingFailedError(containerRejectedMessage(reason), true);
  }

  static containerTimedOut(): PublishingFailedError {
    return new PublishingFailedError(containerTimedOutMessage(), false);
  }

  static unexpectedState(detail: string): PublishingFailedError {
    return new PublishingFailedError(unexpectedStateMessage(detail), false);
  }
}

/**
 * Classificação (`PublishFailureHandler::isPermanent`, INSTAGRAM-101): erro da API pela tabela
 * de códigos (`isPermanent()`); falha do motor pela classificação que carrega; ponte de mídia
 * permanente (só um humano resolve: arquivo sumido, MIME não aceito, conexão a refazer), salvo
 * o download da nuvem que falhou por instabilidade do provedor (MIDIA-267, seção 26); qualquer
 * outra exceção, transitória.
 */
export function isPermanentPublishError(error: unknown): boolean {
  if (error instanceof InstagramApiError) {
    return error.isPermanent();
  }
  if (error instanceof PublishingFailedError || error instanceof MediaBridgeError) {
    return error.permanent;
  }
  return false;
}

/**
 * Mensagem em pt-BR para o post (`messageFor`, INSTAGRAM-152): 190 e 10 com o @ da conta (sem
 * conta, "a conta"); demais códigos da API → a mensagem acionável; falha do motor e da ponte →
 * a própria mensagem; qualquer outra coisa → "Erro inesperado ao publicar…". Nunca leva token
 * (INSTAGRAM-154): a do erro da API já vem sem segredos, e o texto cru das outras exceções não
 * entra.
 */
export function publishFailureMessage(error: unknown, handle: string | null): string {
  const account = handle ?? 'a conta';
  if (error instanceof InstagramApiError) {
    if (error.isTokenInvalid()) {
      return tokenRevokedMessage(account);
    }
    if (error.isPermissionDenied()) {
      return permissionDeniedMessage(account);
    }
    return error.actionableMessage();
  }
  if (error instanceof PublishingFailedError || error instanceof MediaBridgeError) {
    return error.message;
  }
  return PUBLISHING_MESSAGES.unexpected;
}
