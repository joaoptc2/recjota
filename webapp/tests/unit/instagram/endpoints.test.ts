import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  apiOrigin,
  INTEGRATION_ORIGINS,
  PRODUCTION_INTEGRATION_HOSTS,
} from '@/server/integrations/endpoints';
import { instagramConfigFromEnv } from '@/server/integrations/instagram';
import { resetEnvCache } from '@/server/lib/env';

// Hosts fixos das integrações e a troca pelo servidor falso só fora de produção (ARQUITETURA,
// seção 24; a recusa em produção está em tests/unit/lib/env.test.ts).

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('hosts das integrações', () => {
  it('em produção são só os oito hosts dos provedores', () => {
    expect([...PRODUCTION_INTEGRATION_HOSTS].sort()).toEqual(
      [
        'graph.instagram.com',
        'api.instagram.com',
        'www.instagram.com',
        'accounts.google.com',
        'oauth2.googleapis.com',
        'www.googleapis.com',
        'login.microsoftonline.com',
        'graph.microsoft.com',
      ].sort(),
    );
  });

  it('sem o servidor falso, o cliente do Instagram fala com graph.instagram.com e api.instagram.com', () => {
    vi.stubEnv('INTEGRATIONS_FAKE_BASE_URL', '');
    resetEnvCache();
    expect(apiOrigin(INTEGRATION_ORIGINS.instagramGraph)).toBe('https://graph.instagram.com');
    const config = instagramConfigFromEnv();
    expect(config.graphOrigin).toBe('https://graph.instagram.com');
    expect(config.oauthOrigin).toBe('https://api.instagram.com');
    expect(config.authorizeUrl).toBe('https://www.instagram.com/oauth/authorize');
  });

  it('com o servidor falso (loopback, fora de produção), a chamada do servidor vai para <base>/<host>; a tela de autorização nunca muda', () => {
    vi.stubEnv('INTEGRATIONS_FAKE_BASE_URL', 'http://127.0.0.1:4100/');
    resetEnvCache();
    const config = instagramConfigFromEnv();
    expect(config.graphOrigin).toBe('http://127.0.0.1:4100/graph.instagram.com');
    expect(config.oauthOrigin).toBe('http://127.0.0.1:4100/api.instagram.com');
    // Quem abre www.instagram.com é o navegador: o e2e intercepta com page.route.
    expect(config.authorizeUrl).toBe('https://www.instagram.com/oauth/authorize');
  });
});
