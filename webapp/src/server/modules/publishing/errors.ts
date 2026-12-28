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
 * Códigos da Graph API que dizem que o erro foi do lado da Meta, sem dizer se a operação
 * aconteceu: 1 ("API Unknown") e 2 ("API Service"), descritos na tabela de erros da Meta como
 * problema temporário por indisponibilidade — "erro genérico/indisponível" no Laravel
 * (`InstagramApiException.php:21`), os `TRANSIENT_CODES` que não são limite de chamadas.
 */
const META_SIDE_FAILURE_CODES: readonly number[] = Object.freeze([1, 2]);

/**
 * A resposta à chamada do `media_publish` não diz se a Meta publicou (M10, ARQUITETURA §25)?
 * Sim para falha de rede ou prazo estourado (inclusive o orçamento), HTTP ≥ 500, resposta 2xx
 * malformada (sem o id da mídia), erro 4xx sem o corpo de erro da Graph API (não dá para saber
 * quem respondeu), erro 4xx com os códigos 1 ou 2 (falha do lado da Meta) e qualquer outra
 * exceção. Não para o erro 4xx com outro código da Graph API — limite de chamadas (4, 17, 32,
 * 613), código desconhecido (9007 etc.) e os permanentes (190, 10, 100, 24, 36): a Meta
 * respondeu e recusou, o post não saiu.
 */
export function mediaPublishUnanswered(error: unknown): boolean {
  if (!(error instanceof InstagramApiError)) {
    return true;
  }
  if (error.network || error.httpStatus === null || error.httpStatus >= 500) {
    return true;
  }
  if (error.httpStatus < 400) {
    return true;
  }
  return error.apiCode === null || META_SIDE_FAILURE_CODES.includes(error.apiCode);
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
