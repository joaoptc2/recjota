import type { CloudProvider } from '@/shared/enums/cloud-provider';
import type { CloudFileInfo } from '@/shared/rules/cloud';

/** Item de uma pasta ou arquivo do provedor (`CloudFile`, MIDIA-016, MIDIA-228, MIDIA-236). */
export interface CloudFile extends CloudFileInfo {
  modifiedAt: Date | null;
  /** Só o Google informa; não é exibido (MIDIA-368). */
  thumbnailUrl: string | null;
}

/** Quem autorizou (`CloudProfile`). */
export interface CloudProfile {
  id: string;
  email: string | null;
  name: string | null;
}

/** Resposta do endpoint de token (`CloudTokens`, MIDIA-073). */
export interface CloudTokens {
  accessToken: string;
  expiresAt: Date;
  /** Só quando o provedor devolve um (a Google não devolve na renovação). */
  refreshToken: string | null;
  scopes: string[];
}

/** Resultado de um download em stream. */
export interface CloudDownload {
  size: number;
  /** SHA-256 em hex do conteúdo baixado. */
  sha256: string;
}

/**
 * O que o sistema precisa de uma nuvem (`CloudStorageInterface.php`, MIDIA-237): autorizar,
 * renovar, identificar quem autorizou, navegar, consultar e baixar o original. Uma
 * implementação por provedor (`GoogleDriveClient`, `OneDriveClient`); os testes trocam só o
 * `fetch` (MockAgent com as fixtures de tests/fixtures/{google,microsoft}).
 */
export interface CloudStorage {
  readonly provider: CloudProvider;
  /** `client_id` e `client_secret` preenchidos (o redirect nunca fica vazio no webapp). */
  isConfigured(): boolean;
  scopes(): readonly string[];
  authorizationUrl(state: string): string;
  /** Cópia com orçamento total para as chamadas de uma requisição do usuário (~8 s). */
  withTimeBudget(ms: number): CloudStorage;
  /**
   * Cópia cujo orçamento acaba no instante `at` (`Date.now()`): a mesma requisição passa o
   * mesmo prazo à renovação do token e à chamada seguinte (um orçamento só por requisição).
   */
  withDeadline(at: number): CloudStorage;
  exchangeCode(code: string): Promise<CloudTokens>;
  refresh(refreshToken: string): Promise<CloudTokens>;
  profile(accessToken: string): Promise<CloudProfile>;
  /** Itens de uma pasta (raiz quando `null`), sem paginação (MIDIA-266). */
  listChildren(accessToken: string, folderId: string | null): Promise<CloudFile[]>;
  file(accessToken: string, fileId: string): Promise<CloudFile>;
  /**
   * Baixa o conteúdo para `destination` (caminho absoluto) em stream, com o prazo de download
   * e o teto de bytes; calcula o SHA-256 no caminho. Arquivo parcial é apagado na falha.
   */
  download(
    accessToken: string,
    fileId: string,
    destination: string,
    options: { maxBytes: number },
  ): Promise<CloudDownload>;
}
