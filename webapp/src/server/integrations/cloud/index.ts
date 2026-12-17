import 'server-only';
import { getEnv } from '@/server/lib/env';
import { createLogger, type Logger } from '@/server/lib/logger';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import {
  CLOUD_DOWNLOAD_TIMEOUT_MS,
  CLOUD_TIMEOUT_MS,
  GOOGLE_DRIVE_SCOPES,
  googleAppId,
  ONEDRIVE_SCOPES,
} from '@/shared/rules/cloud';
import { apiOrigin, INTEGRATION_ORIGINS } from '../endpoints';
import { GoogleDriveClient, OneDriveClient } from './client';
import type { CloudStorage } from './types';

export { GoogleDriveClient, OneDriveClient } from './client';
export * from './errors';
export type * from './types';

/**
 * Clientes da nuvem com a configuração do `.env` (`CloudStorageRegistry`, MIDIA-237). Os
 * hosts são fixos em produção (`INTEGRATION_ORIGINS`); fora de produção o servidor falso do
 * e2e troca só as chamadas **do servidor** (`apiOrigin`). As telas de autorização
 * (`accounts.google.com`, `login.microsoftonline.com`) são abertas pelo navegador e nunca são
 * trocadas.
 */
export interface CloudClientOverrides {
  logger?: Logger;
  now?: () => Date;
  downloadTimeoutMs?: number;
}

export function getGoogleDriveClient(overrides: CloudClientOverrides = {}): GoogleDriveClient {
  const env = getEnv();
  return new GoogleDriveClient({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: env.GOOGLE_REDIRECT_URI,
    apiKey: env.GOOGLE_API_KEY,
    scopes: GOOGLE_DRIVE_SCOPES,
    timeoutMs: CLOUD_TIMEOUT_MS,
    downloadTimeoutMs: overrides.downloadTimeoutMs ?? CLOUD_DOWNLOAD_TIMEOUT_MS,
    appUrl: env.APP_URL,
    logger: overrides.logger ?? createLogger({ integration: 'google_drive' }),
    now: overrides.now ?? (() => new Date()),
    insecureRedirectOrigin: env.INTEGRATIONS_FAKE_BASE_URL ?? null,
    authUrl: `${INTEGRATION_ORIGINS.googleAccounts}/o/oauth2/v2/auth`,
    tokenUrl: `${apiOrigin(INTEGRATION_ORIGINS.googleOauth)}/token`,
    apiUrl: apiOrigin(INTEGRATION_ORIGINS.googleApis),
  });
}

export function getOneDriveClient(overrides: CloudClientOverrides = {}): OneDriveClient {
  const env = getEnv();
  return new OneDriveClient({
    clientId: env.MS_CLIENT_ID,
    clientSecret: env.MS_CLIENT_SECRET,
    redirectUri: env.MS_REDIRECT_URI,
    tenant: env.MS_TENANT,
    scopes: ONEDRIVE_SCOPES,
    timeoutMs: CLOUD_TIMEOUT_MS,
    downloadTimeoutMs: overrides.downloadTimeoutMs ?? CLOUD_DOWNLOAD_TIMEOUT_MS,
    appUrl: env.APP_URL,
    logger: overrides.logger ?? createLogger({ integration: 'onedrive' }),
    now: overrides.now ?? (() => new Date()),
    insecureRedirectOrigin: env.INTEGRATIONS_FAKE_BASE_URL ?? null,
    authorizeOrigin: INTEGRATION_ORIGINS.microsoftLogin,
    loginUrl: apiOrigin(INTEGRATION_ORIGINS.microsoftLogin),
    graphUrl: `${apiOrigin(INTEGRATION_ORIGINS.microsoftGraph)}/v1.0`,
  });
}

/** O cliente do provedor (`CloudStorageRegistry::for`). */
export function getCloudStorage(
  provider: CloudProvider,
  overrides: CloudClientOverrides = {},
): CloudStorage {
  return provider === CloudProvider.GoogleDrive
    ? getGoogleDriveClient(overrides)
    : getOneDriveClient(overrides);
}

/** Resolve o cliente de um provedor (os testes injetam outro). */
export type CloudStorageFactory = (provider: CloudProvider) => CloudStorage;

/** Dados que o Google Picker precisa além do token (MIDIA-079, MIDIA-080). */
export function googlePickerSettings(): { apiKey: string | null; appId: string | null } {
  const env = getEnv();
  return {
    apiKey: env.GOOGLE_API_KEY === '' ? null : env.GOOGLE_API_KEY,
    appId: env.GOOGLE_CLIENT_ID === '' ? null : googleAppId(env.GOOGLE_CLIENT_ID),
  };
}
