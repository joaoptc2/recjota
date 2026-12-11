import { vi } from 'vitest';
import { resetEnvCache } from '@/server/lib/env';
import { CloudProvider, MediaSource } from '@/shared/enums';
import { type CloudConnectionRow, createMediaAsset, type MediaAssetRow } from './factories';
import { fixture } from './http';

/**
 * Apoio dos testes da nuvem (Google Drive e OneDrive; ARQUITETURA, seção 26), no molde do
 * `CloudFixtures` do Laravel: credenciais de teste, ids das fixtures reais e os endereços que o
 * `MockAgent` intercepta.
 */

export const GOOGLE_FILE_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456';
export const ONEDRIVE_ITEM_ID = '01FOTOVITRINE00000000000000000000';
export const ONEDRIVE_FOLDER_ID = '01PASTACLIENTE0000000000000000000';

export const GOOGLE_CLIENT_SECRET = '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mLog';
export const MS_CLIENT_SECRET = 'segredoDaMicrosoftQueNuncaVazaEmLog';

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_API = 'https://www.googleapis.com';
export const MS_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
export const GRAPH = 'https://graph.microsoft.com/v1.0';

/** Credenciais dos provedores (as do `configureCloud()` do Laravel). */
export function stubCloudEnv(): void {
  vi.stubEnv('GOOGLE_CLIENT_ID', '123456789012-abcdefghijklmnop.apps.googleusercontent.com');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', GOOGLE_CLIENT_SECRET);
  vi.stubEnv('GOOGLE_API_KEY', 'AIzaSyChaveDaApiDaGoogle');
  vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://recjota.test/api/oauth/google/callback');
  vi.stubEnv('MS_CLIENT_ID', '11111111-2222-3333-4444-555555555555');
  vi.stubEnv('MS_CLIENT_SECRET', MS_CLIENT_SECRET);
  vi.stubEnv('MS_TENANT', 'common');
  vi.stubEnv('MS_REDIRECT_URI', 'https://recjota.test/api/oauth/microsoft/callback');
  resetEnvCache();
}

/** Tokens das fixtures. */
export const GOOGLE_ACCESS = (fixture('google/token.json') as { access_token: string })
  .access_token;
export const GOOGLE_REFRESH = (fixture('google/token.json') as { refresh_token: string })
  .refresh_token;
export const GOOGLE_RENEWED = (fixture('google/token_refreshed.json') as { access_token: string })
  .access_token;
export const MS_ACCESS = (fixture('microsoft/token.json') as { access_token: string }).access_token;
export const MS_RENEWED = (fixture('microsoft/token_refreshed.json') as { access_token: string })
  .access_token;
export const MS_RENEWED_REFRESH = (
  fixture('microsoft/token_refreshed.json') as { refresh_token: string }
).refresh_token;

/** Mídia importada de uma conexão (sem original no servidor, R8). */
export function cloudAsset(
  connection: Pick<CloudConnectionRow, 'id' | 'clientId' | 'provider'>,
  fileId: string,
  attrs: Parameters<typeof createMediaAsset>[0] = {},
): Promise<MediaAssetRow> {
  return createMediaAsset({
    clientId: connection.clientId ?? undefined,
    source:
      connection.provider === CloudProvider.OneDrive
        ? MediaSource.OneDrive
        : MediaSource.GoogleDrive,
    externalAccountId: connection.id,
    externalFileId: fileId,
    localPath: null,
    ...attrs,
  });
}
